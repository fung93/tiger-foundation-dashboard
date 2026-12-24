/* Reproduce the v222 release gaps using only the closed UNI test networks. */
import assert from 'node:assert/strict';
import {emptyUniTradeBook,advanceUniTradeFeed,handleUniTrades} from '../api/_uni-trades.mjs';
import {readUniChain,readUniPools} from '../api/_uni-reader.mjs';
import {createUniLiveReader} from '../api/_uni-live.mjs';
import {emptyUniSnapshot} from '../uni-core.mjs';
import {withPublicReadContext,publicReadStats} from '../api/_read-context.mjs';
import {createDashboardWorker} from '../cloudflare/web/worker.mjs';
import {probe,probeWithRecovery} from './verify-cloudflare.mjs';
import {uniFixture} from './fixtures/uni.mjs';
import {uniTradeFixture,H,hex} from './fixtures/uni-trades.mjs';

const live='/api/uni?view=live',history=key=>'/api/uni?view=history&chain='+key;
const now=Math.floor(Date.now()/1000),pause=async()=>{};
const calls={base:0,bnb:0};
const prices=await readUniPools({now,currentOnly:true,readChain:async(chain,options)=>{
 const attempt=++calls[chain.key];
 if(chain.key==='bnb'&&attempt===1)throw Error('Pool reading limit reached');
 return readUniChain(chain,{...options,rpc:uniFixture(chain.key,{now}).rpc});
}});
assert.deepEqual(calls,{base:1,bnb:2});
assert.equal((await probe(live,{fetcher:async()=>Response.json(prices)})).ok,true);
const missing=await readUniPools({now,currentOnly:true,readChain:async(chain,options)=>{
 if(chain.key==='base')throw Error('Pool source timed out');
 return readUniChain(chain,{...options,rpc:uniFixture(chain.key,{now}).rpc});
}});
const incomplete=await probe(live,{fetcher:async()=>Response.json(missing)});
assert.equal(incomplete.ok,false);
assert.deepEqual(incomplete.sourceFailures,{base:'timeout'});
let attempts=0;
assert.equal((await probeWithRecovery(live,{pause,fetcher:async()=>Response.json(++attempts===1?missing:prices)})).ok,true);
assert.equal(attempts,2);
for(const alter of [
 p=>p.pools[0].retained=true,p=>p.chains[0].at-=3600,p=>p.chains[0].key='bnb',
 p=>p.chains[0].block++,p=>p.pools[0].price=0,p=>p.chains[0].quoteComplete=false
]){
 const bad=structuredClone(prices);alter(bad);
 assert.equal((await probe(live,{fetcher:async()=>Response.json(bad)})).ok,false);
}

