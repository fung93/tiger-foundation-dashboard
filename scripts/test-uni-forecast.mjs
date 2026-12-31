import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {uniDefaultInput,uniEstimate,buildUniFeeHistory,emptyUniSnapshot} from '../uni-core.mjs';
import {poolKey,validSeries,forecastUni} from '../uni-forecast.mjs';
import {capturePrediction,comparePredictions,savedPredictions,MAX_SAVED} from '../uni-predictions.mjs';
import {emptyHistory,appendSnapshot} from './uni-pool-history.mjs';

const load=name=>JSON.parse(readFileSync(new URL('../'+name,import.meta.url)));
const sample=load('scripts/fixtures/uni-apr-history.json').entries[0],DAY=86400;
const pool=structuredClone(sample.pool),now=pool.at,key=poolKey(pool);
const {tick,block,activeLiquidity:L}=pool;
const rate=1e-14;
Object.assign(pool.feeWindow,{perL0Day:rate/pool.token0.usd,perL1Day:0});
const base=uniEstimate(pool,uniDefaultInput(pool,'balanced'));
const constant=Array.from({length:121},(_,i)=>[now-(120-i)*DAY/4,block-120+i,tick,L,rate/pool.token0.usd*(i===120?1:.5),0]);
const withRows=rows=>({version:1,pools:{[key]:rows}});
const estimate=(rows,p=pool)=>uniEstimate(p,uniDefaultInput(p,'balanced'),{market:withRows(rows)});
const near=(actual,expected)=>assert.ok(Math.abs(actual-expected)<=Math.abs(expected)*1e-9+1e-13,actual+' vs '+expected);
const blended=estimate(constant),f=blended.forecast;
assert.equal(f.week,7);assert.equal(f.month,30);
assert.equal(f.timeInRange,1);assert.equal(f.probability,1);
near(blended.activeFeesPerDay/base.activeFeesPerDay,.5+.3*4/7+.2*15.5/30);
near(f.expected.daily,blended.activeFeesPerDay);
for(const {daily,apr} of [f.conservative,f.expected,f.optimistic])near(apr,365*daily/blended.capitalUsd);
assert.deepEqual(base.edges,blended.edges);assert.deepEqual(base.deposit,blended.deposit);
assert.equal(base.forecast,null);
// Absolute in-band liquidity samples only affect incremental dilution. A
// quieter fee-growth day cannot be raised by unusually profitable past days.
const strong=constant.map(r=>[...r.slice(0,4),10*rate,0]);
near(estimate(strong).activeFeesPerDay,base.activeFeesPerDay);
const scarce=strong.map(r=>[...r.slice(0,3),base.liquidity,...r.slice(4)]);
near(estimate(scarce).activeFeesPerDay,base.liquidity*rate*(.5+L/(base.liquidity+L))/2);
const outside=scarce.map(r=>[r[0],r[1],base.range.tickUpper,...r.slice(3)]);
assert.equal(estimate(outside).forecast.samples,0);near(estimate(outside).activeFeesPerDay,base.activeFeesPerDay);
const weak=structuredClone(pool);weak.feeWindow.method='swap_fee_lower_bound';
near(estimate(scarce,weak).activeFeesPerDay,base.activeFeesPerDay);
weak.feeWindow.perL0Day=0;assert.equal(estimate(strong,weak).forecast.expected.daily,0);
weak.feeWindow=null;assert.equal(estimate(strong,weak).forecast,null);
assert.equal(estimate(strong,weak).activeFeesPerDay,null);
const wrong={...pool,fee:pool.fee+1};
assert.equal(estimate(strong,wrong).forecast,null);
const future=[...strong,[now+1,block+1,tick,L,1,1]];
assert.deepEqual(estimate(future),estimate(strong));
for(const bad of [[],strong.slice(0,-6),[...strong,strong.at(-1)],[[now,block,tick,0]],[[now,block,tick,L,1,-1]]])
  assert.equal(estimate(bad).forecast,null);
assert.equal(estimate(strong.filter((_,i)=>i%4===0)).forecast.expected,undefined);
assert.equal(estimate(strong.slice(-9)).forecast.expected,undefined);

// Each synthetic path moves 100 ticks every six hours. Interpolating
// [spot,spot+100) should spend exactly six of the next 24 hours active.
const trend=strong.map((r,i)=>[r[0],r[1],tick+100*(i-120),L]);
const path=(lo,hi)=>forecastUni(pool,withRows(trend),{now,range:{tickLower:lo,tickUpper:hi},
  liquidity:100,capital:100,dilution:1,rate:{perLiquidityDay:rate}});
