// Replay the reported UNI/USDC price with no usable fee window. These
// account limits exercise separate paths, not the owner's actual loan data.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {riskReview} from '../api/_agent-opportunities.mjs';
import {compareRange,rangeRequest,rangeAnswer,currentRange,heldRangeQuery,widthQuestion,checkedHoldingAnswer} from '../api/_investor-range.mjs';
import {tickAtPrice} from '../strategy-core.mjs';

const now=Date.parse('2026-12-30T20:57:00+08:00'),ts=new Date(now).toISOString();
const view=JSON.parse(readFileSync(new URL('../uni-pools.json',import.meta.url)));
const p=view.pools.find(row=>row.chain==='base'&&row.stable==='USDC'&&row.fee===3000);
Object.assign(p,{at:now/1000,price:4.66178,status:'partial',feeWindow:null,tradingWindow:null,
  feeHistoryRetained:true,fees24hUsd:null,apr:null,volume24hUsd:null});
p['token'+p.baseIndex].usd=p.price;
const tick=tickAtPrice(p.price,p);
p.tick=Math.floor(tick);
p.sqrtPrice=1.0001**(tick/2);
p.sqrtPriceX96=BigInt(Math.floor(p.sqrtPrice*2**96)).toString();
const views=[{chains:[{key:'base',status:'partial',quoteComplete:true,at:p.at,block:p.block}],pools:[p]}];
const position={chain:'base',status:'observed',observedAt:ts,principalUsd:1000,pool:p.pool,inRange:true,
  raw:{token0:p.token0,token1:p.token1,sqrtPriceX96:p.sqrtPriceX96,lowerTick:260580,upperTick:267180}};
const target=rangeRequest('Suggest a safe range for UNI/USDC L');
for(const q of ['What is my current UNI/USDC range?', 'Why is my UNI/USDC range so wide?',
  'Why did you choose that UNI/USDC range?', 'Is my UNI/USDC LP in range?', '我的UNI/USDC区间是多少？']){
  assert.equal(rangeRequest(q),null,q);
}
assert(!heldRangeQuery('What is my retirement age range?'));
assert(heldRangeQuery('What is my current UNI/USDC range?'));
assert(widthQuestion('Why is my UNI/USDC range so wide?'));
const band=[{at:now,inRange:true,toLowerPct:-27.4,toUpperPct:4.8}];
assert.match(checkedHoldingAnswer(band,'Take care of the loan first.',false,now,true),/27.4% fall or a 4.8% rise/);
assert.doesNotMatch(checkedHoldingAnswer(band,'Wide range.',false,now+90000,true),/Wide|27.4/);
assert.equal(rangeRequest('Which earns more fees?',{rangeScope:target}).goal,'fees');
const fixture=(health,ltv=.5)=>{
  const context={lp:{status:'fresh',ts},tracking:{enumerationComplete:true,positions:[position]},
    lending:{status:'fresh',ts,markets:[{ts,key:'avkat-usdc',status:'fresh',debt_amount:1,ltv,lltv:.84,health}]}};
  const policy={},risk=riskReview(context,policy,{healthThreshold:1.2,ltvThreshold:70},now);
  const range=compareRange({target,views,context,risk,policy,now});
  range.loanWarning=risk.loans.find(l=>l.breach||l.stressBreach);
  range.accountUntil=now+90000;
  return {range,gate:risk.gate};
};
const stress=fixture(1.3),active=fixture(1.1),clear=fixture(2);
const answer=rangeAnswer(stress,'You should move all of your funds into a narrow range now.',false,now);
assert.equal(stress.gate,'debt');
assert.equal(stress.range.choice.width,20);
assert.match(answer,/^For a later reset, I’d pick 3\.72973 – 5\.60869 USDC per UNI/);
assert.match(answer,/Wait before adding liquidity.*within limits now.*15% collateral drop test/);
assert.match(answer,/Your range 2\.49517 – 4\.82748/);
assert.match(answer,/Room to rise 3\.6% → 20\.3% · room to fall 46\.5% → 20\.0%/);
assert.match(answer,/\$31\.42 \(±20%\) versus \$54\.63 \(±10%\)/);
assert.match(answer,/daily earnings are unknown/);
assert.doesNotMatch(answer,/4\.20524|5\.12598|move all|fee[s]? per day|guarantee/i);
assert.match(rangeAnswer(active,'',false,now),/below the minimum of 1\.2 now/);
assert.doesNotMatch(rangeAnswer(active,'',false,now),/within limits now/);
assert.match(rangeAnswer(fixture(2,.69),'',false,now),/within limits now.*loan-to-value.*70%/);
assert.match(rangeAnswer(fixture(2,.72),'',false,now),/loan-to-value 72% is above the limit of 70% now/);
assert.match(rangeAnswer(clear,'',false,now),/^I’d choose 3\.72973 – 5\.60869/);
assert.match(rangeAnswer(stress,'',true,now),/^以后重设时，我会选 3\.72973 – 5\.60869.*\n暂缓/);
assert.doesNotMatch(rangeAnswer({...clear,gate:'policy'},'',false,now),/3\.72973/);
assert(!currentRange(clear.range,now+90000));
assert.doesNotMatch(rangeAnswer(clear,'',false,now+90000),/3\.72973/);
assert.match(rangeAnswer({...clear,range:{...clear.range,compare:true}},'',false,now),/^±20%.*\n±10%/);
const why=rangeAnswer({...stress,range:{...stress.range,followUp:'why'}},'Use loan health of 1.5 to choose a range.',false,now);
assert.match(why,/wider band/);
assert.doesNotMatch(why,/loan|1\.5/);
console.log('Reported spot reproduced. Clear, active breach, stress-only, partial fee, policy and expired paths passed.');
