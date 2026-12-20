/* Exercise the Hub's real startup and retry callbacks with independent API reads. */
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import {uniStrategyReview} from './fixtures/uni-strategy-review.mjs';

const fixture=uniStrategyReview('open'),nodes=new Map(),intervals=new Map(),requests=new Map();
class Element {
  value='all';
  textContent='';
  classList={toggle(){}};
  addEventListener(){}
  replaceChildren(){this.textContent='';}
  append(node){this.textContent+=typeof node==='string'?node:node.textContent;}
}
function element(id){
  if(!nodes.has(id))nodes.set(id,new Element());
  return nodes.get(id);
}
globalThis.document={hidden:false,getElementById:element,createElement:()=>new Element(),addEventListener(){}};
globalThis.window={addEventListener(){}};
globalThis.LPCards={esc:String,list:()=>'',readingState:()=>({fresh:true}),align(){}};
globalThis.requestAnimationFrame=()=>{};
globalThis.setInterval=fn=>intervals.set(fn.name,fn);
const prior=structuredClone(fixture.history);
prior.coverage.bnb.current=false;
prior.errors.bnb='Prior visit failed';
prior.complete=false;
globalThis.localStorage={getItem:()=>JSON.stringify(prior),setItem(){}};
globalThis.fetch=url=>new Promise(resolve=>requests.set(url,resolve));
async function respond(path,data,status=200){
  assert.ok(requests.has(path),'Expected request for '+path);
  requests.get(path)(Response.json(data,{status}));
  requests.delete(path);
  await tick();
}
const history='/api/uni?view=history&chain=base',bnbHistory='/api/uni?view=history&chain=bnb';
const scoped=(value,chain)=>({...structuredClone(value),scope:[chain],complete:false});
await import('../uni-trade.js');
assert.doesNotMatch(element('tradeHealth').textContent,/Could not check|unavailable/i);
assert.match(element('tradeHistory').innerHTML,/<tbody>/,'Confirmed rows render before a request returns');
const recordedAt=fixture.history.at-86400;
const saved={...fixture.trade.book,trades:fixture.trade.trades,quotes:{base:{...fixture.market.quotes.base,ts:recordedAt}},errors:{bnb:'Earlier collector failed'}};
await respond('/uni-trades.json',saved);
assert.doesNotMatch(element('tradeHealth').textContent,/Could not check|unavailable/i);
assert.equal(element('uniCurrentPrice').textContent,'$10.00');
assert.match(element('stamp').innerHTML,/STALE/,'A saved price keeps its original age');
await respond('/api/uni?view=market',fixture.market);
await respond('/api/lpbook?scope=uni',fixture.lp);
await respond('/api/uni?view=strategy',fixture.strategy);
assert.match(element('stamp').innerHTML,/PARTIAL/,'Market and cash cannot certify an unchecked selected trade feed');
assert.equal(element('uniCapital').textContent,'$250.00');
assert.equal(element('uniPnl').textContent,'-$10.00');

const partial=structuredClone(fixture.history);
partial.coverage.bnb={...partial.coverage.bnb,current:false,checkedAt:null};
partial.complete=false;
partial.errors={bnb:'Current BNB request failed'};
await respond(history,scoped(partial,'base'));
await respond(bnbHistory,scoped(partial,'bnb'));
assert.match(element('tradeHealth').textContent,/BNB Chain.*Could not check/);
assert.match(element('tradeHistory').innerHTML,/<tbody>/);
assert.equal(element('uniPnl').textContent,'-$10.00');
element('tradeNetwork').value='base';
const retry=intervals.get('loadTrades')();
await respond(history,scoped(fixture.history,'base'));
await retry;
assert.equal(element('tradeHealth').textContent,'');
assert.match(element('stamp').innerHTML,/LIVE/,'The verified Base view recovers independently from BNB');
assert.match(element('tradeHistory').innerHTML,/<tbody>/);
const expired=structuredClone(fixture.history);
for(const c of Object.values(expired.coverage))c.checkedAt-=600;
const offline=intervals.get('loadTrades')();
await respond(history,scoped(expired,'base'));
await offline;
assert.match(element('tradeHealth').textContent,/Could not check/,'An expired offline reply cannot certify a current trade check');
assert.match(element('tradeHistory').innerHTML,/<tbody>/);
console.log('UNI Hub cached startup, independent card loading, partial trade failure and recovery passed.');
