/* Offline BNB LP Guide replay. The mock chain advances 192,000 blocks/day. */
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {uniFixture} from './fixtures/uni.mjs';
import {batchedUniPoolLogs,UNI_PROTOCOL_TOPIC,UNI_SWAP_TOPIC} from '../api/_uni-pool-logs.mjs';
import {probeWithRecovery} from './verify-cloudflare.mjs';
import {decodePoolCheckpoint,encodePoolCheckpoint,openPoolCheckpoint} from '../api/_uni-pool-checkpoint.mjs';
import {readUniChain,createUniRpc,uniObservedTrading} from '../api/_uni-reader.mjs';
import {emptyUniSnapshot} from '../uni-core.mjs';
import {updateUniPools} from './uni-pools.mjs';
import {publicReadStats,withPublicReadContext} from '../api/_read-context.mjs';
import {createDashboardWorker} from '../cloudflare/web/worker.mjs';

const now=Math.floor(Date.now()/1000),f=uniFixture('bnb',{now,swapCount:2});
const head=1000000,from=head-192000+1,hex=n=>'0x'+n.toString(16);
const hash=n=>'0x'+n.toString(16).padStart(64,'0');
const tip=n=>({number:n,ts:now+Math.floor((n-head)*.45),hash:hash(n)});
const block=n=>({number:hex(n),timestamp:hex(tip(n).ts),hash:hash(n)});
const intervals=[];
let span=48000,reorg=false,quota=Infinity;
async function header(method,[tag]){
  assert.equal(method,'eth_getBlockByNumber');
  const h=block(Number(tag));
  if(reorg&&Number(tag)===head)h.hash=hash(7);
  return h;
}
async function send(url,q){
  assert.ok(!Array.isArray(q),'Small tails should not spend a full batch');
  if(q.method==='eth_getBlockByNumber')return {id:q.id,result:block(Number(q.params[0]))};
  if(q.method==='eth_getLogs'){
    const filter=q.params[0],a=Number(filter.fromBlock),b=Number(filter.toBlock);
    if(b-a+1>span)return {id:q.id,error:{message:'block range too large'}};
    if(quota--<=0)throw Object.assign(Error('Live reading budget reached'),{budgetExhausted:true});
    intervals.push([a,b]);
  }
  return {id:q.id,result:await f.rpc(q.method,q.params)};
}
async function scan(cache,start=from,end=head){
  let clock=0;
  return batchedUniPoolLogs(f.chain,header,[f.pool],start,tip(end),{cache,adaptive:true,send,deadline:200000,
    now:()=>clock,sleep:ms=>{clock+=ms;}});
}
const reload=cache=>decodePoolCheckpoint(JSON.parse(JSON.stringify(encodePoolCheckpoint(cache))));
const initial=new Map();
const original=await scan(initial);
assert.equal(original.length,2);assert.equal(intervals.length,4);
assert.equal(uniObservedTrading(original,{...f.chain,pool:f.pool,fee:500,token0:{...f.chain.stables[0],usd:1},tickSpacing:10},from,head,0).volumeUsd,2000);
assert.equal(JSON.stringify(encodePoolCheckpoint(initial)).includes('https:'),false);
const rolled=reload(initial);
intervals.length=0;
const delta=await scan(rolled,from+670,head+670);
assert.deepEqual(delta,original);assert.deepEqual(intervals,[[head+1,head+670]]);
await scan(rolled,head-9,head+700);
assert.equal(rolled.get(f.pool).logs.length,1,'The first block aged out, leaving just the second swap');
assert.deepEqual(await scan(reload(rolled),head+10,head+710),[]);
reorg=true;intervals.length=0;
await scan(reload(initial),from+10,head+10);
assert.equal(intervals[0][0],from+10,'A changed former head forces a complete reread');
const changed=new Map();
await assert.rejects(scan(changed),/block changed/);
assert.equal(changed.size,0,'A changed final head invalidates even a fully scanned day');
reorg=false;
const interrupted=new Map();intervals.length=0;quota=2;
await assert.rejects(scan(interrupted),e=>e.remainingPoolBlocks===96000);
assert.equal(interrupted.get(f.pool).logs.length,0,'A verified empty prefix can still be resumed');
quota=Infinity;span=5000;
const completed=reload(interrupted);
assert.deepEqual(await scan(completed),original);
assert.equal(intervals[2][0],from+96000);
assert.equal(intervals.at(-1)[1],head);
assert.ok(intervals.every(([a,b],i)=>a<=b&&(!i||intervals[i-1][1]+1===a)));
const corrupt=encodePoolCheckpoint(initial);corrupt.entries[0].events.pop();
assert.throws(()=>decodePoolCheckpoint(corrupt));
for(const mutate of [r=>r.end++,r=>r.logs.push(r.logs[0]),r=>r.logs[0].data='0x00',r=>r.logs[0].blockNumber=hex(1)]){
  const invalid=reload(initial);mutate(invalid.get(f.pool));assert.throws(()=>encodePoolCheckpoint(invalid));
}

