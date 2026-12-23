import assert from 'node:assert/strict';
import {CFG,encodeAgg3,keccakHex,pad} from '../api/_core.mjs';
import {UNI_CHAINS,UNI_MULTICALL} from '../api/_uni-config.mjs';
import {poolProof,confirmUniTrade,advanceUniTrades,emptyUniTradeBook} from '../api/_uni-trades.mjs';
import {receiptUniTrade,SWAPS,ONEINCH_PROTOCOL} from '../uni-trade-core.mjs';
import {H,tradeReceipt,uniTradeFixture} from './fixtures/uni-trades.mjs';

const {base}=UNI_CHAINS,manager='0x498581ff718922c3f8e6a244956af099b2652b2b';
const positions='0x7c5f5a4bbd8fd63184577525326123b519429bdc';
const abi=n=>H(BigInt.asUintN(256,BigInt(n))).slice(2);
function response(rows){
 let offsets='',data='';
 for(const row of rows){
  offsets+=abi(rows.length*32+data.length/2);
  data+=abi(1)+abi(64)+abi(row.length/2)+row;
 }
 return '0x'+abi(32)+abi(rows.length)+offsets+data;
}
const key=fee=>[base.stables[0].address,base.uni.address,fee,10,0].map(abi).join('');
const keys=[key(500),key(1000)],ids=keys.map(k=>'0x'+keccakHex(k));
const {receipt,transaction}=tradeReceipt(base,{pool:manager,uni:10,usd:80});
const swap=(i,amount)=>({...receipt.logs[2],logIndex:'0x'+(i+2),
 topics:[[...SWAPS][2],ids[i],H(9)],data:'0x'+[-40000000n,amount,1,1,0,500].map(abi).join('')});
const unit=10n**18n;
receipt.logs.splice(2,1,swap(0,4n*unit),swap(1,6n*unit));
const rpcFor=(rows,expectedIds=ids)=>async(method,[call,block])=>{
 assert.equal(method,'eth_call');
 assert.equal(block,receipt.blockNumber);
 assert.equal(call.to,UNI_MULTICALL);
 assert.equal(call.data,encodeAgg3(expectedIds.map(id=>({to:positions,data:'0x86b6be7d'+id.slice(2,52)+'0'.repeat(14)}))));
 return response(rows);
};
const evidence={receipt,tx:transaction,ts:1794661200};
const saved=receiptUniTrade({chain:base,receipt,transaction,ts:evidence.ts,wallets:CFG.wallets.map(w=>w.address)}).trade;
assert.equal(saved.usd,null);
const recovered=await confirmUniTrade(base,rpcFor(keys),saved,evidence);
assert.equal(recovered.usd,80);
assert.equal(recovered.price,8);
assert.equal(saved.usd,null);
assert.equal(await confirmUniTrade(base,rpcFor([key(499),keys[1]]),saved,evidence),saved);
await assert.rejects(()=>confirmUniTrade(base,rpcFor(keys),{...saved,quote:[]},evidence),/execution changed/);
receipt.logs[3]=swap(1,10n*unit);
assert.deepEqual(await poolProof(base,rpcFor(keys),receipt),[]);
receipt.logs[3]=swap(1,6n*unit-1n);
assert.deepEqual(await poolProof(base,rpcFor(keys),receipt),[]);
receipt.logs[3]=swap(1,6n*unit);
receipt.logs[3].logIndex='0x2';
assert.deepEqual(await poolProof(base,null,receipt),[]);
receipt.logs[3].logIndex=null;
assert.deepEqual(await poolProof(base,null,receipt),[]);
receipt.logs[3].logIndex='0x3';
// Reproduce the pending Base buy's event pattern with synthetic pool IDs.
// The middle pool is unlisted and emits (0, 0). Only the two nonempty
// swaps may contribute to the proof, and both must keep their exact keys.
{
 const fx=tradeReceipt(base,{pool:manager,usd:10}),r=fx.receipt,quantity=2173232297616087026n;
 const bridge='0x'+'a'.repeat(40);
 const poolKeys=[[base.stables[0].address,bridge],[bridge,base.uni.address]]
  .map(pair=>[...pair,500,10,0].map(abi).join(''));
 const activeIds=poolKeys.map(k=>'0x'+keccakHex(k));
 const event=(index,id,a,b)=>({...r.logs[2],logIndex:H(index),topics:[[...SWAPS][2],id,H(9)],
  data:'0x'+[a,b,1,1,0,500].map(abi).join('')});
 const first=event(2,activeIds[0],-10000000n,9995000n),empty=event(3,H(555),0n,0n);
 const last=event(4,activeIds[1],-9995000n,quantity);
 r.logs[0].data=H(quantity);
 r.logs.splice(2,1,first,empty,last);
 const proof=rpcFor(poolKeys,activeIds),input={...evidence,receipt:r,tx:fx.transaction};
 const pending=receiptUniTrade({chain:base,receipt:r,transaction:input.tx,ts:input.ts,wallets:CFG.wallets.map(w=>w.address)}).trade;
 const priced=await confirmUniTrade(base,proof,pending,input);
 assert.equal(priced.verified,true);
 assert.equal(priced.usd,10);
 assert.equal(priced.price,10/(Number(quantity)/1e18));
 assert.equal(priced.raw,quantity.toString());
 assert.equal(pending.usd,null);
 assert.deepEqual(await poolProof(base,rpcFor([poolKeys[0],key(499)],activeIds),r),[]);
 const check=logs=>poolProof(base,proof,{...r,logs:[...r.logs.slice(0,2),...logs]});
 assert.deepEqual(await check([empty]),[]);
 assert.deepEqual(await check([first,empty,event(4,activeIds[1],-9995000n,quantity-1n)]),[]);
 for(const bad of [event(3,H(555),0n,1n),event(3,H(555),-1n,0n),event(3,H(555),1n,1n),
   {...empty,logIndex:first.logIndex},{...empty,data:'0x'},{...empty,topics:[...empty.topics,H(1)]}])
  assert.deepEqual(await check([first,bad,last]),[]);
}

