import assert from 'node:assert/strict';
import {CFG,pad} from '../api/_core.mjs';
import {poolProof,advanceUniTrades,emptyUniTradeBook} from '../api/_uni-trades.mjs';
import {advanceUniStrategy} from '../api/_uni-strategy-reader.mjs';
import {emptyUniStrategy,replayUniStrategy} from '../uni-strategy-core.mjs';
import {UNI_CHAINS} from '../api/_uni-config.mjs';
import {completeUniLogs} from '../api/_uni-reader.mjs';
import {createUniTransferBatch} from '../api/_uni-transfers.mjs';
import {TRANSFER,SWAPS,receiptUniTrade} from '../uni-trade-core.mjs';
import {uniTradeFixture,tradeReceipt,H} from './fixtures/uni-trades.mjs';
import {strategyRpcFixture} from './fixtures/uni-strategy-rpc.mjs';
import {uniHealth} from './uni-health.mjs';

const {base,bnb}=UNI_CHAINS,fx={base:uniTradeFixture(),bnb:uniTradeFixture('bnb',{entries:[]})};
const opts={rpcFactory:c=>fx[c.key].rpc,now:()=>fx.base.now*1000,job:true,maxTransferWindows:0,maxWindows:3};
const original=await advanceUniTrades(emptyUniTradeBook(),opts);
assert.ok(original.complete);
const pending=structuredClone(original.book);
Object.assign(pending.trades[0],{verified:false,usd:null,price:null,note:'Swap verification pending'});
const recovered=await advanceUniTrades(pending,opts);
assert.deepEqual(recovered.book.trades,original.book.trades);
assert.equal(pending.trades[0].price,null);
assert.equal(uniHealth('trades',{...pending,runs:[{complete:true}]}).ok,false);
assert.equal(uniHealth('trades',{...recovered.book,runs:[{complete:true}]}).ok,true);
assert.equal(uniHealth('strategy',{complete:true,chains:{base:{cursor:90,head:100}}}).ok,false);
assert.equal(uniHealth('pools',{chains:[{key:'base',status:'partial'}],pools:[]}).ok,false);

// V4 settlement requires the configured manager, correct event shape,
// swap direction and exact token amount. No amount comes from a spot quote.
const manager='0x498581ff718922c3f8e6a244956af099b2652b2b';
const swap=(amount,reference)=>({...reference,address:manager,topics:[[...SWAPS][2],H(1),H(2)],
 data:'0x'+[-250000000n,amount,1n,1n,0n,500n].map(n=>BigInt.asUintN(256,n).toString(16).padStart(64,'0')).join('')});
const {receipt}=tradeReceipt(base,{pool:manager,uni:25,usd:250});
const amount=25n*10n**18n;
receipt.logs[2]=swap(amount,receipt.logs[2]);
assert.deepEqual(await poolProof(base,null,receipt),[manager]);
receipt.logs[2]=swap(amount-1n,receipt.logs[2]);
assert.deepEqual(await poolProof(base,null,receipt),[]);

// Strategy rechecks a pending trade from its own already loaded receipt.
const f=strategyRpcFixture('open'),old=f.trade.trades[0],canonical=f.receipts.get(old.hash);
canonical.logs[1].topics[1]='0x'+pad(manager);
canonical.logs.push({...swap(amount,canonical.logs[1]),logIndex:'0x2'});
const tx=await f.rpc('eth_getTransactionByHash',[old.hash]);
const ts=Number((await f.rpc('eth_getBlockByNumber',[canonical.blockNumber,false])).timestamp);
const saved=receiptUniTrade({chain:base,wallets:f.book.wallets,transaction:tx,receipt:canonical,ts}).trade;
assert.equal(saved.verified,false);
f.trade.trades=[saved];
const read=()=>advanceUniStrategy(emptyUniStrategy(f.book.wallets),{trade:f.trade,lpBook:f.lpBook,
 rpcFactory:()=>f.rpc,readBatchFactory:()=>f.readBatch,now:()=>f.now*1000});
