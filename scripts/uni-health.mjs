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

// Use the verified source times, not the workflow start or last attempt.
// Recheck after the queue has checked out the latest main branch.
export function uniRefreshDue(kind,book,now=Date.now()){
 if(!['pools','trades'].includes(kind))throw Error('Choose pools or trades');
 if(!uniHealth(kind,book).ok)return true;
 const stale=ts=>!Number.isSafeInteger(ts)||ts*1000>now||now-ts*1000>=45*60000;
 if(kind==='trades')return ['base','bnb'].some(key=>stale(book.chains[key].ts));
 return book.chains.some(c=>c.remainingPoolBlocks>0)||book.pools.some(p=>
   p.retained||stale(p.at)||p.tradingWindow?.toTs!==p.at||p.feeWindow?.toTs!==p.at||
   p.feeWindow.toBlock!==p.block||p.tradingWindow.fromTs!==p.feeWindow.fromTs||
   !book.chains.some(c=>c.key===p.chain&&c.block===p.block&&c.at===p.at));
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 const kind=process.argv[2];
 const saved=async name=>JSON.parse(await readFile(new URL('../uni-'+name+'.json',import.meta.url),'utf8'));
 if(kind==='due'){
  for(const name of ['pools','trades']){
   let due=true;
   try{due=uniRefreshDue(name,await saved(name));}
   catch{/* Let the independent writer validate the file and report the error. */}
   console.log(name+'='+due);
  }
 }else{
  if(!['trades','strategy','pools'].includes(kind))throw Error('Unknown UNI collector');
  const result=uniHealth(kind,await saved(kind));
  console.log(JSON.stringify(result));
  if(!result.ok)process.exitCode=1;
 }
}
