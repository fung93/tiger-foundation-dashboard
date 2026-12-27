/* Browser-independent coverage for cold starts, wallet limits and chain separation. */
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {updateUniTrades} from './uni-trades.mjs';
import {updateUniPools} from './uni-pools.mjs';
import {uniRefreshDue} from './uni-health.mjs';
import {uniFixture} from './fixtures/uni.mjs';
import {uniTradeFixture,H,hex} from './fixtures/uni-trades.mjs';
import {emptyUniTradeBook,readUniTradeFeed} from '../api/_uni-trades.mjs';
import {scanUniFlows} from '../api/_uni-flow-reader.mjs';
import {batchedUniPoolLogs} from '../api/_uni-pool-logs.mjs';
import {decodePoolCheckpoint,encodePoolCheckpoint,openPoolCheckpoint} from '../api/_uni-pool-checkpoint.mjs';
import {publicReadStats,withPublicReadContext} from '../api/_read-context.mjs';
import {probe} from './verify-cloudflare.mjs';
import {readUniChain} from '../api/_uni-reader.mjs';

const stored=new Map(),edge={
 match:async key=>stored.get(key.url)?.clone(),
 put:async(key,value)=>stored.set(key.url,value),
 delete:async key=>stored.delete(key.url)
};
const f=uniFixture('base',{now:Math.floor(Date.now()/1000),swapCount:2}),head=1000000;
const pool=await readUniChain(f.chain,f);
// The dashboard schedule can request a backup refresh. A regular
// writer may already have filled the gap while that request was queued.
const other=uniFixture('bnb',{now:f.now}),chains=[pool,await readUniChain(other.chain,other)];
const book={schemaVersion:1,checkedAt:f.now,chains,pools:chains.flatMap(c=>c.pools)};
assert.equal(uniRefreshDue('pools',book,(f.now+2699)*1000),false);
assert.equal(uniRefreshDue('pools',book,(f.now+2700)*1000),true);
assert.equal(uniRefreshDue('pools',book,(f.now-1)*1000),true);
for(const change of [
 s=>s.chains[1].status='partial',s=>s.pools[0].tradingWindow.toTs--,
 s=>s.pools[1].feeHistoryRetained=true,s=>s.chains[0].block--,s=>s.pools.pop(),
 s=>s.pools[0].feeWindow.toBlock--,s=>s.pools[1].tradingWindow.fromTs--,
 s=>s.chains[0].remainingPoolBlocks=1,s=>s.pools[1].retained=true
]){
 const incomplete=structuredClone(book);change(incomplete);
 assert.ok(uniRefreshDue('pools',incomplete,f.now*1000));
}
const queued=mkdtempSync(join(tmpdir(),'uni-overdue-'));
try{
 writeFileSync(join(queued,'uni-pools.json'),JSON.stringify(book));
 const run=(age,scheduled=true)=>updateUniPools(queued,{scheduled,now:()=>(f.now+age)*1000,
  read:async()=>{throw Error('Pool refresh started');}});
 await assert.rejects(run(20),/Pool refresh started/,'A missing log cache must be rebuilt');
 for(const p of book.pools){
  const tip={ts:p.at,number:p.block,hash:p.blockHash};
  const cache=new Map([[p.pool,{from:p.feeWindow.fromBlock+1,end:p.block,tip,logs:[p.chain==='base'?f.swap:other.swap]}]]);
  writeFileSync(join(queued,'uni-'+p.chain+'-logs.json'),JSON.stringify(encodePoolCheckpoint(cache,p.chainId)));
 }
 assert.deepEqual(await run(20),JSON.parse(JSON.stringify(book)));
 await assert.rejects(run(2700),/Pool refresh started/);
 await assert.rejects(run(20,false),/Pool refresh started/,'A direct release or manual check always runs');
}finally{rmSync(queued,{recursive:true,force:true});}
const baseProbe=()=>probe('/api/uni?chain=base',{fetcher:async()=>Response.json({chains:[pool],pools:pool.pools})});
assert.equal((await baseProbe()).ok,true);
pool.pools[0].tradingRetained=true;
assert.equal((await baseProbe()).ok,false);
const second='0x'+'4'.repeat(40),addresses=[f.pool,second],filters=[];
const header=async(_,[tag])=>({number:tag,hash:H(Number(tag))});
const reply=async q=>{
 let result;
 if(q.method==='eth_getBlockByNumber')result=await header(q.method,q.params);
 else if(q.method==='eth_getLogs'){
  filters.push(q.params[0]);
  result=q.params[0].address===second?[]:await f.rpc(q.method,q.params);
 }else result=await f.rpc(q.method,q.params);
 return {id:q.id,result};
};
let clock=0;
const scan=(cache,end)=>batchedUniPoolLogs(f.chain,header,addresses,end-431999,
 {number:end,ts:f.now+(end-head)/5,hash:H(end)},{
  deadline:clock+35000,cache,adaptive:true,now:()=>clock,sleep:async ms=>{clock+=ms;},
  send:async(_,q)=>Array.isArray(q)?Promise.all(q.map(reply)):reply(q)
 });
