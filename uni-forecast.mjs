// Same-pool samples of the active liquidity at the observed tick, plus the
// optional verified native fee growth per liquidity-day ending at that block.
const DAY=86400;
const positive=n=>Number.isFinite(n)&&n>0, nonnegative=n=>Number.isFinite(n)&&n>=0;
const integer=n=>Number.isSafeInteger(n)&&n>0;
export const poolKey=p=>[p.chain,p.pool,p.fee,p.token0.address,p.token0.decimals,p.token1.address,p.token1.decimals].join(':');
export const observationKey=o=>[o.chain,o.pool,o.fee,o.a0,o.d0,o.a1,o.d1].join(':');
export function validSeries(rows){
  return Array.isArray(rows)&&rows.length<=1024&&rows.every((r,i)=>Array.isArray(r)&&(r.length===4||r.length===6)
    &&integer(r[0])&&integer(r[1])&&Number.isInteger(r[2])&&Math.abs(r[2])<=887272&&positive(r[3])
    &&(i===0||r[0]>rows[i-1][0]&&r[1]>rows[i-1][1])&&r.slice(4).every(nonnegative));
}

const mean=values=>values.reduce((sum,v)=>sum+v,0)/values.length;
function percentile(values,q){
  const sorted=values.slice().sort((a,b)=>a-b),index=(sorted.length-1)*q,lo=Math.floor(index);
  return sorted[lo]+(sorted[Math.ceil(index)]-sorted[lo])*(index-lo);
}

// Integrate the part of each observed tick segment inside [lo,hi). Shift
// historical moves to start at today's tick. Never bridge outages or treat
// the missing part of an incomplete day as time spent outside the range.
function occupancy(rows,start,lo,hi,secondsInPeriod){
  const end=rows[start][0]+secondsInPeriod;
  let seconds=0,stayed=true;
  for(let i=start+1;i<rows.length;i++){
    const [t0,,a]=rows[i-1],[t1,,tick]=rows[i];
    if(t1-t0>Math.min(DAY/2,Math.max(7200,secondsInPeriod)))return null;
    const dt=Math.min(end,t1)-t0,b=a+(tick-a)*dt/(t1-t0);
    if(a<lo||a>=hi||b<lo||b>=hi)stayed=false;
    const overlap=Math.max(0,Math.min(hi,Math.max(a,b))-Math.max(lo,Math.min(a,b)));
    if(a===b){if(a>=lo&&a<hi)seconds+=dt;}
    else seconds+=dt*overlap/Math.abs(b-a);
    if(t1>=end)return {fraction:Math.min(1,seconds/secondsInPeriod),stayed,move:b-rows[start][2]};
  }
  return null;
}

// One representative reading per trailing day limits the influence of
// overlapping 24-hour fee windows. Keep the window closest to each day end.
function dailyRates(pool,rows){
  const g=pool.feeWindow,rates=new Map([[0,{offset:0,rate:g.perL0Day*pool.token0.usd+g.perL1Day*pool.token1.usd}]]);
  for(const [at,,,,f0,f1] of rows){
    const age=(g.toTs-at)/DAY,day=Math.round(age),offset=Math.abs(age-day);
    if(day<1||day>=30||offset>1/3||f0===undefined||offset>=(rates.get(day)?.offset??Infinity))continue;
    const rate=f0*pool.token0.usd+f1*pool.token1.usd;
    if(nonnegative(rate))rates.set(day,{offset,rate});
  }
  const values=[...rates.values()].map(r=>r.rate),week=[...rates].filter(([day])=>day<7).map(([,r])=>r.rate);
  // Reduce the weight of incompletely observed windows, then renormalize.
  const w7=week.length>=3 ? .3*week.length/7 : 0,w30=values.length>=15 ? .2*values.length/30 : 0;
  const current=rates.get(0).rate;
  return {current,week:week.length,month:values.length,values,
    blended:(.5*current+w7*mean(week)+w30*mean(values))/(.5+w7+w30)};
}

