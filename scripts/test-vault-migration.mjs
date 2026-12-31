import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ACTIVE_WALLETS,MAIN_WALLET,VAULT_WALLET,FORMER_VAULT,OLD_THROUGH,VAULT_RECEIPTS,vaultReceipt} from '../vault-config.mjs';
import {CFG,VAULT} from '../api/_core.mjs';
import {WALLETS as kat} from '../kat-core.mjs';
import {WALLETS as vkat} from '../vkat-core.mjs';
import {advanceUniStrategy} from '../api/_uni-strategy-reader.mjs';
import {replayUniStrategy,valueUniStrategy,strategyTokens,validateUniStrategy} from '../uni-strategy-core.mjs';
import {CHECKS} from './verify-cloudflare.mjs';
import {scanUniFlows} from '../api/_uni-flow-reader.mjs';
import {UNI_CHAINS} from '../api/_uni-config.mjs';
import {validUniTradeBook} from '../api/_uni-trades.mjs';
import {strategyRpcFixture} from './fixtures/uni-strategy-rpc.mjs';
import {buildUniLPAccounting} from '../uni-accounting.mjs';
import {H,ZERO} from './fixtures/uni-strategy.mjs';
import {prepareVault} from './migrate-tiger-vault.mjs';
const read=name=>JSON.parse(readFileSync(new URL('../'+name+'.json',import.meta.url)));
const book=read('uni-strategy'),lp=read('lpbook'),trades=read('uni-trades');
assert.deepEqual(prepareVault(lp,book,trades),{lp,cash:book,trade:trades});
assert.equal(VAULT.address,VAULT_WALLET);
for(const pair of [CFG.wallets.map(w=>w.address),kat,vkat,book.wallets,lp.wallets,trades.wallets])assert.deepEqual(pair,ACTIVE_WALLETS);
validUniTradeBook(trades);
assert(trades.trades.some(t=>t.owner===FORMER_VAULT));
assert(!trades.trades.some(t=>VAULT_RECEIPTS.some(e=>e.hash===t.hash)));
assert(!trades.flows.some(t=>VAULT_RECEIPTS.some(e=>e.hash===t.hash)));
assert.deepEqual(trades.flows.filter(f=>f.block===OLD_THROUGH.base&&f.chain==='base').map(f=>f.raw),['427142626518175494']);
const last=lp.positions['base:7070560'];
assert.equal(last.status,'closed');
assert.equal(last.wallet,FORMER_VAULT);
const view=buildUniLPAccounting(lp,{alltime:{history:[]}});
assert(view.positions.some(p=>p.key===last.key&&p.owner===FORMER_VAULT));
// Keep this regression anchored at the real closing receipt even as the
// scheduled writers append new positions, trades and transfers.
const start=OLD_THROUGH.base,prefix=structuredClone(book);
prefix.events=prefix.events.filter(e=>e.chain==='base'&&e.block<=start);
const keys=new Set(prefix.events.flatMap(e=>e.lp.map(op=>'base:'+op.id)));
prefix.positions=Object.fromEntries(Object.entries(prefix.positions).filter(([k])=>keys.has(k)));
const close=prefix.events.find(e=>e.block===start);
prefix.chains={base:{...prefix.chains.base,cursor:start,hash:close.blockHash,balances:null}};
prefix.owed={};prefix.complete=false;
validateUniStrategy(prefix);
assert.throws(()=>replayUniStrategy(prefix));
const [uni,usd]=VAULT_RECEIPTS,stamp=[1798677890,1798680373];
const handoff=VAULT_RECEIPTS.map((r,i)=>({id:'base:'+r.hash,chain:'base',block:r.block,blockHash:r.blockHash,hash:r.hash,
  index:[22,9][i],ts:stamp[i],moves:[{from:FORMER_VAULT,to:VAULT_WALLET,token:r.token,raw:r.raw}],lp:[],prices:{},trade:null}));
