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
for(const chainOrder of [[],['unknown'],['base','base'],'base']){await assert.rejects(()=>run(original,{chainOrder}),/complete LP Book chain order/);n++;}
failed=false;await run(original,{chainOrder:['base']});
const chains=['katana','robinhood','base'].map(key=>({key,rpc:key,logSpan:50000})),order=[];
let exhaust;
const ordered=vm.runInNewContext('('+advanceBook.toString()+')',{
 JSON,Object,Math,Number,Error,Set,CFG:{wallets:[]},V3:chains,chainOf:key=>chains.find(ch=>ch.key===key),
 anchorRewardRollovers:()=>{},repairKatanaOpenPositions:async()=>{},rpc:async(key)=>{order.push(key);return '0xa';},toBig:word=>BigInt('0x'+word),
 applyWindow:async(book,ch)=>{book.events.push(ch.key);if(ch.key===exhaust)throw Object.assign(Error('Fixture budget'),{budgetExhausted:true});},
});
const empty={wallets:[],positions:{},tokens:{},last_block:{katana:0,robinhood:0,base:0},events:[]};
await ordered(empty);eq(order,['katana','robinhood','base'],'Ordinary archive readers retain their original chain order');
order.length=0;exhaust='robinhood';const partial=await ordered(empty,{chainOrder:['base','robinhood','katana']});
eq(order,['base','robinhood','katana'],'A later chain can receive the first live-read priority');
eq(partial.syncingHistory,['robinhood'],'Budget exhaustion is distinct from an upstream error');
eq(partial.book.events,['base','katana'],'The exhausted chain rolls back all provisional events while other chains advance');
eq(partial.book.last_block,{katana:10,robinhood:0,base:10},'Only verified chain histories advance');
console.log('Bounded live LP ledger windows, complete prefixes and rollback: '+n+' assertions passed.');