export const PERIODS=[1,3,6,12,24,168];
export function forecastUni(pool,market,{now,range,liquidity,capital,rate,dilution,hours=24,existing=false,replacing=null}){
  if(!PERIODS.includes(hours))return null;
  const series=market?.version===1?market.pools?.[poolKey(pool)]:null;
  if(!validSeries(series)||!positive(liquidity)||!positive(capital)||!positive(dilution)||!nonnegative(rate?.perLiquidityDay))return null;
  const rows=series.filter(([at,block])=>at<=pool.at&&at<=now&&block<=pool.block&&pool.at-at<=30*DAY);
  if(!rows.length||now-rows.at(-1)[0]>DAY)return null;
  const {tickLower:lo,tickUpper:hi}=range;
  // The fee counters already reflect competing liquidity. Only adjust the
  // incremental dilution of this deposit, using L observed within these ticks.
  const inside=rows.filter(r=>r[2]>=lo&&r[2]<hi);
  const shares=new Map();
  for(const [at,,tick,L] of inside){
    const day=Math.floor((pool.at-at)/DAY);
    if(!shares.has(day))shares.set(day,[]);
    const removed=replacing&&at>=replacing.opened_ts&&tick>=replacing.lo&&tick<replacing.hi&&Number(replacing.liq)<=L
      ?Number(replacing.liq):0;
    shares.get(day).push(L/(L-removed+liquidity));
  }
  const exact=pool.feeWindow.method==='fee_growth';
  const rates=exact?dailyRates(pool,rows):null;
  const share=existing?1:exact&&inside.length>=3?Math.min(dilution,(dilution+mean([...shares.values()].map(mean)))/2):dilution;
  const perL=rates?.week>=3||rates?.month>=15?Math.min(rate.perLiquidityDay,rates.blended):rate.perLiquidityDay;
  const activeFeesPerDay=liquidity*share*perL;
  if(!nonnegative(activeFeesPerDay))return null;
  // One vote per sampled day, even when the collector ran more frequently.
  const days=new Map();
  rows.forEach(([at,,tick],i)=>{
    const shift=tick-pool.tick,part=occupancy(rows,i,lo+shift,hi+shift,hours*3600);
    if(part===null)return;
    const day=Math.floor((pool.at-at)/DAY);
    if(!days.has(day))days.set(day,[]);
    days.get(day).push(part);
  });
  const paths=[...days.values()].map(parts=>mean(parts.map(p=>p.fraction)));
  const basis={activeFeesPerDay,week:rates?.week??0,month:rates?.month??0,days:paths.length,
    samples:inside.length,liquidityAdjusted:!existing&&exact&&inside.length>=3,asOf:rows.at(-1)[0],hours};
  if(paths.length<3)return basis;
  const timeInRange=mean(paths),expected=activeFeesPerDay*timeInRange;
  const inRange=pool.tick>=lo&&pool.tick<hi;
  const probability=mean([...days.values()].map(parts=>mean(parts.map(part=>Number(inRange?part.stayed:part.fraction>0)))));
  // Cross empirical occupancy and daily fee samples. Scale variation by
  // the median so an isolated spike cannot depress both scenario bounds.
  const center=rates&&(percentile(rates.values,.5)||mean(rates.values));
  const factors=rates&&rates.values.length>=3&&rates.current>0?rates.values.map(r=>r/center):[1];
  const scenarios=paths.flatMap(part=>factors.map(f=>activeFeesPerDay*part*f));
  const estimate=daily=>({daily,fees:daily*hours/24,apr:daily*365/capital});
  if(!scenarios.every(nonnegative))return basis;
  // The unfavorable fifth of terminal prices is a scenario, not a loss cap.
  const direction=pool.baseIndex===1?-1:1;
  const moves=[...days.values()].map(parts=>mean(parts.map(p=>p.move*direction)));
  const lowerPrice=pool.price*1.0001**percentile(moves,.2);
  return {...basis,timeInRange,probability,lowerPrice,conservative:estimate(Math.min(expected,percentile(scenarios,.2))),
    expected:estimate(expected),optimistic:estimate(Math.max(expected,percentile(scenarios,.8)))};
}
