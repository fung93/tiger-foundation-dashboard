/* Read-only collector health gate. Logs timestamps/coverage, never balances. */
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {failureCategory} from './verify-cloudflare.mjs';

export function lpBookHealth(book,{now=Date.now(),maxAgeMs=90*60000}={}){
 const run=book?.runs?.at(-1),at=run?.ts*1000;
 if(!Number.isSafeInteger(run?.ts)||!Number.isFinite(now)||at>now+60000||now-at>maxAgeMs)
  return {ok:false,reason:'lp_checkpoint_unavailable_or_old'};
 const chains=['katana','robinhood','base'];
 if(chains.some(chain=>!Number.isSafeInteger(run.behind?.[chain])||run.behind[chain]<0)
   ||run.errors!=null&&(typeof run.errors!=='object'||Array.isArray(run.errors)))
  return {ok:false,reason:'lp_coverage_unverified'};
 const remainingBlocks=Object.fromEntries(chains.filter(chain=>run.behind[chain]>0).map(chain=>[chain,run.behind[chain]]));
 const errors=Object.entries(run.errors||{}),sourceFailures=Object.fromEntries(errors.map(([key,message])=>[
  /^[a-z0-9 ():_-]{1,60}$/i.test(key)?key:'unknown_source',failureCategory(String(message))]));
 return {ok:!errors.length&&!Object.keys(remainingBlocks).length,sourceAt:new Date(at).toISOString(),remainingBlocks,sourceFailures};
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 let result;try{result=lpBookHealth(JSON.parse(await readFile(new URL('../lpbook.json',import.meta.url),'utf8')));}
 catch{result={ok:false,reason:'lp_checkpoint_unavailable_or_old'};}
 const text=JSON.stringify(result);console.log(text);
 if(process.env.GITHUB_ACTIONS==='true')console.log('::'+(result.ok?'notice':'error')+' title=LP history::'+text.replace(/%/g,'%25').replace(/\r/g,'%0D').replace(/\n/g,'%0A'));
 if(!result.ok)process.exitCode=1;
}
