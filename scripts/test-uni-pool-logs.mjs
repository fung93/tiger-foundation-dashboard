/* Closed pool reads at the observed sub-second block intervals. */
import assert from 'node:assert/strict';
import {uniFixture} from './fixtures/uni.mjs';
import {readUniChain,uniReadingClock,UNI_PROTOCOL_TOPIC,UNI_SWAP_TOPIC} from '../api/_uni-reader.mjs';
import {batchedUniPoolLogs,discardUniPoolLogs} from '../api/_uni-pool-logs.mjs';
import {withPublicReadContext,publicReadStats} from '../api/_read-context.mjs';
import {emptyUniSnapshot,uniReadingStatus} from '../uni-core.mjs';
import {probe,probeWithRecovery} from './verify-cloudflare.mjs';

const hex=n=>'0x'+n.toString(16),head=1000000,now=Math.floor(Date.now()/1000);
const bnb=uniFixture('bnb',{now,swapCount:2}),base=uniFixture('base',{now});
const tip={number:head,ts:now,hash:(await bnb.rpc('eth_getBlockByNumber',[hex(head),false])).hash};
const header=(n,ms)=>({number:hex(n),hash:tip.hash,timestamp:hex(now-Math.ceil((head-n)*ms/1000))});
for(const ms of [200,450,453,1000,2000]){
  const rpc=async(_,[tag])=>header(Number(tag),ms);
  const clock=await uniReadingClock(rpc,{pinnedTip:tip});
  const start=await clock.before(now-86400);
  assert.ok(start.ts<=now-86400);
  assert.ok((await clock.block(start.number+1)).ts>now-86400);
}

const answer=f=>async q=>({id:q.id,jsonrpc:'2.0',result:q.method==='eth_getBlockByNumber'
  ?header(Number(q.params[0]),f===bnb?450:200):await f.rpc(q.method,q.params)});