near(path(tick,tick+100).timeInRange,.25);near(path(tick,tick+100).probability,0);
near(path(tick+200,tick+300).timeInRange,.25);near(path(tick+200,tick+300).probability,1);
near(path(tick+500,tick+600).timeInRange,0);
const waiting=uniEstimate(pool,uniDefaultInput(pool,'stable'),{market:withRows(constant)});
assert.equal(waiting.feesPerDay,0);assert.ok(waiting.activeFeesPerDay>0);
assert.equal(waiting.forecast.expected.daily,0);assert.equal(waiting.forecast.probability,0);

// Replayed or retained evidence cannot create another sample, old fees
// cannot acquire a new date, and malformed input cannot clear the archive.
const snapshot=emptyUniSnapshot();snapshot.pools=[pool];
const history=appendSnapshot(emptyHistory(),snapshot);
assert.equal(history.pools[key][0].length,6);
appendSnapshot(history,snapshot);assert.equal(history.pools[key].length,1);
const next={...pool,at:now+10,block:block+5};
appendSnapshot(history,{...snapshot,pools:[{...next,retained:true}]});
assert.equal(history.pools[key].length,1);
appendSnapshot(history,{...snapshot,pools:[next]});
assert.equal(history.pools[key].at(-1).length,4);
assert.throws(()=>appendSnapshot({version:1,pools:{x:[[0]]}},snapshot));
assert.ok(Object.values(load('uni-pool-history.json').pools).every(validSeries));

// Compare with an actual closed LP, using the reconstructed forecast saved
// before mint. User storage is never taken as accounting or training evidence.
const book=load('lpbook.json'),before=JSON.stringify(book),fees=buildUniFeeHistory(book);
const quoteResult=uniEstimate(pool,sample.input,{now:sample.now,market:withRows(constant)});
const quote=capturePrediction(pool,quoteResult,sample.now-1);
const first=comparePredictions([quote],fees)[0].match;
assert.equal(first.id,'base:'+sample.id);near(first.full.earned,sample.actual);near(first.full.expected,first.full.days*quote.daily);
assert.equal(capturePrediction(pool,base,now),null);
for(const patch of [{at:sample.now},{at:sample.now-DAY-1},{key:key.replace('base','bnb')},{lo:quote.lo+60},
  {capital:quote.capital*1.1},{block:book.positions[first.id].opened_block}])
  assert.equal(comparePredictions([{...quote,...patch}],{settled:fees.settled.filter(o=>o.id===first.id)})[0].match,null);
const matches=comparePredictions([{...quote,at:quote.at-5},quote],fees);
assert.ok(matches[0].match);assert.equal(matches[1].match,null);
assert.equal(savedPredictions(JSON.stringify([{key:'<script>'},{...quote,key:[key]},{...quote,at:sample.now+1}]),sample.now).length,0);
assert.equal(savedPredictions(JSON.stringify(Array(200).fill(quote)),sample.now).length,MAX_SAVED);
// A verified 18–24h sample scores a long holding before close. It cannot
// enter rate training or turn into a made-up full-day fee observation.
const live=structuredClone(book),position=live.positions[first.id];
Object.assign(position,{status:'open',liq:'1000',withdrawals:[]});
const mark={ts:position.opened_ts+22*3600,pp:{[first.id]:10},pos:{[first.id]:{[position.t0]:1,[position.t1]:2}}};
live.fee_series=[mark];live.apr_series=[];
if(!live.wallets.includes(position.wallet)){
  assert.equal(comparePredictions([quote],buildUniFeeHistory(live))[0].match,null,'The retired wallet cannot supply live fees');
  position.wallet=live.wallets[1];
}
const open=buildUniFeeHistory(live),matched=comparePredictions([quote],open)[0].match;
assert.equal(matched.full,null);near(matched.first.earned,quote.usd0+2*quote.usd1);
near(matched.first.expected,quote.daily*22/24);
assert.ok(!open.observations.some(o=>o.id===first.id));
for(const patch of [{incomplete:true},{errors:{base:'failed'}},{ts:position.opened_ts+25*3600},{pp:{}},{pos:{[first.id]:{[position.t0]:-1}}}]){
  live.fee_series=[{...mark,...patch}];
  assert.equal(comparePredictions([quote],buildUniFeeHistory(live))[0].match,null);
}
assert.equal(JSON.stringify(book),before);
console.log('UNI fee windows, tick paths, sampled liquidity, evidence isolation and settled predictions passed.');