const balances=Object.fromEntries(ACTIVE_WALLETS.map(w=>[w,Object.fromEntries(strategyTokens('base').map(t=>[t.address,'0']))]));
balances[MAIN_WALLET][usd.token]='14';
balances[VAULT_WALLET][uni.token]=uni.raw;
balances[VAULT_WALLET][usd.token]=usd.raw;
const proof=structuredClone(prefix);
proof.events.push(...handoff);
Object.assign(proof.chains.base,{cursor:usd.block,hash:usd.blockHash,head:usd.block,ts:stamp[1],balances});
const unsettled=structuredClone(proof);
unsettled.retiredVault.owed[last.key].a0='1';
assert.throws(()=>replayUniStrategy(unsettled),/unverified receivables/);
const result=replayUniStrategy(proof);
assert.equal(result.wallets.length,strategyTokens('base').length*2);
assert(result.wallets.every(w=>w.owner!==FORMER_VAULT));
assert.equal(result.wallets.find(w=>w.owner===VAULT_WALLET&&w.token===usd.token).reserve,usd.raw);
assert.equal(result.wallets.find(w=>w.owner===VAULT_WALLET&&w.token===uni.token).quantity,uni.raw);
assert(!result.funding.some(e=>e.block>start)&&!result.settlements.some(e=>e.block>start));
assert(Math.abs(result.capitalUsd-1598.489251)<1e-7&&Math.abs(result.originalUsd-49.982336)<1e-7);
for(const change of [e=>e.moves[0].raw='16',e=>e.moves[0].to='0x077a28450022cac962b1539f7dd3196ad7d56888',
 e=>e.moves[0].from=MAIN_WALLET,e=>e.blockHash=H(4),e=>e.moves[0].token=usd.token]){
 const tampered=structuredClone(proof),e=tampered.events.at(-2);change(e);
 assert(!vaultReceipt(e));
 assert.throws(()=>replayUniStrategy(tampered));
}
// Run the production receipt scanner against ABI-shaped blocks, no RPC.
const hashes=new Map(proof.events.map(e=>[e.block,e.blockHash])),times=new Map(proof.events.map(e=>[e.block,e.ts]));
async function sync({missing=false,badReceipt=false}={}){
 const source={book:structuredClone(proof),trade:{book:{wallets:ACTIVE_WALLETS}}};
 if(missing)source.book.events.pop();
 const f=strategyRpcFixture(null,{source,fromBlock:start+1,hashes,times,badReceipt});
 const scanned=await advanceUniStrategy(prefix,{rpcFactory:()=>f.rpc,readBatchFactory:()=>f.readBatch,
   job:true,trade:{book:{chains:{base:{transferStart:prefix.chains.base.startBlock}}},trades:trades.trades.filter(t=>t.chain==='base'&&t.block<=start)},
   lpBook:{positions:{}},maxWindows:4,now:()=>stamp[1]*1000});
 assert(!f.calls.some(c=>c.method==='eth_getLogs'&&Array.isArray(c.params[0].topics[0])),
   'Zeroed former Vault NFTs are not live subscriptions');
 return scanned;
}
// The independent UNI transfer reader must still prove its opening
// inventory, including the exact units returned in the final old-wallet LP.
const feed=structuredClone(trades);
feed.flows=feed.flows.filter(f=>f.chain!=='base'||f.block<=start);
feed.trades=feed.trades.filter(f=>f.chain!=='base'||f.block<=start);
Object.assign(feed.chains.base,{recentCursor:start,recentHash:close.blockHash});
const before=structuredClone(feed.flows);
const chain=UNI_CHAINS.base,tip={number:usd.block,hash:usd.blockHash,ts:stamp[1]};
const rpcFixture=strategyRpcFixture(null,{source:{book:proof,trade:{book:{wallets:ACTIVE_WALLETS}}},
 fromBlock:start+1,hashes,times});
const feedOptions={recent:true,readBatch:rpcFixture.readBatch,provePool:async()=>[],windowBlocks:5000};
await scanUniFlows(feed,chain,rpcFixture.rpc,tip,feedOptions);
assert.deepEqual(feed.flows,before);
assert.equal(feed.chains.base.recentCursor,usd.block);
assert.deepEqual(feed.chains.base.recentOpeningUni,{combined:'13614'});
assert(rpcFixture.calls.some(c=>c.method==='eth_getTransactionReceipt'&&c.params[0]===uni.hash));
assert(!rpcFixture.calls.some(c=>c.method==='eth_call'&&c.params[0].data.endsWith(FORMER_VAULT.slice(2))));
const checked=await sync();
assert(checked.complete,JSON.stringify(checked.errors));
const liveCheck=CHECKS.find(([path])=>path==='/api/uni?view=strategy')[1];
assert(liveCheck(checked));
assert(!liveCheck({complete:true,book:prefix}));
assert.equal(replayUniStrategy(checked.book).capitalUsd,result.capitalUsd);
for(const mode of [{missing:true},{badReceipt:true}]){
 const invalid=await sync(mode);assert(!invalid.complete);assert.equal(invalid.book.chains.base.cursor,start);
}
// A hypothetical new mint spends the returned USDC. It must consume existing
// reserves, never add $1,600 or borrow old LP fees for the new position.
const minted=structuredClone(proof),id='9990001',key='base:'+id,block=usd.block+1,
  p=minted.positions[key]={...minted.positions[last.key],owner:VAULT_WALLET,id};
minted.events.push({chain:'base',hash:H(51),id:'base:'+H(51),block,blockHash:H(52),index:0,ts:stamp[1]+2,
 moves:[{from:VAULT_WALLET,to:p.pool,token:usd.token,raw:'1600000000'}],
 lp:[{kind:'transfer',from:ZERO,to:VAULT_WALLET,id},{kind:'add',id,a0:'1600000000',a1:'0',liquidity:'100'}]});
Object.assign(minted.chains.base,{head:block,cursor:block,hash:H(52)});
minted.chains.base.balances[VAULT_WALLET][usd.token]='544894';
for(const x of Object.values(minted.owed))x.block=block;
const after=replayUniStrategy(minted);
assert.equal(after.capitalUsd,result.capitalUsd);assert.equal(after.realizedUsd,result.realizedUsd);
const trade={wallets:ACTIVE_WALLETS.map(owner=>({owner,chain:'base',uni:owner===VAULT_WALLET?Number(uni.raw)/1e18:0})),quotes:{base:{priceUsd:5}}};
const reading=valueUniStrategy(after,{trade,lpView:{uni:{schemaVersion:'uni-lp-accounting-v1',complete:true,positions:[{key,status:'open'}]},
  position_data:[{chain:'base',id,status:'observed',owner:VAULT_WALLET,principalUsd:1600,feesMine:true,
    raw:{liquidity:'100',token0:{address:usd.token},token1:{address:uni.token}}}],
  position_metrics:[{key,owner:VAULT_WALLET,complete:true,unclaimedUsd:2}]}});
assert.equal(reading.cashUsd,.544894);assert.equal(reading.lpValueUsd,1602);
assert.equal(reading.currentPositions.length,1);
console.log('Vault move verified from the closing receipt and two transfers. Capital, original cost, settled returns, fee history, missing proofs, lookalikes and reinvestment passed.');