const reply=answer(bnb);
const originalFetch=globalThis.fetch;
try{
  const groups=[];
  globalThis.fetch=async(_url,{body})=>{
    const q=JSON.parse(body);
    if(!Array.isArray(q))return Response.json(await reply(q));
    groups.push(q.slice(2).map(call=>call.params[0]));
    if(groups.length===2)return new Response('',{status:403});
    return Response.json((await Promise.all(q.map(reply))).reverse());
  };
  await withPublicReadContext({},async()=>{
    const chain=await readUniChain(bnb.chain,{now}),[p]=chain.pools;
    assert.equal(chain.status,'fresh');
    assert.equal(p.fees24hUsd,1);
    assert.equal(p.volume24hUsd,2000);
    assert.equal(p.tradingWindow.toTs,now);
    assert.equal(uniReadingStatus(p).ready,true);
    const n=publicReadStats().used;
    assert.ok(n<30);
    assert.equal(groups.length,6);
    assert.deepEqual(groups[1],groups[2],'A denied group resumes exactly at the first unverified block');
    const filters=groups.filter((_,i)=>i!==1).flat();
    assert.equal(filters.length,39);
    let block=p.feeWindow.fromBlock+1;
    for(const f of filters){
      assert.equal(f.address,bnb.pool);
      assert.deepEqual(f.topics,[[UNI_SWAP_TOPIC,UNI_PROTOCOL_TOPIC]]);
      assert.equal(Number(f.fromBlock),block);
      assert.ok(Number(f.toBlock)-block<5000);
      block=Number(f.toBlock)+1;
    }
    assert.equal(block,head+1);
    const snapshot=emptyUniSnapshot();
    snapshot.chains[1]=chain;snapshot.pools=[p];
    const check=()=>probe('/api/uni?chain=bnb',{fetcher:async()=>Response.json(snapshot)});
    assert.equal((await check()).ok,true);
    for(const patch of [{apr:null},{volume24hUsd:null},{fees24hUsd:null},{tradingRetained:true},
      {tradingWindow:{...p.tradingWindow,toTs:now-1}},{feeHistoryRetained:true}]){
      snapshot.pools=[{...p,...patch}];
      assert.equal((await check()).ok,false);
    }
    console.log('BNB day with a denied group:',head-p.feeWindow.fromBlock,'blocks,',filters.length,'filters,',n,'of 46 HTTP requests.');
  });
  discardUniPoolLogs(bnb.pool);
  globalThis.fetch=async(_url,{body})=>{
    const q=JSON.parse(body);
    if(Array.isArray(q)||q.method==='eth_getLogs')return new Response('',{status:403});
    return Response.json(await reply(q));
  };
  await withPublicReadContext({},async()=>{
    const failed=await readUniChain(bnb.chain,{now}),[p]=failed.pools;
    assert.equal(failed.status,'partial');
    assert.equal(failed.quoteComplete,true);
    assert.equal(p.feeWindow.verified,true);
    assert.equal(p.fees24hUsd,null);
    assert.equal(p.volume24hUsd,null);
    assert.equal(p.apr,null);
    assert.equal(uniReadingStatus(p).ready,false);
  });
  // A Worker can lose every group provider yet still verify the entire
  // day over multiple bounded requests, including empty intervals.
  let next=head-191998+1,invocations=0,recovered;
  const passes=[];
  const starts=[];
  globalThis.fetch=async(_url,{body})=>{
    const q=JSON.parse(body);
    if(Array.isArray(q))return new Response('',{status:403});
    if(q.method==='eth_getLogs')starts.push(Number(q.params[0].fromBlock));
    return Response.json(await reply(q));
  };
  for(;invocations<14;){
    invocations++;
    recovered=await withPublicReadContext({BNB_RPC_URL:'https://fresh.test'},async()=>{
      const chain=await readUniChain(bnb.chain,{now});
      assert.ok(publicReadStats().used<=46);
      return chain;
    });
    const sample=emptyUniSnapshot();
    sample.chains[1]=recovered;sample.pools=recovered.pools;passes.push(sample);
    if(recovered.status==='fresh')break;
    assert.ok(recovered.remainingPoolBlocks>0&&recovered.remainingPoolBlocks<191998);
    assert.equal(recovered.pools[0].volume24hUsd,null,'Partial intervals are never totals');
    assert.equal(uniReadingStatus(recovered.pools[0]).ready,false);
  }
  assert.equal(recovered.status,'fresh');
  const probeResult=await probeWithRecovery('/api/uni?chain=bnb',{pause:async()=>{},fetcher:async()=>Response.json(passes.shift())});
  assert.equal(probeResult.ok,true);assert.equal(passes.length,0);
  assert.equal(recovered.pools[0].fees24hUsd,1);
  assert.ok(invocations>1);
  assert.equal(starts.length,192);
  for(const start of starts){assert.equal(start,next);next+=1000;}
  console.log('Complete BNB history over',invocations,'bounded reads with all groups refused.');
}finally{globalThis.fetch=originalFetch;discardUniPoolLogs(bnb.pool);}