// A two-pool buy pays a fee via the router. The exact wallet quantity and
// actual cash spent, rather than the gross pool payout, set the execution cost.
const routed=structuredClone(receipt),router=transaction.to,wallet=transaction.from,fee='0x'+'7'.repeat(40);
const move=(from,to,n,i)=>({...receipt.logs[0],topics:[receipt.logs[0].topics[0],'0x'+pad(from),'0x'+pad(to)],
 data:H(n),logIndex:'0x'+i.toString(16)});
routed.logs=[...routed.logs.slice(1),move(manager,router,10n*unit,4),move(router,fee,unit/10n,5),move(router,wallet,99n*unit/10n,6)];
const viaRouter={...evidence,receipt:routed};
const candidate=receiptUniTrade({chain:base,receipt:routed,transaction,ts:evidence.ts,wallets:CFG.wallets.map(w=>w.address)}).trade;
const paid=await confirmUniTrade(base,rpcFor(keys),candidate,viaRouter);
assert.equal(paid.raw,'9900000000000000000');
assert.equal(paid.usd,80);
assert.equal(paid.price,80/9.9);
assert.equal(candidate.verified,false);
const denied=async(r,why,rpc=rpcFor(keys))=>{
 const checks=[];
 assert.deepEqual(await poolProof(base,rpc,r,checks),[]);
 assert.deepEqual(checks,[{pool:manager,reason:why}]);
};
for (const n of [1n,-1n]) {
 const incorrect=structuredClone(routed);
 incorrect.logs.at(-1).data=H(99n*unit/10n+n);
 await denied(incorrect,'v4_wallet_path_mismatch');
}
const other=structuredClone(routed);
other.logs.at(-1).topics[1]=H(42);
await denied(other,'v4_wallet_path_mismatch');
const unrelated=structuredClone(routed);
unrelated.logs.push(move(fee,wallet,unit,7));
await denied(unrelated,'v4_wallet_path_mismatch');
const wrong=structuredClone(routed);
wrong.logs[2].data=swap(1,6n*unit-1n).data;
await denied(wrong,'v4_amount_mismatch');
const sell=structuredClone(routed);
sell.logs=[...sell.logs.slice(0,3),move(wallet,router,101n*unit/10n,4),move(router,fee,unit/10n,5),move(router,manager,10n*unit,6)];
sell.logs[0].topics=[sell.logs[0].topics[0],'0x'+pad(manager),'0x'+pad(wallet)];
for(const i of [1,2])sell.logs[i].data='0x'+[40000000n,-BigInt(i===1?4:6)*unit,1,1,0,500].map(abi).join('');
const spent=receiptUniTrade({chain:base,receipt:sell,transaction,ts:evidence.ts,wallets:CFG.wallets.map(w=>w.address)}).trade;
const sale=await confirmUniTrade(base,rpcFor(keys),spent,{...evidence,receipt:sell});
assert.equal(sale.raw,'10100000000000000000');
assert.equal(sale.price,80/10.1);
assert.equal(sale.side,'sell');

