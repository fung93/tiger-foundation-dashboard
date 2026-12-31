// Single-token requests must survive corrections, a new pool price and an
// incorrect provider response. Use the recorded Base pool and no account keys.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {conversationRange,rangeRequest,compareRange,rangeAnswer} from '../api/_investor-range.mjs';
import {entryQuote} from '../api/_investor-entry.mjs';
import {priceAtTick,tickAtPrice,liquidityForCapital} from '../strategy-core.mjs';

const view=JSON.parse(readFileSync(new URL('../uni-pools.json',import.meta.url)));
const saved=view.pools.find(p=>p.chain==='base'&&p.stable==='USDC'&&p.fee===3000);
const now=saved.at*1000;
function repriced(price,baseIndex=saved.baseIndex){
  const p=structuredClone(saved);
  if(p.baseIndex!==baseIndex)[p.token0,p.token1]=[p.token1,p.token0];
  p.baseIndex=baseIndex;
  p['token'+baseIndex].usd=price;
  const tick=tickAtPrice(price,p);
  return {...p,price,tick:Math.floor(tick),sqrtPrice:1.0001**(tick/2),feeWindow:null};
}
const pool=repriced(5);
const compare=(target,p=pool,extra={})=>compareRange({target,views:[{...view,pools:[p]}],context:{},risk:{gate:'incomplete'},policy:{},now,...extra});
const bad='No UNI needed. Deposit only USDC in 3.9 to 5.9 to earn fees immediately.';
const answer=(range,at=now,zh=false)=>rangeAnswer({range,gate:'clear'},bad,zh,at);
const start=rangeRequest('Highest APR possible in a safe range for UNI/USDC LP on Base');
assert.equal(start.goal,'guarded');
const ranking=compare(start,saved);
const pick=ranking.scenarios.find(s=>s.width===ranking.choice.width);
assert(pick.lower<saved.price*.85&&pick.upper>saved.price*1.15);
for(const s of ranking.scenarios.filter(r=>r.lower<saved.price*.85&&r.upper>saved.price*1.15)){
  if(s.daily!==null)assert(pick.daily>=s.daily);
}
assert.match(answer(ranking),/APR/);
assert.match(answer(compare(start)),/can’t verify enough fee history/);
let previous={rangeScope:conversationRange(start,null,ranking)};
for(const [q,intent] of [
  ['Suggest a single sided USDC range in UNI LP','entry'],
  ['But the price now is about 5, I can’t start with full USDC','price'],
  ['Do I have to wait until 5.9?','wait'],
  ['I only have USDC, no UNI for this single sided UNI/USDC LP','clarify'],
  ['Do you mean wait for the price to climb to 5.9 for this single-sided USDC LP?','wait'],
  ['But the UNI price now is 5','price'],
  ['Which means I need UNI for this LP? I have none.','clarify'],
  ['How much will I earn in fees?','fees'],
  ['What if I put $2,500 in it?','amount'],
]){
  const target=rangeRequest(q,previous);
  assert.equal(target?.intent,intent,q);
  assert.equal(target.side,'stable');
  assert.equal(target.chain,'base');
  assert.equal(target.fee,3000);
  const r=compare(target),msg=answer(r);
  assert.equal(r.entry.deposit.uni,0);
  assert(r.entry.upper<5&&r.entry.lower<r.entry.upper);
  assert.equal(r.entry.daily,0);
  assert.equal(r.entry.apr,0);
  assert.doesNotMatch(msg,/3\.9 to 5\.9|immediately|loan|phishing/);
  if(intent==='wait')assert.match(msg,/5\.9 as the upper limit.*5\.88445/);
  if(intent==='amount')assert.match(msg,/2,500 USDC/);
  if(intent==='fees')assert.match(msg,/\$0.*0% fee APR/);
  previous={rangeScope:conversationRange(target,null,r)};
}
for(const q of ['What is my Tiger Vault worth?','What’s my current UNI/USDC range?', 'How about ETH/USDC?', 'How much did I earn yesterday?','Compare balanced ranges for UNI/USDC']){
  assert(!rangeRequest(q,previous)?.side,q);
}
assert.equal(rangeRequest('But the price now is 5.',previous).scenario,5);
assert.equal(rangeRequest('The price is 4.95.',previous).scenario,4.95);
assert.equal(rangeRequest('Wait until 5.9.',previous).limit,5.9);
assert.equal(rangeRequest('Do I have to wait until 5.9?',{...previous,forgotten:true}),null);
const test=rangeRequest('Can I use only USDC in UNI/USDC on Base at 3.9 to 5.9?');
assert.equal(rangeRequest('Can I use $2,500 in the range $3.9 to $5.9?',previous).capital,2500);
assert(!rangeRequest('Now I have both UNI and USDC. Suggest a balanced range.',previous)?.side);
assert.match(answer(compare(rangeRequest('How much do I need for 3.9 to 5.9?',previous))),/^At 5,.* UNI \+ .* USDC/);
for(const bounds of [[3.9,5.9],[4.5,5.9]]){
  const r=compare({...test,bounds});
  assert.equal(r.entry.test.fits,false);
  assert(r.entry.test.deposit.uni>0&&r.entry.test.deposit.stable>0);
  assert.match(answer(r),/^No\..* UNI \+ .* USDC/);
}
assert(compare({...test,bounds:[3.9,4.8]}).entry.test.fits);
assert.match(answer(compare(test),now+90000),/couldn’t verify/);
assert.doesNotMatch(answer(compare(test),now+90000),/3\.9|5\.9|4\.\d/);
assert.match(answer(compare(test,pool,{policy:{constraints:{allowedAnalysisTypes:['lending']}}})),/exclude/);
assert.equal(rangeRequest('Base UNI/USDC LP 只用 USDC 单边建仓').side,'stable');
assert.match(answer(compare(test),now,true),/需要 .* UNI/);
const unclear=rangeRequest('I want single-sided UNI/USDC LP on Base');
assert.equal(unclear.side,'unspecified');
assert.equal(rangeRequest('USDC',{rangeScope:conversationRange(unclear)}).side,'stable');
const reverse=rangeRequest('UNI only for my UNI/USDC LP on Base');
assert.equal(reverse.side,'uni');
const atNewPrice=compare(test,repriced(4.65));
assert(atNewPrice.entry.upper<4.65);
const newer={...repriced(4.7),block:saved.block+1,at:saved.at+1};
const latest=compare(test,saved,{views:[view,{pools:[newer],chains:[{...view.chains.find(c=>c.key==='base'),at:newer.at,block:newer.block}]}],now:now+1000});
assert.equal(latest.spot,4.7);
assert(latest.entry.upper<4.7&&!latest.entry.activeApr);
for(const base of [0,1]){
  const p=repriced(5,base),tick=Math.floor(p.tick/p.tickSpacing)*p.tickSpacing;
  const boundary=priceAtTick(tick,p);
  for(const price of [4.93274,5,boundary*.999999,boundary,boundary*1.000001]){
    const sample=repriced(price,base);
    for(const target of [test,reverse]){
      const e=entryQuote(sample,{...target,bounds:null},{now:sample.at});
      assert(e,'Missing quote at '+price+' for '+target.side);
      assert(Number.isInteger(e.tickLower/sample.tickSpacing));
      assert(Number.isInteger(e.tickUpper/sample.tickSpacing));
      const pos=liquidityForCapital(target.capital,e.tickLower,e.tickUpper,sample);
      assert.equal(pos['amount'+(target.side==='stable'?base:1-base)],0);
      assert(target.side==='stable'?e.upper<=price:e.lower>=price);
    }
  }
}
console.log('Verified USDC-only and UNI-only entry, both token orders, tick boundaries, fee timing, APR selection and follow-ups.');