const generated=new Map();
const logs=await scan(generated,head);
assert.equal(logs.length,2);assert.equal(filters.length,174);
const snapshot=encodePoolCheckpoint(generated,8453);
assert.throws(()=>decodePoolCheckpoint(snapshot,56));
assert.throws(()=>decodePoolCheckpoint(encodePoolCheckpoint(new Map(),56),8453));
const req={headers:{host:'rolling.invalid'},snapshotFetch:async url=>{
 assert.equal(url,'https://rolling.invalid/uni-base-logs.json');
 return Response.json(snapshot);
}};
const seed=await openPoolCheckpoint(req,edge,'base');
for(const [n,module] of [[1,{openPoolCheckpoint}],[2,await import('../api/_uni-pool-checkpoint.mjs?restart')]]){
 const next=n===1?seed:await module.openPoolCheckpoint(req,edge,'base');
 filters.length=0;
 assert.deepEqual(await scan(next.cache,head+n*1500),logs);
 assert.deepEqual(filters.map(q=>[q.address,Number(q.fromBlock),Number(q.toBlock)]),
  addresses.map(address=>[address,head+(n-1)*1500+1,head+n*1500]));
 await next.save();
}
console.log('Two Base pools: 174 full-day filters reduced to two new-tail filters, including after a Worker restart.');