// When a pool was created without the NFT manager, full PoolKeys from calldata
// can still prove the event IDs. One wrong key cannot identify either swap.
const calldata={...transaction,input:'0x3593564c'+abi(32)+keys.join(abi(0))};
const missingKey=abi(0).repeat(5);
assert.deepEqual(await confirmUniTrade(base,null,candidate,{...viaRouter,tx:calldata}),paid);
await denied(routed,'v4_pool_key_unavailable',rpcFor([keys[0],missingKey]));
await denied(routed,'v4_pool_key_mismatch',rpcFor([key(499),keys[1]]));
const misidentified={...transaction,input:'0x3593564c'+key(499)+key(998)};
assert.equal(await confirmUniTrade(base,rpcFor([missingKey,missingKey]),candidate,{...viaRouter,tx:misidentified}),candidate);
receipt.logs[0].topics[2]=H(8);
assert.deepEqual(await poolProof(base,rpcFor(keys),receipt),[]);

// Independently verify a direct 1inch V6 swap with an unlisted intermediate
// pool. The receipt, not the calldata minimum or pool quote, sets both amounts.
const v6=structuredClone(routed),executor='0x'+'b'.repeat(40);
const signature='swap(address,(address,address,address,address,uint256,uint256,uint256),bytes)';
const selector='0x'+keccakHex(Buffer.from(signature).toString('hex')).slice(0,8);
assert.equal(selector,'0x07ed2379');
const args=[executor,base.stables[0].address,base.uni.address,executor,wallet,80000000,9n*unit,0,288,32,1];
const routerTx=(changes={})=>({...transaction,to:ONEINCH_PROTOCOL,chainId:'0x2105',
 input:selector+args.map((arg,i)=>abi(changes[i]??arg)).join('')});
v6.logs[0].topics[2]='0x'+pad(executor);
v6.logs.splice(3,3,move(manager,executor,10n*unit,4),move(executor,fee,unit/10n,5),
 move(executor,ONEINCH_PROTOCOL,99n*unit/10n,6),move(ONEINCH_PROTOCOL,wallet,99n*unit/10n,7));
const fromRouter=(tx=routerTx(),r=v6)=>receiptUniTrade({chain:base,receipt:r,transaction:tx,
 ts:evidence.ts,wallets:CFG.wallets.map(w=>w.address)}).trade;
