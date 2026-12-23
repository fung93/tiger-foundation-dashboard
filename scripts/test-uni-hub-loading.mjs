/* Exercise the real Hub callbacks. Legacy browser rows must never decide
   whether the separate, receipt-backed strategy can be valued. */
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import {uniStrategyReview} from './fixtures/uni-strategy-review.mjs';

const fixture=uniStrategyReview('open'),nodes=new Map(),intervals=new Map(),requests=new Map();
class Element {
 textContent='';
 classList={toggle(){}};
 addEventListener(){}
}
function element(id){
 if(!nodes.has(id))nodes.set(id,new Element());
 return nodes.get(id);
}
globalThis.document={hidden:false,getElementById:element,addEventListener(){}};
globalThis.window={addEventListener(){}};
globalThis.LPCards={esc:String,list:()=>'',readingState:()=>({fresh:true}),align(){}};
globalThis.requestAnimationFrame=()=>{};
globalThis.setInterval=fn=>intervals.set(fn.name,fn);
const prior=structuredClone(fixture.history);
prior.trades.push({...prior.trades[0],id:'base:0x'+'9'.repeat(64),usd:null,price:null,verified:false});
prior.complete=false;
let storageReads=0;
globalThis.localStorage={getItem(){storageReads++;return JSON.stringify(prior);}};
globalThis.fetch=url=>new Promise(resolve=>requests.set(url,resolve));
async function respond(path,data,status=200){
 assert.ok(requests.has(path),'Expected request for '+path);
 requests.get(path)(Response.json(data,{status}));
 requests.delete(path);
 await tick();
}
const market='/api/uni?view=market',strategy='/api/uni?view=strategy',lp='/api/lpbook?scope=uni';
const refresh=async(name,path,next,status)=>{
 const request=intervals.get(name)();
 await respond(path,next,status);
 await request;
};
const text=id=>element(id).textContent;
const live=()=>assert.match(element('stamp').innerHTML,/LIVE/);
const partial=()=>assert.match(element('stamp').innerHTML,/PARTIAL/);
const totals=()=>['uniCapital','uniWorth','uniPnl'].map(text);
await import('../uni-trade.js');
assert.equal(storageReads,0);
assert.equal(text('strategyHealth'),'','A normal initial load must not flash a warning');
assert.deepEqual(new Set(requests.keys()),new Set([market,strategy,lp,'/uni-pools.json','/uni-strategy.json']));
assert.ok(!intervals.has('loadTrades'));
await respond('/uni-strategy.json',{...fixture.strategy.book,complete:false,errors:{base:'partial'}});
const at=fixture.history.at-86400;
await respond('/uni-pools.json',{chains:[{key:'base',quoteComplete:true,at,block:1}],
 pools:[{chain:'base',price:8,at,block:1,tvlUsd:20},{chain:'base',price:11,at,block:1,tvlUsd:10}]});
assert.equal(text('uniCurrentPrice'),'$8.00');
assert.match(element('stamp').innerHTML,/STALE/,'Saved quotes keep their original age');
await respond(market,fixture.market);
await respond(lp,fixture.lp);
assert.equal(text('uniCurrentPrice'),'$10.00');
const pending={...fixture.strategy,complete:false,errors:{base:'A UNI strategy trade cost is not verified yet.'}};
const gap=structuredClone(fixture.strategy);
gap.complete=false;
gap.book.chains.base.head+=5000;
const timeout=globalThis.setTimeout;
let resume;
globalThis.setTimeout=(fn,ms,...rest)=>ms===4000?(resume=fn):timeout(fn,ms,...rest);
await respond(strategy,gap);
globalThis.setTimeout=timeout;
assert.match(text('strategyHealth'),/syncing/);
assert.equal(typeof resume,'function');
const retry=resume();
await respond(strategy,pending);
await retry;
partial();
assert.deepEqual(totals(),['—','—','—'],'A genuinely pending strategy never invents costs');
assert.equal(text('uniPrice'),'—');
assert.match(text('strategyHealth'),/Retrying/);
await refresh('loadStrategy',strategy,fixture.strategy);
live();
assert.equal(text('strategyHealth'),'');
assert.deepEqual(totals(),['$250.00','$240.00','-$10.00']);
assert.equal(text('uniPrice'),'$10.00','The average comes from verified purchase amounts');
assert.equal(text('uniHeld'),'0.00');
assert(![...nodes.keys()].some(id=>/tradeHistory|tradeCount|tradeHealth|tradeNetwork|historyCoverage/.test(id)));