// Rejection of a later request must not depend on the transport's exact
// choice of error message. The saved prefix stops before the failed call.
for(const message of ['Pool source HTTP 400','Unexpected end of JSON input']){
  const cache=new Map(),denied=async()=>{throw Error(message);};
  let at=0,requests=0;
  const stop=async(url,q)=>{
    if(Array.isArray(q)||url!==f.chain.rpcs[0]||q.method==='eth_getLogs'&&++requests>2)return denied();
    return send(url,q);
  };
  await assert.rejects(batchedUniPoolLogs(f.chain,denied,[f.pool],from,tip(head),{
    adaptive:true,individualTopics:true,cache,send:stop,deadline:200000,now:()=>at,sleep:async ms=>{at+=ms;}
  }),e=>e.message===message&&e.remainingPoolBlocks===182000);
  assert.equal(cache.get(f.pool).end,from+9999);
  intervals.length=0;
  assert.deepEqual(await scan(reload(cache)),original);
  assert.equal(intervals[0][0],from+10000);
}

// Scheduled path. Change the cap mid-read, then reject even a single
// block on the second event type. The first stream alone cannot advance
// the checkpoint. A new process must resume at the exact missing block.
{
  const begin=head-2999,stop=head-9,cache=new Map(),completed=[];
  let fail=true;
  const narrow=async(method,params)=>{
    if(method!=='eth_getLogs')return header(method,params);
    const [filter]=params,a=Number(filter.fromBlock),b=Number(filter.toBlock),topic=filter.topics[0];
    assert.ok([UNI_SWAP_TOPIC,UNI_PROTOCOL_TOPIC].includes(topic));
    if(b-a+1>(a<begin+1000?1000:250)||fail&&b>=stop&&topic===UNI_PROTOCOL_TOPIC)
      throw Error('block range limit exceeded');
    if(topic===UNI_PROTOCOL_TOPIC)completed.push([a,b]);
    return (await f.rpc(method,params)).filter(l=>l.topics[0]===topic);
  };
  const run=cache=>batchedUniPoolLogs(f.chain,narrow,[f.pool],begin,tip(head),{
    adaptive:true,individualTopics:true,cache,send:async()=>{throw Error('HTTP 403');},
    deadline:200000,now:()=>1,sleep:async()=>{}
  });
  await assert.rejects(run(cache),e=>e.remainingPoolBlocks===10);
  assert.equal(cache.get(f.pool).end,stop-1);
  assert.deepEqual(cache.get(f.pool).logs,original.slice(0,1));
  fail=false;
  assert.deepEqual(await run(reload(cache)),original);
  assert.equal(completed.at(-1)[0],stop);
  assert.ok(completed.every(([a,b],i)=>a<=b&&a===(i?completed[i-1][1]+1:begin)));
}

// One peer hits quota after 5,000 blocks. Its replacement accepts only
// 500-block requests, then 250. No batch, gap or repeated interval.
{
  let at=0,last=-Infinity;
  const accepted=[],cache=new Map(),begin=head-7449;
  const alternate=async(url,q)=>{
    assert.ok(!Array.isArray(q));
    const first=url===f.chain.rpcs[0];
    if(!first){
      assert.equal(url,'https://56.rpc.thirdweb.com');
      assert.ok(at-last>=1100);
      last=at;
    }
    if(q.method==='eth_getLogs'){
      const [filter]=q.params,a=Number(filter.fromBlock),b=Number(filter.toBlock);
      if(first&&accepted.length)throw Error('HTTP 429');
      if(!first&&b-a+1>(accepted.length<3?500:250))return {id:q.id,error:{message:'block range too large'}};
      accepted.push([a,b]);
    }
    return {id:q.id,result:q.method==='eth_getBlockByNumber'?block(head):await f.rpc(q.method,q.params)};
  };
  const result=await batchedUniPoolLogs(f.chain,header,[f.pool],begin,tip(head),{
    adaptive:true,individualTopics:true,cache,send:alternate,deadline:200000,now:()=>at,sleep:async ms=>{at+=ms;}
  });
  assert.deepEqual(result,original);
  assert.ok(accepted.every(([a,b],i)=>a<=b&&a===(i?accepted[i-1][1]+1:begin)));
  assert.deepEqual(accepted.slice(0,2),[[begin,begin+4999],[begin+5000,begin+5499]]);
  assert.equal(accepted.at(-1)[1],head);
}