const noSingles=async()=>{throw Error('Unexpected single request');};
const batched=(f,send,{from=head-4999,addresses=[f.pool],rpc=noSingles,deadline=34000}={})=>{
  let at=0;
  return batchedUniPoolLogs(f.chain,rpc,addresses,from,tip,{send,deadline,now:()=>at,sleep:async ms=>{at+=ms;}});
};
for(const corrupt of [
  rows=>rows.pop(),rows=>rows[1].id=0,rows=>rows[1].result.hash=hex(0),rows=>rows[0].result=hex(8453),
  rows=>rows[2].result=null,rows=>rows[2].result[0].removed=true,rows=>rows[2].result[0].address=base.pool,
  rows=>rows[2].result[0].blockNumber=hex(head-5000),rows=>rows[2].result[0].topics=['other'],
  rows=>rows[2].error={message:'Method eth_getLogs is disabled'}
]){
  let requests=0;
  const logs=await batched(bnb,async(_,calls)=>{
    const responses=await Promise.all(calls.map(reply));
    if(!requests++)corrupt(responses);
    return responses;
  });
  assert.equal(requests,2);assert.equal(logs.length,2);
}
let reads=0;
const split=await batched(bnb,async(_,calls)=>{
  reads++;
  const filters=calls.slice(2).map(c=>c.params[0]);
  if(filters.some(f=>Number(f.toBlock)-Number(f.fromBlock)>=1000))throw Error('Block range too large');
  if(filters.some(f=>Array.isArray(f.topics[0])))throw Error('Invalid topics');
  const rows=await Promise.all(calls.map(reply));
  for(const r of rows.slice(2))r.result=r.result.filter(log=>log.topics[0]===calls[r.id].params[0].topics[0]);
  return rows;
});
assert.equal(reads,4);assert.equal(split.length,2);
let throttled=0;
const alternate=await batched(bnb,async(url,calls)=>{
  if(!url.includes('rpc.thirdweb.com'))throw Error('HTTP 429');
  throttled++;
  assert.ok(calls.slice(2).every(({params:[f]})=>Number(f.toBlock)-Number(f.fromBlock)<1000));
  return Promise.all(calls.map(reply));
},{from:head-191999});
assert.equal(alternate.length,2);assert.equal(throttled,24);
const single=await batched(bnb,async()=>{throw Error('HTTP 403');},{rpc:bnb.rpc});
assert.equal(single.length,2);
const reorg=async(method,params)=>method==='eth_getBlockByNumber'?{hash:hex(0)}:bnb.rpc(method,params);
await assert.rejects(batched(bnb,async()=>{throw Error('HTTP 403');},{rpc:reorg}),/block changed/);
let budget=0;
await assert.rejects(batched(bnb,async()=>{budget++;throw Object.assign(Error('budget'),{budgetExhausted:true});}),/budget/);
assert.equal(budget,1);
const baseReply=answer(base),addresses=[base.pool,'0x'+'4'.repeat(40)];
let baseReads=0;
await batched(base,async(_,calls)=>{
  baseReads++;
  const filters=calls.slice(2).map(c=>c.params[0]);
  assert.equal(new Set(filters.map(f=>f.address)).size,1);
  const rows=await Promise.all(calls.map(baseReply));
  if(filters[0].address!==base.pool)for(const row of rows.slice(2))row.result=[];
  return rows;
},{from:head-431999,addresses});
assert.equal(baseReads,22);
const denied=async()=>{throw Error('HTTP 403');};
const logCalls=[];
const narrow=async(method,params)=>{
  const result=await bnb.rpc(method,params);
  if(method!=='eth_getLogs')return result;
  const [f]=params;
  logCalls.push(f);
  return result.filter(log=>log.topics[0]===f.topics[0]);
};
const narrowLogs=await batchedUniPoolLogs(bnb.chain,narrow,[bnb.pool],head-191999,tip,
  {send:denied,individualTopics:true,deadline:Date.now()+210000});
assert.equal(narrowLogs.length,2);
assert.equal(logCalls.length,384);
for(const topic of [UNI_PROTOCOL_TOPIC,UNI_SWAP_TOPIC]){
  const filters=logCalls.filter(f=>f.topics[0]===topic);
  assert.equal(filters.length,192);
  assert.ok(filters.every((f,i)=>f.address===bnb.pool&&Number(f.fromBlock)===head-191999+1000*i&&Number(f.toBlock)===head-191000+1000*i));
}

// A new pinned tip must prove the former tip, trim events which aged out
// and scan the new suffix. A changed former hash forces a cold scan.
const warm=new Map(),scanned=[];
let changed=false;
const headers=async(method,[tag])=>{
  assert.equal(method,'eth_getBlockByNumber');
  return {number:tag,hash:changed?hex(0):tip.hash};
};
async function warmLogs(begin,end){
  const at={...tip,number:end,ts:now+end-head};
  return batchedUniPoolLogs(bnb.chain,headers,[bnb.pool],begin,at,{cache:warm,deadline:Date.now()+2000,send:async(_,calls)=>{
    const result=await Promise.all(calls.map(reply));
    result[1].result.hash=tip.hash;
    scanned.push(Number(calls[2].params[0].fromBlock));
    return result;
  }});
}
assert.equal((await warmLogs(head-100,head)).length,2);
assert.equal((await warmLogs(head-9,head+30)).length,1);
changed=true;
assert.equal((await warmLogs(head-5,head+35)).length,0);
assert.deepEqual(scanned,[head-100,head+1,head-5]);
console.log('LP Guide pool log coverage, retry, independent clocks, verified batches and outage checks passed.');
