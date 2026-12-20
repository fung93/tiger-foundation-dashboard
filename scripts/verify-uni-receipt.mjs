/* Read-only test branch. Classify evidence for the pending Base transaction.
   Never write a ledger or print wallet identifiers, calldata or amounts. */
import {readFile} from 'node:fs/promises';
import {CFG,keccakHex} from '../api/_core.mjs';
import {UNI_CHAINS} from '../api/_uni-config.mjs';
import {createUniRpc} from '../api/_uni-reader.mjs';
import {poolProof,confirmUniTrade} from '../api/_uni-trades.mjs';
import {ONEINCH_PROTOCOL,SWAPS,uniTransfers} from '../uni-trade-core.mjs';
const base=UNI_CHAINS.base,manager='0x498581ff718922c3f8e6a244956af099b2652b2b',positions='0x7c5f5a4bbd8fd63184577525326123b519429bdc';
const wallets=CFG.wallets.map(w=>w.address.toLowerCase());
const swap=[...SWAPS][2],isSwap=l=>l.address.toLowerCase()===manager&&l.topics?.[0]===swap;
const sign=n=>n<0n?'-':n>0n?'+':'0',word=(data,i)=>BigInt('0x'+data.slice(2+64*i,66+64*i));
const cmp=(a,b)=>a===b?'equal':a-b===1n?'one_more':b-a===1n?'one_less':a>b?'greater':'less';
export async function classifySwap(receipt,tx,rpc){
 const transfers=uniTransfers(receipt),moves=transfers.filter(t=>t.token===base.uni.address),pools=receipt.logs.filter(isSwap);
 const total=predicate=>moves.reduce((sum,m)=>sum+(predicate(m.to)?m.raw:0n)-(predicate(m.from)?m.raw:0n),0n);
 const wallet=total(a=>wallets.includes(a)),delta=-total(a=>a===manager);
 const labels=new Map([[manager,'manager'],[ONEINCH_PROTOCOL,'1inch'],...wallets.map(a=>[a,'wallet'])]);
 const role=a=>{if(!labels.has(a))labels.set(a,'hop'+labels.size);return labels.get(a);};
 const caller=tx.to?.toLowerCase();
 const report={method:/^0x[0-9a-f]{8}$/i.test(tx.input?.slice(0,10))?tx.input.slice(0,10):'unknown',
  router:caller===ONEINCH_PROTOCOL?'1inch':caller===manager?'manager':'other',sameCaller:receipt.to?.toLowerCase()===caller,
  sameOwner:receipt.from?.toLowerCase()===tx.from?.toLowerCase(),noNativeFee:/^0x0+$/i.test(tx.value),
  managerNet:sign(delta),walletNet:sign(wallet),managerVsWallet:cmp(delta,wallet),
  swaps:pools.length,distinctIndex:new Set(pools.map(l=>Number(l.logIndex))).size===pools.length,
  validIndices:pools.every(l=>/^0x[0-9a-f]+$/i.test(l.logIndex)&&Number.isSafeInteger(Number(l.logIndex))),
  swapTypes:receipt.logs.filter(l=>l.address.toLowerCase()===manager&&SWAPS.has(l.topics?.[0])).slice(0,32).map(l=>[...SWAPS].indexOf(l.topics[0]))};
 role(caller);
 report.paths=transfers.filter(t=>[base.uni.address,...base.stables.map(s=>s.address)].includes(t.token)).slice(0,32).map(m=>[
  m.token===base.uni.address?'UNI':'cash',role(m.from),role(m.to),m.raw===0n?'zero':m.raw===1n?'unit':'nonzero']);
 if(caller===ONEINCH_PROTOCOL&&tx.input?.length>=650){
  const input='0x'+tx.input.slice(10),field=i=>'0x'+word(input,i).toString(16).padStart(40,'0');
  const owned=transfers.filter(t=>t.raw&&(wallets.includes(t.from)||wallets.includes(t.to)));
  report.routerChecks={pair:field(1)===base.stables[0].address&&field(2)===base.uni.address,receiver:field(4)===tx.from||!word(input,4),
   source:field(3)===owned[0]?.to,payment:word(input,5)===owned[0]?.raw,minimum:word(input,6)>0n&&word(input,6)<=wallet,
   offset:word(input,8)===288n,length:word(input,9)>0n&&word(input,9)<=BigInt(Math.floor((tx.input.length-650)/2)),
   movements:owned.length,routerPaid:owned.at(-1)?.from===ONEINCH_PROTOCOL};
 }
 const keys=new Map(),shape=[];
 let sum=0n,known=true;
 for(const l of pools.slice(0,32)){
  const id=l.topics?.[1];
  const info={topics:l.topics.length,words:(l.data.length-2)/64,id:/^0x[0-9a-f]{64}$/i.test(id)};
  shape.push(info);
  if(!info.id||info.words<2)continue;
  const pair=[0,1].map(i=>BigInt.asIntN(256,word(l.data,i)));
  info.direction=pair.map(sign).join('');info.inRange=pair.every(x=>BigInt.asIntN(128,x)===x);
  info.matchesNet=pair.includes(delta);info.matchesWallet=pair.includes(wallet);
  if(!keys.has(id)&&keys.size<12)try{
   const key=await rpc('eth_call',[{to:positions,data:'0x86b6be7d'+id.slice(2,52).padEnd(64,'0')},receipt.blockNumber]);
   if(key.length===322&&'0x'+keccakHex(key)===id.toLowerCase())keys.set(id,[word(key,0),word(key,1)].indexOf(BigInt(base.uni.address)));
   else keys.set(id,null);
  }catch{keys.set(id,null);}
  const slot=keys.get(id);
  info.currency=slot==null?'unknown':slot<0?'other':'UNI'+slot;
  if(slot==null)known=false;
  if(slot===0||slot===1)sum+=pair[slot];
 }
 report.events=shape;
 report.signedVsManager=known?cmp(sum,delta):'unknown';
 report.signedVsWallet=known?cmp(sum,wallet):'unknown';
 // Isolate no-op pools in memory for diagnosis. This result can never be
 // consumed as a financial reading or change stored verification.
 const productive=l=>!isSwap(l)||l.data.length!==386||word(l.data,0)&&word(l.data,1);
 const checks=[];
 try{await poolProof(base,rpc,{...receipt,logs:receipt.logs.filter(productive)},checks,tx);
  report.productiveSwaps=checks.map(c=>c.reason);
 }catch{report.productiveSwaps=['missing_metadata'];}
 return report;
}
export async function checkPendingSwap(){
 try{
  const book=JSON.parse(await readFile(new URL('../uni-trades.json',import.meta.url)));
  const t=book.trades.find(row=>row.chain==='base'&&row.block===72919921);
  if(!t||t.verified)return {pending:false};
  const rpc=createUniRpc(base,{timeoutMs:45000,minIntervalMs:90,maxRequests:120,rateRetries:1});
  const receipt=await rpc('eth_getTransactionReceipt',[t.hash]),tx=await rpc('eth_getTransactionByHash',[t.hash]);
  const block=await rpc('eth_getBlockByNumber',[receipt.blockNumber,false]);
  if(receipt.status!=='0x1'||receipt.blockHash!==block.hash||tx.blockHash!==block.hash||block.hash!==t.blockHash
   ||Number(block.timestamp)!==t.ts||tx.hash!==t.hash||receipt.transactionHash!==t.hash)return {canonical:false};
  const result=await classifySwap(receipt,tx,rpc);
  try{const diagnostic={pools:[]},confirmed=await confirmUniTrade(base,rpc,t,{receipt,tx,ts:t.ts},diagnostic);
   result.verified=confirmed.verified;result.reasons=diagnostic.pools.map(c=>c.reason);
  }catch{result.confirmation='unavailable';}
  return {canonical:true,...result};
 }catch{return {read:'unavailable'};}
}
