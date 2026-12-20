import assert from 'node:assert/strict';
import {CFG,encodeAgg3,keccakHex,pad} from '../api/_core.mjs';
import {UNI_CHAINS,UNI_MULTICALL} from '../api/_uni-config.mjs';
import {poolProof,confirmUniTrade,advanceUniTrades,emptyUniTradeBook} from '../api/_uni-trades.mjs';
import {receiptUniTrade,SWAPS} from '../uni-trade-core.mjs';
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
const rpcFor=rows=>async(method,[call,block])=>{
 assert.equal(method,'eth_call');
 assert.equal(block,receipt.blockNumber);
 assert.equal(call.to,UNI_MULTICALL);
 assert.equal(call.data,encodeAgg3(ids.map(id=>({to:positions,data:'0x86b6be7d'+id.slice(2,52)+'0'.repeat(14)}))));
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
receipt.logs[0].topics[2]=H(8);
assert.deepEqual(await poolProof(base,rpcFor(keys),receipt),[]);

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
