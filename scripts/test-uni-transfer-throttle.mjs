import assert from 'node:assert/strict';
import {CFG,pad} from '../api/_core.mjs';
import {UNI_CHAINS} from '../api/_uni-config.mjs';
import {createUniTransferBatch} from '../api/_uni-transfers.mjs';
import {scanUniFlows} from '../api/_uni-flow-reader.mjs';
import {TRANSFER} from '../uni-trade-core.mjs';

const first='https://throttle.publicnode.invalid',chain={...UNI_CHAINS.bnb,rpcs:[first]};
const owners=CFG.wallets.map(w=>'0x'+pad(w.address));
const filters=[1,2].map(side=>{
 const topics=[TRANSFER,null,null];topics[side]=owners;
 return {address:chain.uni.address,topics,fromBlock:'0x1',toBlock:'0xc350'};
});
const realNow=Date.now,realTimer=globalThis.setTimeout;
let clock=realNow(),waits=[];
try{
 Date.now=()=>clock;
 globalThis.setTimeout=(fn,ms)=>{
  if(ms<10000&&ms!==1000)return realTimer(fn,ms);
  waits.push(ms);clock+=ms;return realTimer(fn,0);
 };
 const options={job:true,timeoutMs:60000,requestTimeoutMs:500};
 const batches=[];
 let denied=0;
 const read=createUniTransferBatch(chain,{...options,fetcher:async(url,{body})=>{
  if(url!==first){denied++;return new Response(null,{status:403});}
  const q=JSON.parse(body);
  if(q.method==='eth_chainId')return Response.json({id:q.id,result:'0x38'});
  assert.ok(Array.isArray(q));batches.push(q);
  if(batches.length===2)return new Response(null,{status:429,headers:{'Retry-After':'15'}});
  return Response.json(q.map(({id})=>({id,result:[batches.length]})));
 }});
 // The second half failed. Retry the original interval from scratch.
 assert.deepEqual(await read(filters),[Array(10).fill(3),Array(10).fill(4)]);
 assert.deepEqual(batches.slice(0,2),batches.slice(2));
 assert.deepEqual(waits,[15000]);assert.equal(denied,1);

 for(const [config,delay] of [[{job:false},0],[{preferHealthy:true},0],[{timeoutMs:9000},0],[{maxRequests:2},0],[{},20000]]){
  let calls=0;waits=[];
  const limited=createUniTransferBatch(chain,{...options,...config,fetcher:async()=>{
   calls++;return new Response(null,{status:429});
  }});
  await assert.rejects(()=>limited(filters),/HTTP 429/);
  assert.equal(calls,delay?6:2);assert.deepEqual(waits,delay?[10000,10000]:[]);
 }

 // The current scan must keep its last fully verified checkpoint when
 // providers remain unavailable. A quota envelope cannot trigger singles.
 waits=[];let scans=0;
 const readBatch=createUniTransferBatch(chain,{...options,fetcher:async(url,{body})=>{
  if(url!==first)return new Response(null,{status:429});
  const q=JSON.parse(body);
  if(q.method==='eth_chainId')return Response.json({id:q.id,result:'0x38'});
  assert.ok(Array.isArray(q));scans++;
  return Response.json(scans===1?q.map(({id})=>({id,result:[]})):{error:{message:'Too many requests'}});
 }});
 const state={recentStart:1,recentCursor:0},book={chains:{bnb:state},trades:[]};
 const hash='0x'+'1'.repeat(64);
 await assert.rejects(()=>scanUniFlows(book,chain,async()=>({hash}),{number:50000},{
  recent:true,readBatch,windowBlocks:25000,verifyInventory:false
 }),/HTTP 429/);
 assert.equal(scans,4);assert.deepEqual(waits,[10000,10000]);
 assert.equal(state.recentCursor,25000);assert.equal(state.recentHash,hash);
 assert.deepEqual(book.trades,[]);assert.deepEqual(book.flows,[]);

 // Recent scheduled scans pace full batches and bind every group to the
 // selected chain head. The archive tests above keep their original shape.
 waits=[];
 const recentTip={number:50000,hash},recent=createUniTransferBatch(chain,{...options,recentTip,fetcher:async(url,{body})=>{
  assert.equal(url,first);
  const q=JSON.parse(body);
  if(q.method==='eth_chainId')return Response.json({id:q.id,result:'0x38'});
  assert.equal(q.at(-1).method,'eth_getBlockByNumber');
  assert.equal(q.at(-1).params[0],'0xc350');
  return Response.json(q.map(({id,method})=>({id,result:method==='eth_getLogs'?[]:{number:'0xc350',hash}})));
 }});
 for(const [fromBlock,toBlock] of [['0x1','0x4e20'],['0x4e21','0x9c40']]){
  assert.deepEqual(await recent(filters.map(f=>({...f,fromBlock,toBlock}))),[[],[]]);
 }
 assert.deepEqual(waits,[1000]);
 await assert.rejects(recent(filters.map(f=>({...f,fromBlock:'0xc350',toBlock:'0xc351'}))),/Invalid fixed/);
}finally{Date.now=realNow;globalThis.setTimeout=realTimer;}
console.log('Scheduled BNB transfer cooldown, bounded retries, live reads and checkpoint safety passed.');
