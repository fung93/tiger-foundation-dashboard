/* Refresh the public vault snapshot independently of personal holdings. */
import {readFile,writeFile,rename} from 'node:fs/promises';
import {unpackCompounds,packCompounds,refreshCompounds} from '../api/_avkat-history.mjs';

const file=new URL('../avkat-events.json',import.meta.url),tmp=new URL('../avkat-events.json.tmp',import.meta.url);
const now=Math.floor(Date.now()/1000);
let prior;
try{prior=unpackCompounds(JSON.parse(await readFile(file,'utf8')),now);}catch{}
const state=await refreshCompounds(prior,{now});
if(state.saved||state.partial||(prior&&state.block<=prior.block)||!state.rates?.every(Boolean)||state.prices.some(p=>p===null))throw Error('Keep the preceding verified avKAT snapshot');
const packed=packCompounds(state);
unpackCompounds(packed,now);
await writeFile(tmp,JSON.stringify(packed)+'\n');
await rename(tmp,file);
console.log('avKAT vault snapshot verified',new Date(state.head*1000).toISOString(),state.rows.length,'events');
