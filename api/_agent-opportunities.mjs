/* Read-only comparisons for an equal hypothetical deposit. All financial
   arithmetic stays here and in the LP Guide and Katana calculators. */
import {estimateReward,estimateFees,liquidityForCapital,amountsPerLiquidity,priceAtTick} from '../strategy-core.mjs';
import {uniEstimate,uniReadingStatus} from '../uni-core.mjs';
import {positionMarket} from './_agent-auto-analysis.mjs';
import {autoFresh} from './_agent-auto-state.mjs';
import {marketKey,replayClosed} from './_agent-lp-replay.mjs';

export const PAPER_USD=1000;
const positive=n=>Number.isFinite(n)&&n>0;
const id=s=>typeof s==='string'&&/^0x[0-9a-f]{40}$/i.test(s);
const label=s=>typeof s==='string'&&/^[A-Za-z0-9._+-]{1,24}$/.test(s);
const symbol=(pool,i)=>pool['token'+i].symbol;
const widths=[5,10,20];

// Derive the owner's edges from the NFT ticks. Quote stablecoin pairs in
// stablecoin units, even when that token is token0 in the contract.
export function positionBand(position,now){
  const pool=positionMarket(position,null,now);
  if(!pool||![pool.base,pool.quote,position.chain].every(label))return null;
  const flip=/^(?:vb)?(?:USDC|USDT|USDG|DAI|USDbC)$/i.test(pool.base);
  const {lowerTick,upperTick}=position.raw;
  const price=flip?1/pool.price:pool.price;
  const [lower,upper]=[lowerTick,upperTick].map(tick=>priceAtTick(tick,{...pool,baseIndex:flip?1:0})).sort((a,b)=>a-b);
  if(![price,lower,upper].every(positive)||!(upper>lower))return null;
  return {chain:position.chain,pair:flip?pool.quote+' / '+pool.base:pool.base+' / '+pool.quote,
    lower,upper,price,at:Date.parse(position.observedAt),principalUsd:position.principalUsd,inRange:position.inRange,
    toLowerPct:(lower/price-1)*100,toUpperPct:(upper/price-1)*100};
}

export function riskReview(context,policy,settings,now){
  const limits=policy.constraints||{},lp=context.lp,lending=context.lending;
  const loans=[],gaps=[];
  if(lp?.status!=='fresh'||!autoFresh(lp.ts,now)||context.tracking?.enumerationComplete!==true)gaps.push('LP Book');
  if(lending?.status!=='fresh'||!autoFresh(lending.ts,now)||!lending.markets?.length)gaps.push('Morpho');
  for(const m of lending?.markets||[]){
    if(m.status!=='fresh'||!autoFresh(m.ts,now)||!Number.isFinite(m.debt_amount)||m.debt_amount<0){
      gaps.push(m.key);continue;
    }
    if(m.debt_amount===0)continue;
    if(![m.health,m.ltv,m.lltv].every(n=>Number.isFinite(n)&&n>=0)){gaps.push(m.key);continue;}
    const rule=limits.marketLimits?.[m.key]||{},floor=rule.targetHealth??settings.healthThreshold??1.2;
    const limit=Math.min(rule.maxLtvPct??settings.ltvThreshold??70,m.lltv*100);
    // Shock the collateral/debt oracle ratio, holding the amount borrowed fixed.
    const stressed=m.health*.85;
    loans.push({market:m.key,health:m.health,stressed,minimumHealth:floor,maxLtvPct:limit,ltvPct:m.ltv*100,lltvPct:m.lltv*100,bufferPct:m.health>1?(1-1/m.health)*100:0,
      breach:m.health<floor||m.ltv*100>limit,stressBreach:stressed<floor||m.ltv*100/.85>limit});
  }
  const byPool=new Map();let total=0,outside=0;
  for(const p of context.tracking?.positions||[]){
    if(p.status!=='observed'||!autoFresh(p.observedAt,now)||!p.pool||!positive(p.principalUsd)){
      gaps.push('LP position');continue;
    }
    total+=p.principalUsd;
    const key=marketKey(p.chain,p.pool);
    byPool.set(key,(byPool.get(key)||0)+p.principalUsd);
    if(p.inRange===false)outside++;
  }
  const concentration=total&&!gaps.length?Math.max(...byPool.values())*100/total:null;
  const restricted=limits.allowedAnalysisTypes?.length&&!limits.allowedAnalysisTypes.includes('lp')||
    limits.exposureLimits&&Object.keys(limits.exposureLimits).length>0||limits.minLiquidReserveUsd>0;
  const gate=gaps.length?'incomplete':restricted?'policy':loans.some(l=>l.breach||l.stressBreach)?'debt':'clear';
  // Report LP figures only when every open position reconciles. A failed
  // lending check still permits a separate, dated LP observation.
  const positions=context.tracking?.positions||[],comparison=lp?.comparison;
  const lpSummary=gaps.some(g=>g.startsWith('LP'))?null:{
    open:positions.length,principalUsd:total,
    vsHoldingUsd:positions.length&&comparison?.available===true&&comparison.complete===true&&
      comparison.available_count===positions.length&&comparison.expected_count===positions.length&&
      Number.isFinite(comparison.difference_usd)?comparison.difference_usd:null,
    // One concrete position to explain, giving priority to an exit, then to
    // the smallest distance to an edge. No wallet or contract identifiers.
    nearest:positions.map(p=>positionBand(p,now)).filter(Boolean)
      .sort((a,b)=>Math.min(-a.toLowerPct,a.toUpperPct)-Math.min(-b.toLowerPct,b.toUpperPct))[0]||null,
    outside:positions.every(p=>typeof p.inRange==='boolean')?outside:null
  };
  return {loans,gaps:[...new Set(gaps)],concentration,outside,gate,lpSummary};
}

