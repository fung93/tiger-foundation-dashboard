/* Read-only, keyless candidate checks from the normal GitHub runner. No balances,
   secrets or response bodies are logged. Worker-region verification still uses
   the actual deployed dashboard APIs in verify-cloudflare.mjs. */
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {BASE} from '../base-config.mjs';
import {CFG,pad} from '../api/_core.mjs';
import {UNI_CHAINS} from '../api/_uni-config.mjs';
import {TRANSFER} from '../uni-trade-core.mjs';
import {failureCategory} from './verify-cloudflare.mjs';
export const CANDIDATES=[
 ['base',8453,BASE.npm,[BASE.rpcs[0],'https://base.api.onfinality.io/public','https://public.1rpc.io/base','https://base.public.blockpi.network/v1/rpc/public','https://base.api.pocket.network','https://8453.rpc.thirdweb.com']],
 ['robinhood',4663,CFG.rhNpm,[...CFG.rhRpcs,'https://robinhood.api.pocket.network','https://robinhood.rpc.blxrbdn.com','https://rpc-robinhood.globalstake.io']],
 ['bnb',56,UNI_CHAINS.bnb.uni.address,[UNI_CHAINS.bnb.rpcs[0],'https://bnb.api.onfinality.io/public','https://public.1rpc.io/bnb','https://bsc.api.pocket.network','https://56.rpc.thirdweb.com']],
];
export async function checkRpc(chain,id,address,url,{fetcher=fetch}={}){
 const started=Date.now();let stage='identity';
 const call=async(method,params)=>{
  const r=await fetcher(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),redirect:'manual',signal:AbortSignal.timeout(5000)});
  if(!r.ok)throw Error('RPC HTTP '+r.status);const j=await r.json();
  if(j.error)throw Object.assign(Error(j.error.message||'RPC error'),{rpcCode:j.error.code});if(!Object.hasOwn(j,'result'))throw Error('Incomplete result');return j.result;
 };
 try{
  if(Number(BigInt(await call('eth_chainId',[])))!==id)throw Error('Wrong chain');
  stage='head';const n=await call('eth_blockNumber',[]);
  if(!/^0x[0-9a-f]+$/i.test(n)||!Number.isSafeInteger(Number(n))||Number(n)<1000)throw Error('Invalid head');
  const block=await call('eth_getBlockByNumber',[n,false]),age=Date.now()/1000-Number(block?.timestamp);
  if(Number(block?.number)!==Number(n)||!/^0x[0-9a-f]{64}$/i.test(block?.hash||'')||!Number.isFinite(age)||age>180||age < -30)throw Error('Invalid or stale head');
  stage='contract';const value=await call('eth_call',[{to:address,data:'0x70a08231'+pad(CFG.wallet)},n]);
  if(!/^0x[0-9a-f]{64}$/i.test(value||''))throw Error('Incomplete contract response');
  stage='filtered_logs';const logs=await call('eth_getLogs',[{address,topics:[TRANSFER,null,CFG.wallets.map(w=>'0x'+pad(w.address))],fromBlock:'0x'+(Number(n)-999).toString(16),toBlock:n}]);
  if(!Array.isArray(logs)||logs.length>=10000)throw Error('Incomplete logs');
  return {chain,source:url,ok:true,stage,elapsedMs:Date.now()-started};
 }catch(e){return {chain,source:url,ok:false,stage,reason:failureCategory(String(e)),...(Number.isInteger(e.rpcCode)?{rpcCode:e.rpcCode}:{}),elapsedMs:Date.now()-started};}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 const queue=CANDIDATES.flatMap(([chain,id,address,urls])=>[...new Set(urls)].map(url=>({chain,id,address,url}))),results=[];let next=0;
 await Promise.all(Array.from({length:3},async()=>{
  while(next<queue.length){const {chain,id,address,url}=queue[next++],result=await checkRpc(chain,id,address,url),text=JSON.stringify(result);
   console.log(text);results.push(result);
  }
 }));
 // GitHub drops notices after the per-step annotation limit. One bounded batch
 // keeps every network's sanitized result accessible without log downloads.
 if(process.env.GITHUB_ACTIONS==='true')console.log('::notice title=Public RPC check::'+JSON.stringify({checks:results}).replace(/%/g,'%25'));
}

// Isolated, read-only test branch only. Use the existing verification job.
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 const {checkPendingSwap}=await import('./verify-uni-receipt.mjs');
 console.log(JSON.stringify({uniReceiptCheck:await checkPendingSwap()}));
}
