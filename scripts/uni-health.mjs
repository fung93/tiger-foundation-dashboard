/* Post-save checks. Log coverage only. The older transfer archive is a separate
   backfill and does not block verification of a complete recent interval. */
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {failureCategory} from './verify-cloudflare.mjs';

export function uniHealth(kind,book){
 const failures=Object.fromEntries(Object.entries(book?.errors||{}).map(([key,value])=>[
   /^(base|bnb)(?:_cost|_quote)?$|^accounting$/.test(key)?key:'other',failureCategory(String(value))]));
 const result={ok:false,kind,failures};
 const required=['base','bnb'];
 if(kind==='pools'){
  result.incomplete=required.filter(key=>{
   const chain=book?.chains?.find(c=>c.key===key),pools=book?.pools?.filter(p=>p.chain===key);
   return chain?.status!=='fresh'||!chain.quoteComplete||!pools?.length||pools.some(p=>
    p.status!=='fresh'||p.feeHistoryRetained||p.tradingRetained||!p.feeWindow?.verified
    ||![p.apr,p.volume24hUsd,p.fees24hUsd].every(Number.isFinite));
  });
  result.ok=!result.incomplete.length;
 }else if(kind==='trades'||kind==='strategy'){
  const trades=kind==='trades';
  result.remainingBlocks={};
  for(const key of (trades?required:Object.keys(book?.chains||{}))){
   const s=book?.chains?.[key];
   const cursor=trades?s?.recentCursor:s?.cursor;
   result.remainingBlocks[key]=Number.isSafeInteger(s?.head)&&Number.isSafeInteger(cursor)&&s.head>=cursor?s.head-cursor:null;
  }
  if(trades){
   result.pendingCosts=book.trades.filter(t=>!t.verified||!Number.isFinite(t.usd)||!Number.isFinite(t.price)).length;
   result.archiveComplete=book.historyComplete===true;
  }
  result.ok=!Object.keys(failures).length&&Object.keys(result.remainingBlocks).length>0
    &&Object.values(result.remainingBlocks).every(n=>n===0)
    &&(trades?book.runs?.at(-1)?.complete===true&&!result.pendingCosts:book.complete===true);
 }else throw Error('Choose trades, strategy or pools');
 return result;
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 const kind=process.argv[2];
 if(!['trades','strategy','pools'].includes(kind))throw Error('Unknown UNI collector');
 const book=JSON.parse(await readFile(new URL('../uni-'+kind+'.json',import.meta.url),'utf8'));
 const result=uniHealth(kind,book);
 console.log(JSON.stringify(result));
 if(!result.ok)process.exitCode=1;
}
