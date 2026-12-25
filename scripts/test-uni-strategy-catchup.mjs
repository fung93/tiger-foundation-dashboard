import assert from 'node:assert/strict';
import {advanceUniStrategy,quietStrategyInterval} from '../api/_uni-strategy-reader.mjs';
import {strategyRpcFixture} from './fixtures/uni-strategy-rpc.mjs';
import {emptyUniStrategy,replayUniStrategy,strategyTokens,STRATEGY_ASSETS} from '../uni-strategy-core.mjs';
import {UNI_CHAINS} from '../api/_uni-config.mjs';
import {TRANSFER} from '../uni-trade-core.mjs';
import {pad} from '../api/_core.mjs';
import {withPublicReadContext,publicReadStats} from '../api/_read-context.mjs';

const first=strategyRpcFixture('reuse'),{base}=UNI_CHAINS;
const options=f=>({rpcFactory:()=>f.rpc,readBatchFactory:()=>f.readBatch,lpBook:f.lpBook,trade:f.trade,now:()=>f.now*1000});
const prior=(await advanceUniStrategy(emptyUniStrategy(first.book.wallets),options(first))).book;
const original=structuredClone(prior),from=first.head+1,gap=65045,head=first.head+gap;
const current=strategyRpcFixture('reuse',{head});
const tip={number:'0x'+head.toString(16),hash:'0x'+(head+1000).toString(16).padStart(64,'0')};
const rows=queries=>queries.map(q=>({id:q.id,jsonrpc:'2.0',result:q.id===0?'0x2105':q.id===1?{...tip}:[]})).reverse();
const checked=[],urls=[];
const simulated=async(url,init)=>{
 urls.push(url);
 if(urls.length===1)return new Response('',{status:403});
 const queries=JSON.parse(init.body);
 assert.equal(queries[0].method,'eth_chainId');
 assert.deepEqual(queries[1],{jsonrpc:'2.0',id:1,method:'eth_getBlockByNumber',params:[tip.number,false]});
 assert(queries.length<=8);
 for(const request of queries.slice(2)){
  assert.equal(request.method,'eth_getLogs');
  const filter=request.params[0];
  assert(Number(filter.toBlock)-Number(filter.fromBlock)<5000);
  checked.push(filter);
 }
 return Response.json(rows(queries));
};
const quietRead=(...args)=>quietStrategyInterval(...args,simulated);
const failIfCalled=()=>async()=>assert.fail('Already proved the complete empty interval');
const fast=await advanceUniStrategy(prior,{...options(current),readBatchFactory:failIfCalled,quietRead});
assert.equal(fast.complete,true,JSON.stringify(fast.errors));
assert.equal(fast.book.chains.base.cursor,head);
assert.equal(fast.book.events.length,prior.events.length);
assert.deepEqual(replayUniStrategy(fast.book),replayUniStrategy(prior));
assert.deepEqual(prior,original);
assert.notEqual(urls[0],urls[1]);
assert.equal(urls.length,1+Math.ceil(gap/10000));
const indexes=prior.wallets.map(a=>'0x'+pad(a));
const manager=STRATEGY_ASSETS.base.npm;
for(let a=from;a<=head;a+=5000){
 const part=checked.filter(q=>Number(q.fromBlock)===a&&Number(q.toBlock)===Math.min(a+4999,head));
 assert.equal(part.length,3);
 for(const q of part.slice(0,2))assert.deepEqual(q.address,[...strategyTokens('base').map(t=>t.address),manager]);
 assert.deepEqual(part[0].topics,[TRANSFER,indexes]);
 assert.deepEqual(part[1].topics,[TRANSFER,null,indexes]);
 assert.equal(part[2].address,manager);
 assert.equal(part[2].topics[0].length,3);
 assert.deepEqual(part[2].topics[1],Object.values(prior.positions).map(p=>'0x'+pad(BigInt(p.id).toString(16))));
}
const logCount=urls.length,callCount=current.calls.length;
// A normal ten-second poll can verify five new Base blocks with one batch.
const warm=strategyRpcFixture('reuse',{head:first.head+5}),batches=[];
const short=await advanceUniStrategy(prior,{...options(warm),readBatchFactory:failIfCalled,
 quietRead:(...args)=>quietStrategyInterval(...args,async(_url,{body})=>{
  const requests=JSON.parse(body);batches.push(requests);
  const result=rows(requests);
  result.find(r=>r.id===1).result=await warm.rpc('eth_getBlockByNumber',requests[1].params);
  return Response.json(result);
 })});