export function usable(p){
  return id(p?.pool)&&[0,1].includes(p.baseIndex)&&Number.isInteger(p.tick)&&Number.isInteger(p.tickSpacing)&&
    Number.isInteger(p.fee)&&p.fee>0&&p.fee<1000000&&Math.abs(p.tick)<=887272&&p.tickSpacing<=32767&&
    [p.price,p.sqrtPrice,p.tickSpacing,p.activeLiquidity].every(positive)&&
    [p.token0,p.token1].every(t=>id(t?.address)&&label(t.symbol)&&positive(t.usd)&&Number.isInteger(t.decimals)&&t.decimals>=0&&t.decimals<=36);
}
export function permitted(p,c){
  const matches=(set,value)=>!set?.length||set.some(s=>s.toLowerCase()===value.toLowerCase());
  return [p.token0,p.token1].every(t=>matches(c.eligibleAssets,t.symbol))&&
    (matches(c.eligibleProtocols,p.chain==='katana'?'Sushi':'Uniswap')||
     matches(c.eligibleProtocols,p.chain==='katana'?'SushiSwap':'Uniswap v3')||
     p.chain==='katana'&&matches(c.eligibleProtocols,'Sushi V3'));
}
export function marketSnapshot(p){
  return {key:marketKey(p.chain,p.pool),observed:p.at*1000,baseIndex:p.baseIndex,
    tokens:[p.token0,p.token1].map(t=>[t.address.toLowerCase(),t.decimals]),tick:p.tick,sqrt:p.sqrtPrice,
    prices:[p.token0.usd,p.token1.usd],price:p.price};
}
// End-point principal minus holding the exact same starting units. Never reprice
// the opening inventory at the starting dollar cost for the hold comparison.
export function principalEdge(option,quote){
  const [a,b]=quote.tokens;
  const per=amountsPerLiquidity(option.low,option.high,quote.sqrt,a[1],b[1]);
  return (per.amount0*option.liquidity-option.units[0])*quote.prices[0]+
    (per.amount1*option.liquidity-option.units[1])*quote.prices[1];
}
export function stressEdge(p,band){
  const edges=[.85,1.15].map(move=>{
    const q=marketSnapshot(p);
    q.prices[q.baseIndex]*=move;
    q.sqrt*=q.baseIndex===0?Math.sqrt(move):1/Math.sqrt(move);
    return principalEdge(band,q);
  });
  return Math.min(...edges);
}
function alternative(p,width,now,katUsd,calibration){
  const input={capitalUsd:PAPER_USD,lowerPrice:p.price*(1-width/100),upperPrice:p.price*(1+width/100)};
  const reward=p.kind==='rewards';
  const calc=p.chain!=='katana'?uniEstimate(p,{...input,amount:PAPER_USD,mode:'balanced'},{now,...calibration}):
    reward?estimateReward(p,input,{katUsd,now,rewardStart:p.campaign.start,rewardEnd:p.campaign.end}):
    estimateFees(p,input,{now,rewardEnd:now+604800});
  const daily=p.chain==='katana'?calc.usdPerDay:calc.feesPerDay;
  if(!calc.inRange||!positive(daily))return null;
  const r=calc.range,position=liquidityForCapital(PAPER_USD,r.tickLower,r.tickUpper,p);
  if(!position)return null;
  const band={low:r.tickLower,high:r.tickUpper,lower:r.lowerPrice,upper:r.upperPrice,
    width,units:[position.amount0,position.amount1],liquidity:position.liquidity};
  const downside=stressEdge(p,band),week=daily*(reward?Math.min(7,calc.days):7);
  if(![downside,week,r.lowerPrice,r.upperPrice].every(Number.isFinite))return null;
  // A conservative screen, not an expected return. Show both components.
  return {...band,daily,week,downside,score:week*.5+downside};
}
export function studyBands(p,now,katUsd,calibration){
  return widths.map(w=>alternative(p,w,now,katUsd,calibration)).filter(Boolean).sort((a,b)=>b.score-a.score);
}
export function screen({context,uni=[],policy,settings,now,calibration,marketOnly=false}){
  const risk=riskReview(context,policy,settings,now),strategy=context.strategy;
  const history=replayClosed(context.tracking?.closed||[],now);
  const pools=[],sources=[],quotes={},rows=[],comparisons=[];
  for(const chain of ['base','bnb']){
    const v=uni.find(v=>v?.chains?.some(c=>c.key===chain)),c=v?.chains?.find(c=>c.key===chain);
    const verified=(v?.pools||[]).filter(p=>p.chain===chain&&p.status==='fresh'&&p.block===c?.block&&p.at===c?.at&&Number.isSafeInteger(p.at)&&p.at>0&&p.at<1e11&&
      c?.quoteComplete&&c.status==='fresh'&&autoFresh(new Date(p.at*1000).toISOString(),now)&&
      !p.retained&&!p.tradingRetained&&!p.feeHistoryRetained&&p.feeWindow?.toTs===p.at&&p.tradingWindow?.toTs===p.at&&
      uniReadingStatus(p,{now:now/1000}).ready&&usable(p));
    if(verified.length)sources.push(chain);
    pools.push(...verified.slice(0,12).map(p=>({...p,kind:'fees'})));
  }
  if(autoFresh(strategy?.ts,now)&&['fresh','partial'].includes(strategy.status)){
    const verified=[...(strategy.pools||[]),...(strategy.fee_pools||[])].filter(p=>p.status==='fresh'&&autoFresh(p.ts,now)&&usable(p)&&
      (p.kind!=='rewards'||p.campaign?.active&&p.campaign.end>now/1000&&positive(strategy.kat_usd)&&p.rules?.weightFees===10000&&
        p.rules.weightToken0===0&&p.rules.weightToken1===0&&p.rules.outOfRange===false&&positive(p.eligible?.liquidity)));
    if(verified.length)sources.push('katana');
    pools.push(...verified.map(p=>({...p,chain:'katana',at:Date.parse(p.ts)/1000})));
  }
  for(const p of pools){
    const quote=marketSnapshot(p);
    quotes[quote.key]=quote;
    if(!permitted(p,policy.constraints||{}))continue;
    // A missing portfolio gate can never produce a ranked idea. Provide a
    // fixed-width, unranked comparison of independent verified quotes only.
    if(marketOnly&&risk.gate==='incomplete'&&(!policy.constraints?.allowedAnalysisTypes?.length||
      policy.constraints.allowedAnalysisTypes.includes('lp'))){
      const band=alternative(p,10,Math.floor(now/1000),strategy?.kat_usd,calibration);
      if(band)comparisons.push({chain:p.chain,pair:symbol(p,p.baseIndex)+' / '+symbol(p,1-p.baseIndex),
        fee:p.fee,kind:p.kind,at:quote.observed,lower:band.lower,upper:band.upper,week:band.week,downside:band.downside,
        end:p.campaign?.end?p.campaign.end*1000:null});
    }
    if(!['clear','debt'].includes(risk.gate))continue;
    const options=studyBands(p,Math.floor(now/1000),strategy?.kat_usd,calibration);
    if(!options.length)continue;
    const lesson=history.groups[quote.key];
    rows.push({key:quote.key,chain:p.chain,pair:symbol(p,p.baseIndex)+' / '+symbol(p,1-p.baseIndex),
      kind:p.kind,end:p.campaign?.end?p.campaign.end*1000:null,fee:p.fee,options,price:p.price,observed:quote.observed,tilt:lesson?.tilt||'unrated',prior:lesson?.count||0});
  }
  rows.sort((a,b)=>b.options[0].score-a.options[0].score);
  const shortlist=rows.slice(0,5);
  // Keep a representative pool for each covered chain even if one has many tiers.
  for(const chain of sources){
    const top=rows.find(r=>r.chain===chain);
    if(top&&!shortlist.includes(top))shortlist.push(top);
  }
  return {risk,history,quotes,sources,shortlist,comparisons,screened:rows.length};
}
