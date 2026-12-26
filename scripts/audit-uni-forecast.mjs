// Read-only walk-forward replay. Run with a full checkout from the repository root.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {uniEstimate,uniReadingStatus,buildUniFeeHistory} from '../uni-core.mjs';
import {priceAtTick} from '../strategy-core.mjs';
import {capturePrediction,comparePredictions} from '../uni-predictions.mjs';
import {poolKey,observationKey} from '../uni-forecast.mjs';
import {emptyHistory,appendSnapshot,archived,revisions} from './uni-pool-history.mjs';

const pools=revisions('uni-pools.json'),books=revisions('lpbook.json'),market=emptyHistory();
const book=archived('HEAD','lpbook.json'),positions=buildUniFeeHistory(book).settled;
const covered=new Set(archived('HEAD','uni-pools.json').pools.map(poolKey));
const release=Number(execFileSync('git',['show','-s','--format=%ct','8890206']));
const rows=[],skipped=[],latest=new Map();
let i=0;
for(const o of positions.sort((a,b)=>a.openedAt-b.openedAt)){
  const now=o.openedAt,duration=o.closedAt-now;
  const key=observationKey(o);
  if(!covered.has(key))continue;
  while(i<pools.length&&pools[i].at<now){
    const snapshot=archived(pools[i++].rev,'uni-pools.json');
    appendSnapshot(market,snapshot);
    for(const p of snapshot.pools)if(p.at<now&&uniReadingStatus(p,{now:p.at}).fees&&p.at>=(latest.get(poolKey(p))?.at??0))latest.set(poolKey(p),p);
  }
  const q=latest.get(key);
  if(!q||!uniReadingStatus(q,{now}).fees){skipped.push(o.id);continue;}
  assert.ok(q.block<o.block&&q.feeWindow.toBlock<o.block&&q.at<now&&q.feeWindow.toTs<now);
  const prior=books.findLast(r=>r.at<now);
  const history=prior?buildUniFeeHistory(archived(prior.rev,'lpbook.json')):null;
  assert.ok(!history||history.sourceAt<=now&&history.observations.every(r=>r.closedAt<now&&r.id!==o.id));
  const [lowerPrice,upperPrice]=[o.lo,o.hi].map(t=>priceAtTick(t,q)).sort((a,b)=>a-b);
  const mode=q.price<lowerPrice?'uni':q.price>upperPrice?'stable':'balanced';
  const input={mode,lowerPrice,upperPrice,amount:o.capital/(mode==='uni'?q.price:1)};
  const old=uniEstimate(q,input,{now,history}),next=uniEstimate(q,input,{now,history,market}),f=next.forecast;
  assert.equal(next.range?.tickLower,o.lo);assert.equal(next.range?.tickUpper,o.hi);
  assert.ok(Number.isFinite(next.activeFeesPerDay));
  const actual=o.fees0*q.token0.usd+o.fees1*q.token1.usd;
  const active=o.activeSeconds/86400,days=duration/86400;
  if(f?.expected){
    const saved=capturePrediction(q,next,now-1);
    const [{match}]=comparePredictions([saved],{settled:[o]});
    assert.equal(match?.id,o.id);
    assert.equal(match.full.earned,actual);
    assert.equal(match.full.expected,f.expected.daily*days);
  }
  // Compare inside the forecast horizon too. Use settlement for short LPs,
  // otherwise the last complete mark 18–24 hours after entry. No interpolation.
  const firstDays=days<=1?days:o.mark?(o.mark.at-now)/86400:null;
  const firstActual=days<=1?actual:o.mark?o.mark.fees0*q.token0.usd+o.mark.fees1*q.token1.usd:null;
  rows.push({id:o.id,firstActual,firstDays,after:now>=release,actual,days,spot:q.tick,lo:o.lo,hi:o.hi,age:(now-q.at)/3600,paths:f?.days,
    observed:active/days,forecast:f?.timeInRange,oldActive:old.activeFeesPerDay*active,newActive:next.activeFeesPerDay*active,
    oldFull:old.activeFeesPerDay*days,expected:f?.expected?f.expected.daily*days:null});
}
assert.ok(rows.length,'Full checkout with archived pool and LP readings required');
const round=x=>Number.isFinite(x)?Number(x.toFixed(4)):null;
if(process.argv.includes('--detail'))console.table(rows.map(row=>Object.fromEntries(Object.entries(row).map(([k,x])=>[k,typeof x==='number'?round(x):x]))));
function report(label,set,keys){
  const sum=fn=>set.reduce((s,r)=>s+fn(r),0),actual=sum(r=>r.actual);
  const results=Object.fromEntries(keys.map(k=>[k,{fees:round(sum(r=>r[k])),absoluteError:round(sum(r=>Math.abs(r[k]-r.actual))),
    wapePercent:actual?round(100*sum(r=>Math.abs(r[k]-r.actual))/actual):null}]));
  const closer=set.filter(r=>Math.abs(r[keys[1]]-r.actual)<Math.abs(r[keys[0]]-r.actual)-1e-10).length;
  const tied=set.filter(r=>Math.abs(r[keys[1]]-r[keys[0]])<1e-10).length;
  console.log(label,{count:set.length,closer,tied,actual:round(actual),...results});
}
console.log('Excluded without recent quote',skipped,'missing range forecast',rows.filter(r=>r.expected===null).map(r=>r.id));
for(const [label,set] of [['All',rows],['After previous release',rows.filter(r=>r.after)]]){
  report(label+' with known active time',set,['oldActive','newActive']);
  report(label+' within first day',set.filter(r=>r.expected!==null&&r.firstDays).map(r=>({...r,actual:r.firstActual,
    oldFull:r.oldFull*r.firstDays/r.days,expected:r.expected*r.firstDays/r.days})),['oldFull','expected']);
  report(label+' extrapolated over actual holding time',set.filter(r=>r.expected!==null),['oldFull','expected']);
}