const seed=(f,gap)=>{
 const book=emptyUniTradeBook(),cursor=f.head-gap;
 book.chains[f.chain.key]={chainId:f.chain.id,uni:f.chain.uni.address,startBlock:cursor,
  cursor,cursorHash:H(cursor),head:cursor,ts:f.now-gap,recentStart:cursor,recentCursor:cursor,
  recentHash:H(cursor),recentOpeningUni:{combined:'0'}};
 return book;
};
const realFetch=globalThis.fetch,realNow=Date.now;
try{
 // A provider can return valid RPC envelopes but inconsistent contracts.
 // Verify the retry moves to a different node and preserves the good chain.
 const base=uniFixture('base',{now}),bnb=uniFixture('bnb',{now}),wrong=uniFixture('bnb',{now,wrongDecimals:true});
 globalThis.fetch=async(url,{body})=>{
  const source=base.chain.rpcs.includes(url)?base:url===bnb.chain.rpcs[0]?wrong:bnb;
  const q=JSON.parse(body);
  return Response.json({id:q.id,result:await source.rpc(q.method,q.params)});
 };
 await withPublicReadContext({},async()=>{
  const reader=createUniLiveReader({readSaved:async()=>emptyUniSnapshot()});
  const current=await reader.read(),market=await reader.market();
  assert.ok(current.chains.every(c=>c.quoteComplete));
  assert.ok(market.complete);
  assert.equal(market.wallets.length,4);
  for(const f of [base,wrong,bnb]){
   assert.equal(f.requests.filter(q=>q.method==='eth_getBlockByNumber'&&q.params[0]==='latest').length,1);
   assert.ok(!f.requests.some(q=>q.method==='eth_getLogs'));
  }
  assert.ok(publicReadStats().used<=46);
 });
 for(const [key,gap] of [['base',26808],['bnb',65700],['bnb',120000]]){
  const f=uniTradeFixture(key,key==='bnb'?{entries:[]}:{}),book=seed(f,gap),original=structuredClone(book);
  const path=history(key),origin='https://'+key+gap+'.invalid';
  const handler=(req,res)=>handleUniTrades(req,res,async()=>book);
  const worker=createDashboardWorker({handlers:new Map([['/api/uni',handler]])});
  Date.now=()=>f.now*1000;
  let rejected=false,wrongHead=false,count=0;
  const batches=[];
  globalThis.fetch=async(url,init)=>{
   count++;
   assert.equal(init.redirect,'manual');
   const request=JSON.parse(init.body);
   const reply=async q=>({id:q.id,jsonrpc:'2.0',result:await f.rpc(q.method,q.params)});
   if(!Array.isArray(request))return Response.json(await reply(request));
   if(!rejected){rejected=true;return new Response('',{status:429});}
   const results=await Promise.all(request.map(reply));
   if(!wrongHead){
    wrongHead=true;
    results.at(-1).result.hash=H(0);
   }else batches.push(request);
   return Response.json(results.reverse());
  };
  const response=await worker.fetch(new Request(origin+path),{});
  const value=await response.json();
  assert.equal(value.coverage[key].current,true,JSON.stringify(value.errors));
  assert.equal(value.coverage[key].remainingBlocks,0);
  assert.equal((await probe(path,{fetcher:async()=>Response.json(value)})).ok,true);
  assert.equal(value.trades.length,key==='base'?2:0);
  assert.ok(value.trades.every(t=>t.verified&&t.usd>0));
  assert.deepEqual(book,original);
  assert.equal(Number(response.headers.get('x-dashboard-upstream-requests')),count);
  assert.ok(count<=46&&rejected&&wrongHead);
  assert.equal(batches.length,Math.ceil(gap/20000));
  let next=f.head-gap+1;
  for(const batch of batches){
   assert.ok(batch.length<=9);
   assert.equal(batch.at(-1).method,'eth_getBlockByNumber');
   assert.equal(batch.at(-1).params[0],hex(f.head));
   const pieces=batch.slice(0,-1).map(q=>q.params[0]);
   const incoming=pieces.filter(p=>Array.isArray(p.topics[2]));
   const outgoing=pieces.filter(p=>Array.isArray(p.topics[1]));
   assert.equal(incoming.length,outgoing.length);
   for(const [i,part] of incoming.entries()){
    assert.equal(Number(part.fromBlock),next);
    assert.ok(Number(part.toBlock)-next<5000);
    assert.deepEqual(outgoing[i].topics[1],part.topics[2]);
    assert.equal(outgoing[i].toBlock,part.toBlock);
    assert.equal(outgoing[i].fromBlock,part.fromBlock);
    next=Number(part.toBlock)+1;
   }
  }
  assert.equal(next,f.head+1);
  console.log(key,gap,'blocks verified in',count,'Worker requests with throttling and a mismatched head.');
 }
 // A delayed collector can leave more than a single invocation can read.
 // Exhaust a real request budget after one checkpoint, then resume via HTTP.
 const f=uniTradeFixture('base',{entries:[]}),gap=165700,book=seed(f,gap),path=history('base');
 const worker=createDashboardWorker({handlers:new Map([['/api/uni',(req,res)=>handleUniTrades(req,res,async()=>book)]])});
 let clock=f.now*1000,invocation=0;
 Date.now=()=>clock;
 const starts=[],remaining=[];
 globalThis.fetch=async(url,{body})=>{
  const request=JSON.parse(body);
  const reply=async q=>({id:q.id,result:await f.rpc(q.method,q.params)});
  if(!Array.isArray(request))return Response.json(await reply(request));
  const start=Number(request[0].params[0].fromBlock);
  starts[invocation]??=start;
  if(!invocation&&start>f.head-gap+20000){
   clock+=15000;
   return new Response('',{status:503});
  }
  return Response.json(await Promise.all(request.map(reply)));
 };
 const verified=await probeWithRecovery(path,{origin:'https://resume.invalid',pause:async ms=>{clock+=ms;},fetcher:async url=>{
  const result=await worker.fetch(new Request(url),{});
  const state=await result.clone().json();
  remaining.push(state.coverage.base.remainingBlocks);
  assert.equal(result.headers.has('x-dashboard-complete'),state.coverage.base.current);
  assert.ok(Number(result.headers.get('x-dashboard-upstream-requests'))<=46);
  invocation++;
  return result;
 }});
 assert.equal(verified.ok,true);
 assert.equal(remaining[0],145700);
 assert.equal(remaining.at(-1),0);
 assert.deepEqual(starts,[gap,...remaining.slice(0,-1)].map(left=>f.head-left+1));
 console.log('Resumed API after timeout. Remaining verified gaps:',remaining.join(', '));
}finally{globalThis.fetch=realFetch;Date.now=realNow;}

// A failed second interval must preserve the first one, including its hash.
for(const key of ['base','bnb']){
 const f=uniTradeFixture(key),book=seed(f,65700),opts={now:()=>f.now*1000,onlyChains:[key],rpcFactory:()=>f.rpc};
 let batches=0,first;
 const stopped=await advanceUniTradeFeed(book,{...opts,readTransferBatch:async(_,filters)=>{
  if(++batches===2)throw Error('UNI transfer reading limit reached');
  return filters.map(()=>[]);
 }});
 assert.equal(stopped.complete,false);
 assert.equal(stopped.book.chains[key].recentCursor,f.head-45700);
 assert.equal(stopped.book.chains[key].recentHash,H(f.head-45700));
 assert.equal(stopped.nextWindowSizes[key],5000);
 const next=await advanceUniTradeFeed(stopped.book,{...opts,windowSizes:stopped.nextWindowSizes,readTransferBatch:async(_,filters)=>{
  first??=Number(filters[0].fromBlock);
  return Promise.all(filters.map(filter=>f.rpc('eth_getLogs',[filter])));
 }});
 assert.equal(first,f.head-45700+1);
 assert.equal(next.checked[key],undefined);
 const done=await advanceUniTradeFeed(next.book,{...opts,windowSizes:next.nextWindowSizes});
 assert.equal(done.complete,true);
 assert.equal(done.book.trades.length,2);
 assert.equal(done.book.chains[key].recentCursor,f.head);
}
console.log('UNI per-network quote recovery, exact log coverage and interrupted checkpoint recovery passed.');
