/* Small live scans preserve exactly the same inclusive event history and rollback. */
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {advanceBook} from '../api/_core.mjs';
let n=0;const eq=(a,b,note)=>{assert.deepEqual(JSON.parse(JSON.stringify(a)),b,note);n++;};
const chain={key:'base',logSpan:50000},windows=[];let failed=false;
const run=vm.runInNewContext('('+advanceBook.toString()+')',{
 JSON,Object,Math,Number,Error,Set,CFG:{wallets:[]},V3:[chain],chainOf:key=>key==='base'?chain:null,
 anchorRewardRollovers:()=>{},rpc:async()=> '0x9c4',toBig:word=>BigInt('0x'+word),
 applyWindow:async(book,_chain,from,to)=>{windows.push([from,to]);if(failed&&from>1000)throw Error('Incomplete fixture range');book.events.push([from,to]);},
});
const original={wallets:[],positions:{},tokens:{},last_block:{base:0},events:[]};
const first=await run(original,{maxWindows:2,windowBlocks:{base:1000}});
eq(windows,[[1,1000],[1001,2000]],'Live requests use bounded non-overlapping ranges');
eq(first.book.last_block.base,2000,'Only complete intervals advance the cursor');eq(first.behind.base,500,'The unread tail remains explicit');
eq(original.events,[],'Live catch-up never writes the committed source');
windows.length=0;const second=await run(first.book,{maxWindows:2,windowBlocks:{base:1000}});
eq(windows,[[2001,2500]],'The next poll resumes exactly after the verified prefix');eq(second.behind.base,0,'Full coverage is reported only at the actual head');
windows.length=0;await run(original);eq(windows,[[1,2500]],'Archive/job callers retain the original broad window');
failed=true;const bad=await run(original,{maxWindows:2,windowBlocks:{base:1000}});
eq(bad.book,original,'A failed subrange retains the existing whole-chain rollback rule');eq(!!bad.errors.base,true,'A failed range cannot be marked as current');
for(const windowBlocks of [null,1,[],{base:0},{base:50001},{base:1.5},{unknown:1}]){await assert.rejects(()=>run(original,{windowBlocks}),/bounded/);n++;}
console.log('Bounded live LP ledger windows, complete prefixes and rollback: '+n+' assertions passed.');