assert.equal(short.complete,true,JSON.stringify(short.errors));
assert.equal(batches.length,1);
assert.equal(batches[0].length,5);
assert.equal(warm.calls[0].params[0],'latest');
assert.equal(warm.calls.filter(q=>q.method==='eth_call').length,1);
assert.equal(warm.calls.at(-1).params[0],batches[0][1].params[0]);
assert.deepEqual(replayUniStrategy(short.book),replayUniStrategy(prior));
const active=await advanceUniStrategy(prior,{...options(warm),quietRead:async()=>false});
assert.equal(active.complete,true);
assert.deepEqual(active.book,short.book);
for(const mutate of [
 r=>r.pop(),r=>r[0].id=r[1].id,r=>r.at(-1).result='0x38',r=>r[1].error={code:-32005},
 r=>r.at(-2).result=null,r=>r.at(-2).result.hash=prior.chains.base.hash,r=>r.at(-2).result.number='0x1',
 r=>r[0].jsonrpc='1.0',r=>r[1].result=null,r=>r[0].result=[{}],r=>r[1].result=[{}],r=>r[2].result=[{}]
]){
 const malformed=async(_url,{body})=>{const replies=rows(JSON.parse(body));mutate(replies);return Response.json(replies);};
 assert.equal(await quietStrategyInterval(base,prior.wallets,prior.positions,from,head,tip.hash,Date.now()+5000,malformed),false);
}
// Exercise the Worker's real request accounting and failover with no network.
const savedFetch=globalThis.fetch,attempts=[];
const read=()=>quietStrategyInterval(base,prior.wallets,prior.positions,from,head,tip.hash,Date.now()+5000);
try{
 globalThis.fetch=async(url,init)=>{
  assert.equal(init.redirect,'manual');
  attempts.push(url);
  if(attempts.length===1)return new Response('',{status:403});
  return Response.json(rows(JSON.parse(init.body)));
 };
 await withPublicReadContext({},async()=>{
  assert.equal(await read(),true);
  assert.equal(publicReadStats().used,logCount);
 });
 assert.notEqual(attempts[0],attempts[1]);
 await withPublicReadContext({},async()=>{
  assert.equal(await read(),true);
  assert.equal(attempts[logCount],attempts[1]);
  assert.equal(publicReadStats().used,logCount-1);
 });
 await withPublicReadContext({},async()=>{
  await assert.rejects(read(),e=>e.budgetExhausted===true);
  assert.equal(publicReadStats().used,2);
 },{limit:2});
}finally{globalThis.fetch=savedFetch;}
// Activity, malformed batches and denied queries must all preserve the
// standard scanner. The first unread block is exactly the previous cursor+1.
const seen=[];
const slow=await advanceUniStrategy(prior,{...options(current),quietRead:async()=>false,
 readBatchFactory:()=>async filters=>{seen.push(Number(filters[0].fromBlock));return current.readBatch(filters);}});
assert.equal(slow.complete,false);
assert.equal(seen[0],from);
assert.equal(slow.book.chains.base.cursor,first.head+20000);
const changed=strategyRpcFixture('reuse',{head});
const token=STRATEGY_ASSETS.base.uni;
changed.book.chains.base.balances[prior.wallets[0]][token]='1';
const mismatch=await advanceUniStrategy(prior,{...options(changed),quietRead:async()=>true});
assert.equal(mismatch.complete,false);
assert.match(mismatch.errors.base,/opening balances changed/);
assert.equal(mismatch.book.chains.base.cursor,first.head);
assert.deepEqual(mismatch.book.chains.base.balances,prior.chains.base.balances);
const faulty=strategyRpcFixture('reuse',{head,badPosition:true});
const failed=await advanceUniStrategy(prior,{...options(faulty),quietRead:async()=>true});
assert.equal(failed.complete,false);
assert.match(failed.errors.base,/LP token identity changed/);
assert.equal(failed.book.chains.base.cursor,first.head);
assert.equal(failed.book.chains.base.hash,prior.chains.base.hash);
assert.deepEqual(failed.book.events,prior.events);
const during=strategyRpcFixture('reuse',{head});
let tipReads=0;
const reorg=await advanceUniStrategy(prior,{...options(during),quietRead:async()=>true,rpcFactory:()=>async(method,params)=>{
 const result=await during.rpc(method,params);
 if(method==='eth_getBlockByNumber'&&Number(result.number)===head&&++tipReads>1)result.hash='0x'+'f'.repeat(64);
 return result;
}});
assert.equal(reorg.complete,false);
assert.equal(reorg.book.chains.base.cursor,first.head);
assert.deepEqual(prior,original);
console.log('UNI cash catch-up verified',gap,'blocks with',logCount,'batch requests including a 403 and',callCount,'chain reads. Activity, malformed logs, changed positions and reorgs stay protected.');
