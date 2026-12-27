/* Pure read-only scenarios. Inputs are verified snapshots or explicit assumptions. */
import {amountsPerLiquidity,liquidityForCapital,priceAtTick,tickAtPrice} from './strategy-core.mjs';
import {forecastUni,PERIODS} from './uni-forecast.mjs?v=236';
import {uniReadingStatus} from './uni-core.mjs?v=236';
import {uniEstimatedFeeRate} from './uni-fee-model.mjs?v=231';

const positive=x=>Number.isFinite(x)&&x>0;
const valid=x=>Number.isFinite(x)&&x>=0;
const band=(a,b)=>Number.isInteger(a)&&Number.isInteger(b)&&a>=-887272&&b<=887272&&a<b;
export function inventory(pool,lo,hi,L,price){
  if(!band(lo,hi)||!positive(L)||!positive(price)||![0,1].includes(pool.baseIndex))return null;
  const sqrt=1.0001**(tickAtPrice(price,pool)/2);
  if(!positive(sqrt))return null;
  const amounts=amountsPerLiquidity(lo,hi,sqrt,pool.token0.decimals,pool.token1.decimals);
  const uni=L*amounts['amount'+pool.baseIndex],stable=L*amounts['amount'+(1-pool.baseIndex)];
  const usd=uni*price+stable;
  return [uni,stable,usd].every(valid)?{uni,stable,usd}:null;
}

export function candidatePositions(book,pool){
  if(!book?.wallets||book.version!==9)return [];
  return Object.values(book.positions||{}).filter(p=>p.status==='open'&&p.chain===pool.chain&&
    p.pool===pool.pool&&p.fee===pool.fee&&p.a0===pool.token0.address&&p.a1===pool.token1.address&&
    p.d0===pool.token0.decimals&&p.d1===pool.token1.decimals&&book.wallets.includes(p.wallet)&&
    band(p.lo,p.hi)&&positive(Number(p.liq))&&p.key===p.chain+':'+p.id);
}

export function compareRanges(pool,position,range,{now,history,market,hours,gas,swap}){
  if(!position||!range||!PERIODS.includes(hours)||!uniReadingStatus(pool,{now}).fees||!positive(pool.activeLiquidity)||
    !band(range.tickLower,range.tickUpper)||pool.pool!==position.pool||pool.chain!==position.chain)return null;
  const {lo,hi}=position,L=Number(position.liq);
  const current=inventory(pool,lo,hi,L,pool.price);
  if(!current||!positive(current.usd))return null;
  const capital=current.usd,inside=lo<=pool.tick&&pool.tick<hi;
  const remaining=pool.activeLiquidity-(inside?L:0);
  if(remaining<0)return null;
  const rate=uniEstimatedFeeRate(pool,history,{now});
  const project=(bounds,liquidity,dilution,existing)=>{
    const f=forecastUni(pool,market,{now,range:bounds,liquidity,capital,rate,dilution,hours,existing,replacing:position});
    if(!f?.expected)return null;
    const downside=inventory(pool,bounds.tickLower,bounds.tickUpper,liquidity,f.lowerPrice);
    return {fees:f.expected.fees,occupancy:f.timeInRange,low:downside?downside.usd-capital:null};
  };
  const keep=project({tickLower:lo,tickUpper:hi},L,1,true);
  const next=liquidityForCapital(capital,range.tickLower,range.tickUpper,pool);
  if(!keep||!next)return null;
  const same=lo===range.tickLower&&hi===range.tickUpper;
  // The measured per-unit rate includes the old position. Convert back to
  // pool fees first, then share those fees among the replacement and peers.
  const moved=same?{...keep}:project(range,next.liquidity,pool.activeLiquidity/(remaining+next.liquidity),false);
  if(!moved)return null;
  const costs=valid(gas)&&valid(swap)&&valid(gas+swap)?gas+swap:null;
  const extra=moved.fees-keep.fees,delta=costs===null?null:extra-costs;
  const prices=[priceAtTick(lo,pool),priceAtTick(hi,pool)].sort((a,b)=>a-b);
  return {keep,moved,capital,costs,delta,prices,same,extra,
    turnover:same?0:Math.abs(next['amount'+pool.baseIndex]-current.uni)*pool.price,
    payback:costs!==null&&extra>0?costs*hours/extra:null};
}