assert.equal(fromRouter().usd,80);
assert.equal(fromRouter().price,80/9.9);
assert.equal(fromRouter(routerTx({4:0})).raw,paid.raw);
const savedRoute=fromRouter(transaction);
assert.equal(savedRoute.verified,false);
const noPoolReads=async()=>assert.fail('An authenticated direct swap needs no pool registry lookup');
const confirmed=await confirmUniTrade(base,noPoolReads,savedRoute,{...evidence,tx:routerTx(),receipt:v6});
assert.equal(confirmed.price,80/9.9);
assert.equal(savedRoute.price,null);
for(const tx of [routerTx({1:fee}),routerTx({2:fee}),routerTx({3:fee}),routerTx({4:fee}),
  routerTx({5:79999999}),routerTx({6:10n*unit}),routerTx({8:256}),routerTx({9:64}),
  {...routerTx(),chainId:'0x38'},{...routerTx(),to:fee},{...routerTx(),value:'0x1'},
  {...routerTx(),input:'0xdeadbeef'+routerTx().input.slice(10)},{...routerTx(),blockHash:H(99)}])
 assert.equal(fromRouter(tx).usd,null);
const impostor=structuredClone(v6);
impostor.logs.at(-1).topics[1]='0x'+pad(fee);
assert.equal(fromRouter(routerTx(),impostor).usd,null);
assert.equal(fromRouter(routerTx(),{...v6,to:fee}).usd,null);
assert.equal(fromRouter(routerTx(),{...v6,from:fee}).usd,null);
const extra=structuredClone(v6);
extra.logs.push(move(executor,wallet,1n,8));
assert.equal(fromRouter(routerTx(),extra).usd,null);

// A known third-party V3 factory must return the emitting contract at that block.
const sushi='0xc35dadb65012ec5796536bd9864ed8773abc74c4';
const {receipt:v3}=tradeReceipt(base);
const pool=v3.logs[2].address,tokens=pad(base.stables[0].address)+pad(base.uni.address);
const registry=address=>async(method,[call,block])=>{
 assert.equal(block,v3.blockNumber);
 if(call.data.includes('c45a0155'))return response([pad(sushi),pad(base.stables[0].address),pad(base.uni.address),abi(500)]);
 assert.equal(call.data,encodeAgg3([{to:sushi,data:'0x1698ee82'+tokens+abi(500)}]));
 return response([pad(address)]);
};
assert.deepEqual(await poolProof(base,registry(pool),v3),[pool]);
assert.deepEqual(await poolProof(base,registry(manager),v3),[]);

const withoutQuote={...v3,logs:v3.logs.filter(l=>l.address!==base.stables[0].address)};
const unpriced=receiptUniTrade({chain:base,receipt:withoutQuote,transaction,ts:evidence.ts,wallets:CFG.wallets.map(w=>w.address)}).trade;
const diagnostic={pools:[]};
assert.equal(await confirmUniTrade(base,registry(pool),unpriced,{...evidence,receipt:withoutQuote},diagnostic),unpriced);
assert.equal(diagnostic.reason,'missing_quote');

// A failed proof only emits fixed categories and contract identifiers in job mode.
const fx={base:uniTradeFixture(),bnb:uniTradeFixture('bnb',{entries:[]})};
const options={job:true,now:()=>fx.base.now*1000,rpcFactory:c=>fx[c.key].rpc,maxTransferWindows:0};
const {book}=await advanceUniTrades(emptyUniTradeBook(),options);
const trade=book.trades[0];
Object.assign(trade,{verified:false,usd:null,price:null});
const fake='0x'+'a'.repeat(40);
const blocked=await advanceUniTrades(book,{...options,rpcFactory:c=>async(method,params)=>{
 if(method==='eth_call'&&params[0].data.includes('c45a0155'))
  return response([pad(fake),pad(base.stables[0].address),pad(base.uni.address),abi(500)]);
 return fx[c.key].rpc(method,params);
}});
assert.deepEqual(blocked.diagnostics,[{chain:'base',block:trade.block,reason:'unconfirmed_swap',
 pools:[{pool:fx.base.pool,factory:fake,reason:'unsupported_factory'}]}]);
assert.equal(blocked.book.trades[0].usd,null);
assert.equal('diagnostics' in blocked.book,false);
assert.equal('diagnostics' in await advanceUniTrades(book,{...options,job:false}),false);
console.log('UNI split pool proof, registry mismatch and scheduled diagnostics passed.');