const realFetch=globalThis.fetch,realNow=Date.now,timer=globalThis.setTimeout;
const b=uniTradeFixture('bnb'),start=b.head-10000,seedBook=()=>{
 const value=emptyUniTradeBook();
 value.chains.bnb={chainId:56,uni:b.chain.uni.address,startBlock:start,cursor:start,cursorHash:H(start),
  head:start,ts:b.now-4500,recentStart:start,recentCursor:start,recentHash:H(start),recentOpeningUni:{combined:'0'}};
 return value;
};
// The extra wake may skip a healthy ledger. A newer nonce or an earlier
// failed scan is never proof of wallet transfer coverage.
const dir=mkdtempSync(join(tmpdir(),'uni-wallet-'));
try{
 const saved=seedBook(),at=b.now;
 saved.chains.base={...saved.chains.bnb,chainId:8453,uni:f.chain.uni.address};
 for(const state of Object.values(saved.chains))state.ts=at;
 saved.errors={};saved.runs=[{at,complete:true}];
 let attempts=0;
 const wake=async age=>{
  writeFileSync(join(dir,'uni-trades.json'),JSON.stringify(saved));
  return updateUniTrades(dir,{poolWake:true,now:()=>(at+age)*1000,advance:async()=>{
   attempts++;throw Error('New scan started');
  }});
 };
 assert.equal((await wake(100)).complete,true);
 assert.equal((await wake(2699)).complete,true);
 assert.equal(attempts,0);
 await assert.rejects(wake(2700),/New scan started/);
 saved.chains.bnb.head++;
 await assert.rejects(wake(30),/New scan started/);
 saved.chains.bnb.head--;
 saved.errors.bnb='HTTP 429';
 await assert.rejects(wake(30),/New scan started/);
 assert.equal(attempts,3);
}finally{rmSync(dir,{recursive:true,force:true});}
try{
 clock=b.now*1000;
 Date.now=()=>clock;
 globalThis.setTimeout=(fn,ms,...args)=>{
  if(ms<=1100){clock+=ms;return timer(fn,0,...args);}
  return timer(fn,ms,...args);
 };
 const book=seedBook(),starts=[];
 let fail=true,changed=false;
 globalThis.fetch=async(_,{body})=>{
  const q=JSON.parse(body);
  assert.ok(!Array.isArray(q),'The short BNB tail must use paced single requests');
  if(q.method==='eth_getLogs'){
   const a=Number(q.params[0].fromBlock);
   starts.push(a);
   if(fail&&a>start+5000)return new Response('',{status:429,headers:{'retry-after':'30'}});
  }
  const result=await b.rpc(q.method,q.params);
  if(changed&&q.method==='eth_getBlockByNumber'&&Number(result.number)===b.head)result.hash=H(4);
  return Response.json({id:q.id,result});
 };
 const run=async read=>withPublicReadContext({},async()=>{
  const result=await read('https://wallet.invalid',async()=>book,{onlyChains:['bnb'],edge});
  assert.ok(publicReadStats().used<=46);
  return result;
 });
 const first=await run(readUniTradeFeed);
 assert.equal(first.coverage.bnb.current,false);
 assert.equal(first.coverage.bnb.remainingBlocks,5000);
 assert.equal(first.trades.length,0);
 assert.equal(book.chains.bnb.recentCursor,start);
 fail=false;clock+=35000;starts.length=0;
 const fresh=await run((await import('../api/_uni-trades.mjs?restart')).readUniTradeFeed);
 assert.equal(starts[0],start+5001);
 assert.equal(fresh.coverage.bnb.current,true,JSON.stringify(fresh.errors));
 assert.equal(fresh.coverage.bnb.remainingBlocks,0);
 assert.equal(fresh.trades.length,2);
 assert.ok(fresh.trades.every(t=>t.verified));
 starts.length=0;
 const same=await run((await import('../api/_uni-trades.mjs?again')).readUniTradeFeed);
 assert.deepEqual(same.trades,fresh.trades);assert.deepEqual(starts,[]);
 changed=true;
 const reorg=await run((await import('../api/_uni-trades.mjs?changed')).readUniTradeFeed);
 assert.equal(reorg.coverage.bnb.current,false);
 assert.equal(reorg.trades.length,0);
 assert.match(reorg.errors.bnb,/checkpoint changed/);
 assert.ok(![...stored.keys()].some(k=>k.includes('uni-wallet')));
 console.log('BNB wallet: 429 recovery, new Worker, two verified fills, no repeated reads, changed hash rejected.');

 // Scheduled reads, including the size of the production backlog, must
 // space both transfer directions and retry on a different verified peer.
 const fixture=uniTradeFixture('bnb',{entries:[]}),large=seedBook(),gap=202000;
 Object.assign(large.chains.bnb,{recentStart:head-gap,recentCursor:head-gap,recentHash:H(head-gap)});
 const intervals=[[],[]],sent=new Map();
 let limited=false;
 clock=fixture.now*1000;
 globalThis.fetch=async(url,{body})=>{
  const q=JSON.parse(body);
  assert.ok(!Array.isArray(q));
  if(q.method==='eth_getLogs'){
   const [filter]=q.params,a=Number(filter.fromBlock),z=Number(filter.toBlock);
   const archive=url.includes('thirdweb.com');
   assert.ok(clock-(sent.get(url)??-Infinity)>=(archive?1100:500));
   sent.set(url,clock);
   if(!archive&&a>=head-gap+10001){limited=true;return new Response('',{status:429,headers:{'retry-after':'600'}});}
   if(z-a>=1000)return Response.json({id:q.id,error:{message:'block range exceeded'}});
   intervals[filter.topics[1]?0:1].push([a,z]);
  }
  return Response.json({id:q.id,result:await fixture.rpc(q.method,q.params)});
 };
 await scanUniFlows(large,fixture.chain,fixture.rpc,{number:head,hash:H(head),ts:fixture.now},{
  job:true,recent:true,windowBlocks:5000,transferTimeoutMs:720000,maxWindows:400
 });
 assert.ok(limited);
 assert.equal(large.chains.bnb.recentCursor,head);
 for(const ranges of intervals){
  assert.equal(ranges[0][0],head-gap+1);
  assert.equal(ranges.at(-1)[1],head);
  assert.ok(ranges.every(([a,z],i)=>a<=z&&(!i||ranges[i-1][1]+1===a)));
 }
 console.log('BNB scheduled wallet: both directions over',gap,'blocks, range cap + provider failure, elapsed simulated seconds',(clock-fixture.now*1000)/1000);
 // Older inventory uses the same paced single reads and an independent cursor.
 Object.assign(large.chains.bnb,{transferStart:1,transferCursor:0,transferHash:null});
 clock+=1500;
 await scanUniFlows(large,fixture.chain,fixture.rpc,{number:head,hash:H(head),ts:fixture.now},{
  job:true,windowBlocks:5000,transferTimeoutMs:15000,maxWindows:400
 });
 assert.ok(large.chains.bnb.transferCursor>0&&large.chains.bnb.transferCursor<head-gap);
 assert.equal(large.chains.bnb.recentCursor,head);
 console.log('Paced archive advanced independently while current coverage stayed complete.');
}finally{globalThis.fetch=realFetch;Date.now=realNow;globalThis.setTimeout=timer;}