const invalid=structuredClone(fixture.strategy);
invalid.book.events[0].trade.verified=false;
const unbalanced=structuredClone(fixture.strategy);
unbalanced.book.events[0].trade.usd=251;
const expired=structuredClone(fixture.strategy);
expired.book.chains.base.ts-=600;
for(const bad of [pending,invalid,unbalanced,expired,{...pending,complete:true}]){
 await refresh('loadStrategy',strategy,bad);
 partial();
 assert.match(text('strategyHealth'),/Last verified reading/);
 assert.deepEqual(totals(),['$250.00','$240.00','-$10.00']);
 await refresh('loadStrategy',strategy,fixture.strategy);
 live();
 assert.equal(text('strategyHealth'),'');
}
const unmatched=structuredClone(fixture.market);
Object.assign(unmatched.wallets.find(w=>w.chain==='bnb'),{raw:'1000000000000000000',uni:1,valueUsd:10});
await refresh('loadMarket',market,unmatched);
partial();
assert.match(text('strategyHealth'),/Last verified reading/);
await refresh('loadMarket',market,fixture.market);
live();
await refresh('loadMarket',market,{},502);
assert.match(element('stamp').innerHTML,/STALE/);
await refresh('loadMarket',market,fixture.market);
live();
assert.deepEqual(totals(),['$250.00','$240.00','-$10.00']);
assert.equal(requests.size,0);
// Reopen with no successful live response in this tab. Only a dated,
// replayable book matching today's holdings can supply the three totals.
for(const variant of ['prior','saved','changed','changedLP','missing','badCost','future','outage','late']){
 requests.clear();nodes.clear();
 const previous={...structuredClone(fixture.strategy.book),complete:true,errors:{}};
 previous.chains.base.ts-=4*3600;
 if(variant==='badCost')previous.events.find(e=>e.trade).trade.usd++;
 if(variant==='future')previous.chains.base.ts+=86400;
 const saved=variant==='prior'?{...previous,complete:false,errors:{base:'timeout'},lastVerified:previous}:previous;
 const current=structuredClone(fixture.market),positions=structuredClone(fixture.lp);
 if(variant==='changedLP')positions.position_data[0].raw.liquidity='101';
 if(variant==='changed')current.wallets.find(w=>w.chain==='base').raw='1';
 const denied={...gap,errors:{base:'UNI transfer source HTTP 403'}};
 const timers=[];
 globalThis.setTimeout=(fn,ms,...rest)=>ms===4000?timers.push(fn):timeout(fn,ms,...rest);
 await import('../uni-trade.js?case='+variant);
 await respond('/uni-pools.json',{},502);
 await respond(market,current);
 await respond(lp,positions);
 if(variant!=='late')await respond('/uni-strategy.json',saved,variant==='missing'?502:200);
 await respond(strategy,variant==='late'?fixture.strategy:denied,variant==='outage'?502:200);
 globalThis.setTimeout=timeout;
 if(variant==='late'){
  await respond('/uni-strategy.json',saved);
  live();assert.equal(text('strategyHealth'),'');
  continue;
 }
 partial();
 if(['prior','saved','outage'].includes(variant)){
  assert.deepEqual(totals(),['$250.00','$240.00','-$10.00']);
  assert.equal(text('uniPrice'),'$10.00');
  assert.match(text('strategyHealth'),/Last verified reading.*MYT/);
 }else assert.deepEqual(totals(),['—','—','—'],variant+' cannot produce current values');
 assert.equal(timers.length,1);
 const again=timers[0]();
 await respond(strategy,fixture.strategy);await again;
 if(variant==='changed')await refresh('loadMarket',market,fixture.market);
 if(variant==='changedLP')await refresh('loadLP',lp,fixture.lp);
 live();assert.equal(text('strategyHealth'),'');
 assert.deepEqual(totals(),['$250.00','$240.00','-$10.00']);
 assert.equal(requests.size,0);
}
assert.equal(storageReads,0);
console.log('UNI Hub ignores legacy pending rows, verifies receipts, preserves last good values and recovers.');