// Respect Retry-After across formats and across a second independent
// interval. A complete alternative response remains usable immediately.
let clock=0,limitedCalls=0;
const peers=['https://first.test','https://second.test'];
const provider=async(url,{body})=>{
  const payload=JSON.parse(body);
  if(url===peers[0]&&(Array.isArray(payload)||payload.method==='eth_getLogs')){
    limitedCalls++;
    if(limitedCalls===1)return new Response('',{status:429,headers:{'retry-after':'35'}});
  }
  const reply=async q=>({id:q.id,result:q.method==='eth_getBlockByNumber'?block(Number(q.params[0])):await f.rpc(q.method,q.params)});
  return Response.json(Array.isArray(payload)?await Promise.all(payload.map(reply)):await reply(payload));
};
const limited=createUniRpc({...f.chain,rpcs:peers},{poolLogCache:new Map(),fetcher:provider,nowMs:()=>clock,timeoutMs:90000});
assert.equal((await limited.poolLogs([f.pool],head-100,tip(head))).length,2);
clock=15000;
assert.equal((await limited.poolLogs([f.pool],head-100,tip(head+10))).length,2);
assert.equal(limitedCalls,1,'No immediate batch or single retry after a 429');
clock=36000;
assert.equal((await limited.poolLogs([f.pool],head-100,tip(head+20))).length,2);
assert.equal(limitedCalls,2,'A previously limited peer becomes eligible again');

// Different Worker module instances only share the platform cache and
// deployment assets. The newest usable checkpoint wins across restarts.
const stores=new Map(),edge={match:async key=>stores.get(key.url)?.clone(),put:async(key,value)=>stores.set(key.url,value)};
const req={headers:{host:'dashboard.test'},snapshotFetch:async url=>{
  assert.equal(url,'https://dashboard.test/uni-bnb-logs.json');
  return Response.json(encodePoolCheckpoint(interrupted));
}};
const a=await openPoolCheckpoint(req,edge);
assert.equal(a.cache.get(f.pool).end,from+95999);
a.cache.set(f.pool,initial.get(f.pool));await a.save();
const freshWorker=await import('../api/_uni-pool-checkpoint.mjs?restart');
const b=await freshWorker.openPoolCheckpoint(req,edge);
assert.equal(b.cache.get(f.pool).end,head);
const outage=await freshWorker.openPoolCheckpoint({...req,snapshotFetch:async()=>{throw Error('offline');}},
  {match:async()=>{throw Error('cache unavailable');}});
assert.equal(outage.cache.get(f.pool).end,head);

// A real collector retry must retain the first checkpoint and Base result.
const root=mkdtempSync(join(tmpdir(),'uni-bnb-'));
try{
  const base=uniFixture('base',{now}),baseReading=await readUniChain(base.chain,base),bnbReading=await readUniChain(f.chain,f);
  const saved=emptyUniSnapshot();saved.checkedAt=now;
  writeFileSync(join(root,'uni-pools.json'),JSON.stringify(saved));
  const waits=[];let calls=0;
  const result=await updateUniPools(root,{sleep:async ms=>waits.push(ms),read:async args=>{
    calls++;
    const value=emptyUniSnapshot();value.checkedAt=now;
    if(calls<=3){
      args.poolLogCache.set(f.pool,interrupted.get(f.pool));
      if(calls===1){value.chains[0]=baseReading;value.pools=baseReading.pools;}
      else{assert.deepEqual(args.onlyChains,['bnb']);value.chains[0].reason='not_requested';}
      value.chains[1]={...bnbReading,status:'partial',historyReason:['rate_limited','log_range_limit','source_http_400'][calls-1],remainingPoolBlocks:96000,pools:[]};
    }else{
      assert.deepEqual(args.onlyChains,['bnb']);assert.equal(args.poolLogCache.get(f.pool).end,from+95999);
      const disk=decodePoolCheckpoint(JSON.parse(readFileSync(join(root,'uni-bnb-logs.json'),'utf8')));
      assert.equal(disk.get(f.pool).end,from+95999);
      args.poolLogCache.set(f.pool,initial.get(f.pool));
      value.chains[0].reason='not_requested';value.chains[1]=bnbReading;value.pools=bnbReading.pools;
    }
    return value;
  }});
  assert.equal(calls,4);assert.deepEqual(waits,[12000,24000,36000]);assert.ok(result.chains.every(c=>c.status==='fresh'));
  assert.equal(result.pools.length,2);assert.equal(result.pools.find(p=>p.chain==='base').price,baseReading.pools[0].price);
  assert.ok(!JSON.stringify(result).includes('transactionHash'));
  assert.equal(decodePoolCheckpoint(JSON.parse(readFileSync(join(root,'uni-bnb-logs.json'),'utf8'))).get(f.pool).end,head);
  for(const [gaps,ok] of [[[96000,250,0],true],[[96000,96000,0],false]]){
    const probe=await probeWithRecovery('/api/uni?chain=bnb',{pause:async()=>{},fetcher:async()=>{
      const remainingPoolBlocks=gaps.shift();
      return Response.json(remainingPoolBlocks?{chains:[{...bnbReading,status:'partial',historyReason:remainingPoolBlocks===250?'source_http_400':'log_range_limit',remainingPoolBlocks}],pools:[]}:result);
    }});
    assert.equal(probe.ok,ok);
    assert.equal(gaps.length,ok?0:1);
  }
}finally{rmSync(root,{recursive:true,force:true});}

