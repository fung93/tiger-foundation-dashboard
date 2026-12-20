/* Run the real handler and ledger loop with expensive read-only chain fixtures.
   The combined allowance must not starve the same later chain on every poll. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {advanceBook,V3,BOOK_VERSION,FABLES} from '../api/_core.mjs';
import {createLiveCache,requestOrigin,lpViewComplete,responseHeaders,savedBookValid} from '../api/_live-cache.mjs';
import {withPublicReadContext,withReadAllowance,publicReadFetch,publicReadStats} from '../api/_read-context.mjs';
let checks=0;const clone=v=>v===undefined?undefined:JSON.parse(JSON.stringify(v)),eq=(a,b,note)=>{assert.deepEqual(clone(a),b,note);checks++;};
const source=readFileSync(new URL('../api/lpbook.mjs',import.meta.url),'utf8').replace(/^import[^\n]*\n/gm,'').replace('export default async function handler','async function handler');
const seed={version:BOOK_VERSION,wallets:[],positions:{},tokens:{},events:[],last_block:{katana:0,robinhood:0,base:0}};
const original=JSON.stringify(seed),oldFetch=globalThis.fetch,inputs=[];
const spend=async n=>{for(let i=0;i<n;i++)await publicReadFetch('https://read.fixture.test');};
const heads={katana:250000,robinhood:125000,base:60000};
let clock=0;
class Clock extends Date{constructor(...args){super(...(args.length?args:[clock]));}static now(){return clock;}}
const ledger=vm.runInNewContext('('+advanceBook.toString()+')',{
 JSON,Object,Math,Number,Error,Set,CFG:{wallets:[]},V3,chainOf:key=>V3.find(ch=>ch.key===key),
 anchorRewardRollovers:()=>{},repairKatanaOpenPositions:async()=>{},toBig:word=>BigInt('0x'+word),
 rpc:async url=>{await spend(1);return '0x'+heads[V3.find(ch=>ch.rpc===url).key].toString(16);},
 applyWindow:async(book,ch,from,to)=>{book.events.push({chain:ch.key,from,to});await spend(ch.key==='katana'?14:ch.key==='robinhood'?5:3);},
});
function harness(advance){return vm.runInNewContext(source+'\nhandler',{
 Date:Clock,URL,Map,Promise,Object,CFG:{wallets:[]},V3,FABLES,BOOK_VERSION,createLiveCache,requestOrigin,lpViewComplete,responseHeaders,savedBookValid,withReadAllowance,
 fetchJSON:async()=>clone(seed),merklLp:async()=>undefined,
 advanceBook:async(book,options)=>{inputs.push(clone(options));return advance(book,options);},
 bookLiveRows:async()=>{await spend(5);return {rows:{},errors:{}};},livePrices:async()=>({}),
 bookView:(book,data)=>({live:[],position_metrics:[],cursors:book.last_block,events:book.events,health:{errors:data.errors,behind:data.behind,unread:[],unpriced:[]}}),
 compactLPPositions:()=>[],buildUniLPAccounting:()=>({complete:false,positions:[]}),
});}
async function call(run,host,{cloud=true}={}){
 const res={setHeader(){},status(code){this.code=code;return this;},end(body){this.body=JSON.parse(body);}};
 const request={headers:{host},query:{},...(cloud?{snapshotFetch:()=>{}}:{})};
 await withPublicReadContext({},async()=>{await run(request,res);res.requests=publicReadStats().used;});
 eq(res.code,200,'A partial history remains a usable explicit response');return res;
}
try{
 globalThis.fetch=async()=>Response.json({result:'fixture'});
 const fast=await withPublicReadContext({},()=>withReadAllowance(22,()=>ledger(seed,
   {onlyChains:['base','robinhood'],maxWindows:1,catchupRounds:3,windowBlocks:{base:50000,robinhood:100000}})));
 eq(fast.book.last_block,{katana:0,robinhood:125000,base:60000},'Spare budget catches both chains up in one request');
 eq(fast.book.events.map(e=>e.from),[1,1,100001,50001],'Second windows wait for both first passes and start exactly after their prefixes');
 const stopped=await withPublicReadContext({},()=>withReadAllowance(5,()=>ledger(seed,
   {onlyChains:['base'],maxWindows:1,catchupRounds:3,windowBlocks:{base:50000}})));
 eq(stopped.book.last_block.base,50000,'An interrupted later pass preserves the verified prefix');
 eq(stopped.book.events,[{chain:'base',from:1,to:50000}],'No provisional second-window events leak into the verified prefix');
 eq(stopped.behind.base,10000,'The remainder stays explicit');
 const run=harness(ledger),observed=[];
 for(let i=0;i<3;i++)observed.push(await call(run,'fairness.fixture.test'));
 eq(inputs.slice(0,3).map(x=>x.chainOrder[0]),['katana','robinhood','base'],'Every chain receives first priority over three consecutive history passes');
 eq(observed[0].body.health.syncing_history,['base'],'The initial budget shortage leaves Base explicitly incomplete');
 eq(observed[1].body.cursors.base,50000,'Base progresses on the next poll rather than losing every allowance');
 eq(observed[2].body.cursors,heads,'All chains catch up after bounded fair passes');
 eq(observed[2].body.health.errors,{},'Budget warnings disappear only once every chain is verified');
 eq(observed.every(v=>v.requests<=27),true,'History uses at most 22 calls and leaves room for five current valuation calls');
 const archive=await ledger(seed,{maxWindows:60});
 const ranges=events=>events.reduce((acc,e)=>{(acc[e.chain]??=[]).push([e.from,e.to]);return acc;},{});
 eq(ranges(observed[2].body.events),clone(ranges(archive.book.events)),'Resumed fair history covers exactly the archive intervals without gaps or duplicates');
 eq(JSON.stringify(seed),original,'No live pass changes the committed ledger');

 inputs.length=0;
 for(let i=0;i<3;i++){clock=i*15000;await call(harness(ledger),'cold-'+i+'.fixture.test');}
 eq(inputs.map(v=>v.chainOrder[0]),['katana','robinhood','base'],'Cold isolates also rotate priority instead of always restarting with Katana');

 inputs.length=0;let mode='range';
 const adaptive=harness(async(book,options)=>{
  const next=clone(book),errors=mode==='range'?{base:'RPC log read exceeded its query limit'}:mode==='budget'?{base:'Live reading budget reached; verified history retained'}:{};
  if(!errors.base)next.last_block.base+=(options.windowBlocks?.base||50000);
  return {book:next,errors,behind:{base:100000},syncingHistory:mode==='budget'?['base']:[]};
 });
 await call(adaptive,'adaptive.fixture.test');mode='budget';await call(adaptive,'adaptive.fixture.test');
 mode='success';await call(adaptive,'adaptive.fixture.test');await call(adaptive,'adaptive.fixture.test');await call(adaptive,'adaptive.fixture.test');
 eq(inputs.map(v=>v.windowBlocks.base),[50000,12500,12500,25000,50000],'Only genuine log-range limits shrink windows; verified prefixes restore their scan capacity');
 inputs.length=0;await call(adaptive,'node.fixture.test',{cloud:false});
 eq(inputs[0].chainOrder,undefined,'Node readers retain their original ordering');
 eq(inputs[0].windowBlocks,undefined,'Node/archive readers retain their original window limits');

 let release,entered,passes=0;
 const gate=new Promise(resolve=>{release=resolve;}),started=new Promise(resolve=>{entered=resolve;});
 const concurrent=harness(async(book)=>{
  const pass=++passes;if(pass===1){entered();await gate;}
  const next=clone(book);for(const ch of V3)next.last_block[ch.key]+=pass===1?10:20;
  return {book:next,errors:{},behind:{base:1000}};
 });
 const slow=call(concurrent,'concurrent.fixture.test');await started;
 await call(concurrent,'concurrent.fixture.test');release();await slow;
 inputs.length=0;await call(concurrent,'concurrent.fixture.test');
 eq(inputs[0]!==undefined,true,'An incomplete view is checked again instead of cached as complete');
 // Inspect the source supplied to a fourth pass through a separate captured input.
 // The third response advances from 20 to 40; a late first pass must not reset it to 10.
 const final=await call(concurrent,'concurrent.fixture.test');
 eq(final.body.cursors,{katana:60,robinhood:60,base:60},'Out-of-order invocations cannot roll the shared verified checkpoint backwards');
}finally{globalThis.fetch=oldFetch;}
console.log('LP history fairness, bounded catch-up, adaptive recovery and archive parity: '+checks+' assertions passed.');
