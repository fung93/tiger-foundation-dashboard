// Calculator forecasts stay on this browser. They never condition a new
// estimate or enter LP Book. Compare only against independently settled LPs.
import {observationKey,poolKey,PERIODS} from './uni-forecast.mjs?v=236';

const DAY=86400;
export const STORAGE_KEY='tf_uni_predictions_v1',MAX_SAVED=100;
const positive=n=>Number.isFinite(n)&&n>0;
function valid(f){
  return f&&typeof f.key==='string'&&/^(?:base|bnb):0x[a-f0-9]{40}:\d+:0x[a-f0-9]{40}:\d+:0x[a-f0-9]{40}:\d+$/.test(f.key)
    &&[f.at,f.block].every(v=>Number.isSafeInteger(v)&&v>0)
    &&Number.isInteger(f.lo)&&Number.isInteger(f.hi)&&f.lo>=-887272&&f.hi<=887272&&f.lo<f.hi
    &&[f.capital,f.usd0,f.usd1,f.lowerPrice,f.upperPrice].every(positive)&&f.lowerPrice<f.upperPrice
    &&Number.isFinite(f.daily)&&f.daily>=0&&PERIODS.includes(f.hours??24);
}
export function savedPredictions(json,now){
  const list=JSON.parse(json||'[]');
  return Array.isArray(list)?list.filter(f=>valid(f)&&f.at<=now).sort((a,b)=>b.at-a.at).slice(0,MAX_SAVED):[];
}
export function capturePrediction(pool,result,at){
  if(!result?.forecast?.expected||pool.at>at||at-pool.at>8*3600)return null;
  const {tickLower:lo,tickUpper:hi,lowerPrice,upperPrice}=result.range;
  const f={key:poolKey(pool),at,block:pool.block,lo,hi,lowerPrice,upperPrice,capital:result.capitalUsd,
    usd0:pool.token0.usd,usd1:pool.token1.usd,daily:result.forecast.expected.daily,hours:result.forecast.hours??24};
  return valid(f)?f:null;
}

export function comparePredictions(saved,history){
  const matches=new Map();
  const sorted=[...saved].filter(valid).sort((a,b)=>b.at-a.at);
  // Earliest mint takes the latest eligible quote. One quote per position,
  // with 1% allowance for token dust and movement between quote and mint.
  for(const o of [...(history?.settled||[]),...(history?.open||[])].sort((a,b)=>a.openedAt-b.openedAt)){
    const key=observationKey(o);
    const f=sorted.find(x=>!matches.has(x)&&x.key===key&&x.lo===o.lo&&x.hi===o.hi&&x.block<o.block
      &&x.at<o.openedAt&&o.openedAt-x.at<=DAY&&Math.abs(o.capital-x.capital)<=.01*x.capital+1e-8);
    if(!f)continue;
    function score(at,fees){
      const days=(at-o.openedAt)/DAY,expected=f.daily*days,earned=fees.fees0*f.usd0+fees.fees1*f.usd1;
      return positive(days)&&[expected,earned].every(v=>Number.isFinite(v)&&v>=0)?{days,expected,earned}:null;
    }
    const first=o.mark?score(o.mark.at,o.mark):null,full=o.closedAt?score(o.closedAt,o):null;
    if(first||full)matches.set(f,{id:o.id,first,full});
  }
  return sorted.map(f=>({quote:f,match:matches.get(f)??null}));
}
