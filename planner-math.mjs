/* Pure read-only scenarios. Inputs are verified snapshots or explicit assumptions. */
import {amountsPerLiquidity,tickAtPrice} from './strategy-core.mjs';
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