// Prove actual end-to-end allowance and exact same-block financial data.
const originalFetch=globalThis.fetch;
try{
  const requests=[],archivePeers=[];
  let denyOldState=false;
  globalThis.fetch=async(url,{body})=>{
    const q=JSON.parse(body);
    if(q.method==='eth_getLogs')requests.push(q.params[0]);
    if(denyOldState&&q.method==='eth_call'&&Number(q.params[1])<head){
      archivePeers.push(url);
      if(url!=='https://56.rpc.thirdweb.com')return new Response('',{status:400});
    }
    const result=q.method==='eth_getBlockByNumber'?block(Number(q.params[0])):await f.rpc(q.method,q.params);
    return Response.json({id:q.id,result});
  };
  for(const cache of [new Map(),reload(initial)]){
    const cold=!cache.size;
    requests.length=0;
    await withPublicReadContext({},async()=>{
      const answer=await readUniChain(f.chain,{now,poolLogCache:cache});
      assert.equal(answer.status,'fresh');
      const p=answer.pools[0];
      assert.equal(p.feeWindow.toTs,p.at);assert.equal(p.tradingWindow.toTs,p.at);
      assert.equal(p.volume24hUsd,2000);assert.equal(p.fees24hUsd,1);
      assert.equal(requests.length,cold?4:0);
      assert.ok(publicReadStats().used<=44);
      console.log('BNB 24h complete,',cold?'cold':'same head',requests.length,'log calls,',publicReadStats().used,'external requests.');
    },{limit:44});
  }
  denyOldState=true;
  await withPublicReadContext({},async()=>{
    const answer=await readUniChain(f.chain,{now,poolLogCache:reload(initial)});
    assert.equal(answer.status,'fresh');
    assert.deepEqual(archivePeers,[...f.chain.rpcs.slice(0,2),'https://56.rpc.thirdweb.com']);
    assert.equal(answer.pools[0].feeWindow.method,'fee_growth');
    assert.equal(answer.pools[0].feeWindow.toTs,answer.pools[0].at);
    assert.ok(publicReadStats().used<=44);
  },{limit:44});
  denyOldState=false;
  // Exercise the deployed adapter with its static checkpoint binding.
  // The response contains pool totals only. No event buffers reach visitors.
  const assets=[];
  const env={ASSETS:{fetch:async request=>{
    assets.push(new URL(request.url).pathname);
    return Response.json(encodePoolCheckpoint(initial));
  }}};
  const worker=createDashboardWorker();
  const response=await worker.fetch(new Request('https://dashboard.test/api/uni?chain=bnb'),env);
  const snapshot=await response.json();
  assert.equal(response.status,200);
  assert.deepEqual(assets,['/uni-bnb-logs.json']);
  assert.equal(snapshot.chains.find(c=>c.key==='bnb').status,'fresh');
  assert.equal(snapshot.pools[0].volume24hUsd,2000);
  assert.equal(JSON.stringify(snapshot).includes('transactionHash'),false);
  assert.ok(Number(response.headers.get('x-dashboard-upstream-requests'))<=44);
  const route=createDashboardWorker({handlers:new Map([['/api/uni',async(_req,res)=>res.json(publicReadStats())]])});
  for(const [query,limit] of [['?chain=bnb',44],['?view=live',46],['?chain=base',46]]){
    const response=await route.fetch(new Request('https://dashboard.test/api/uni'+query),{});
    assert.equal((await response.json()).limit,limit);
  }
}finally{globalThis.fetch=originalFetch;}
console.log('BNB durable rolling log coverage, quota recovery, reorgs, cold starts and request budgets passed.');