const strategy=await read();
assert.equal(strategy.complete,true,JSON.stringify(strategy.errors));
assert.equal(strategy.book.events.find(e=>e.hash===saved.hash).trade.usd,250);
assert.equal(saved.usd,null);
replayUniStrategy(strategy.book);
// New fills can reach cash accounting before either scheduled trade history
// or an independent API invocation. Reuse the canonical receipt exactly once.
f.trade.trades=[];
f.calls.length=0;
const direct=await read();
assert.equal(direct.complete,true,JSON.stringify(direct.errors));
assert.equal(direct.book.events.find(e=>e.hash===saved.hash).trade.usd,250);
assert.equal(f.calls.filter(c=>c.method==='eth_getTransactionReceipt'&&c.params[0]===saved.hash).length,1);
assert.deepEqual(replayUniStrategy(direct.book),replayUniStrategy(strategy.book));
assert.deepEqual(f.trade.trades,[]);
canonical.logs.at(-1).removed=true;
const rejected=await read();
assert.equal(rejected.complete,false);
assert.equal(rejected.book.chains.base.cursor,99);
delete canonical.logs.at(-1).removed;
const payment=canonical.logs[0];
canonical.logs[0]={...payment,address:'0x'+'a'.repeat(40)};
const noDollars=await read();
assert.equal(noDollars.complete,false);
assert.match(noDollars.errors.base,/trade cost is not verified/);
assert.equal(noDollars.book.chains.base.cursor,99);
canonical.logs[0]=payment;
canonical.logs.at(-1).data=swap(amount-1n,canonical.logs[1]).data;
const unknown=await read();
assert.equal(unknown.complete,false);
assert.equal(unknown.book.events.length,0);
assert.equal(unknown.book.chains.base.cursor,99);
f.trade.trades=[saved];
const failed=await read();
assert.equal(failed.complete,false);
assert.equal(failed.book.chains.base.cursor,99);
assert.equal(failed.book.events.length,0);

// A provider may reject both JSON batches and OR topics. Enumerate the
// exact original wallet filters and only return after both have succeeded.
const owners=CFG.wallets.map(w=>'0x'+pad(w.address)),queried=[];
const get=createUniTransferBatch({...bnb,rpcs:['https://bnb.publicnode.invalid']},{fetcher:async(url,options)=>{
 const q=JSON.parse(options.body);
 if(q.method==='eth_chainId')return Response.json({id:1,result:'0x38'});
 if(Array.isArray(q)||Array.isArray(q.params[0].topics[1]))return new Response('',{status:400});
 const filter=q.params[0];assert.equal(filter.address,bnb.uni.address);queried.push(filter.topics[1]);
 return Response.json({id:1,result:[]});
}});
assert.deepEqual(await get([{address:bnb.uni.address,fromBlock:'0x1',toBlock:'0x1388',topics:[TRANSFER,owners,null]}]),[[]]);
assert.deepEqual(queried,owners);
const intervals=[];
const grouped=createUniTransferBatch({...bnb,rpcs:['https://grouped.publicnode.invalid']},{fetcher:async(url,options)=>{
 const q=JSON.parse(options.body);
 if(q.method==='eth_chainId')return Response.json({id:1,result:'0x38'});
 assert.equal(q.length,10);
 return Response.json(q.map(({id,params:[filter]})=>{
   intervals.push([Number(filter.fromBlock),Number(filter.toBlock)]);
   return {id,result:[{block:filter.fromBlock}]};
 }).reverse());
}});
const batch=await grouped([1,2].map(side=>{
 const topics=[TRANSFER,null,null];topics[side]=owners;
 return {address:bnb.uni.address,fromBlock:'0x1',toBlock:'0x61a8',topics};
}));
assert.deepEqual(batch.map(row=>row.length),[5,5]);
const expected=Array.from({length:5},(_,i)=>[i*5000+1,(i+1)*5000]);
assert.deepEqual(intervals,[...expected,...expected]);
const logs=await completeUniLogs(async(method,[filter])=>{
 if(Array.isArray(filter.topics[0]))throw Error('Pool source HTTP 400');
 return [{topics:filter.topics}];
},[manager],1,2);
assert.equal(new Set(logs.map(l=>l.topics[0])).size,2);
console.log('UNI missed price recovery, immutable cash proof, reporting and BNB filter fallbacks passed.');
