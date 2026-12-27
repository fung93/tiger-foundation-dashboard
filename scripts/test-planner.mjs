/* Local, deterministic checks. No network or saved ledger writes. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PERIODS,poolKey,forecastUni} from '../uni-forecast.mjs';
import {buildUniFeeHistory,uniDefaultInput,uniEstimate} from '../uni-core.mjs';
import {capturePrediction,savedPredictions} from '../uni-predictions.mjs';
import {candidatePositions,compareRanges,inventory} from '../planner-math.mjs';
import {earningsDays,mytDate,investmentReturn} from '../earnings-core.mjs';
import {priceAtTick} from '../strategy-core.mjs';

let checks=0;
const ok=(v,label)=>{assert.ok(v,label);checks++;};
const eq=(v,e,label)=>{assert.deepEqual(v,e,label);checks++;};
const near=(v,e,label)=>ok(Number.isFinite(v)&&Math.abs(v-e)<Math.max(1e-8,1e-10*Math.abs(e)),label+' · '+v+' vs '+e);
const read=name=>JSON.parse(readFileSync(new URL('../'+name+'.json',import.meta.url)));
const book=read('lpbook'),loans=read('morpho-history');
const market=read('uni-pool-history'),history=buildUniFeeHistory(book);
const pools=read('uni-pools').pools;
const p=read('scripts/fixtures/uni-apr-history').entries[0].pool;
const now=p.at,defaultInput=uniDefaultInput(p,'balanced'),period=3600;
eq(PERIODS,[1,3,6,12,24,168],'Supported forecast periods');
// Enough constant-price hourly samples for every duration, including seven days.
const rows=Array.from({length:265},(_,i)=>[now-(264-i)*period,p.block-264+i,p.tick,p.activeLiquidity]);
const constant={version:1,pools:{[poolKey(p)]:rows}};
let daily=null,quote=null;
for(const hours of PERIODS){
  const result=uniEstimate(p,defaultInput,{now,market:constant,hours}),f=result.forecast;
  eq(f.hours,hours,'Selected horizon');
  near(f.timeInRange,1,'Constant price in range');
  near(f.probability,1,'No exits');
  near(f.lowerPrice,p.price,'No downside move');
  daily??=f.expected.daily;
  near(f.expected.fees,daily*hours/24,'Fees scale with duration');
  const outside=uniEstimate(p,{...defaultInput,lowerPrice:p.price*1.3,upperPrice:p.price*1.5},{now,market:constant,hours});
  near(outside.forecast.probability,0,'No entries');
  near(outside.forecast.expected.fees,0,'No fees outside the range');
  quote=capturePrediction(p,result,now);
  eq(quote.hours,hours,'Browser quote retains duration');
}
const legacy={...quote};delete legacy.hours;
eq(savedPredictions(JSON.stringify([quote,legacy,{...quote,hours:2}]),now).length,2,'Legacy daily quotes and allowed durations only');
const base={now,range:{tickLower:p.tick-100,tickUpper:p.tick+100},liquidity:10,capital:100,rate:{perLiquidityDay:1},dilution:1};
eq(forecastUni(p,constant,{...base,hours:72}),null,'Invalid horizon');
eq(forecastUni(p,{version:1,pools:{[poolKey(p)]:rows.filter((_,i)=>i%4===0)}},{...base,hours:1}).days,0,'One hour paths never cross four hour gaps');
eq(forecastUni(p,{version:1,pools:{[poolKey(p)]:rows.slice(-3)}},{...base,hours:1}).expected,undefined,'Sparse readings do not get probabilities');
eq(forecastUni(p,constant,{...base,now:now+86401}),null,'Old samples expire');
const position={id:'99',key:'base:99',chain:p.chain,lo:p.tick-2400,hi:p.tick+2200,liq:String(Math.floor(p.activeLiquidity/100)),pool:p.pool,
  fee:p.fee,a0:p.token0.address,a1:p.token1.address,d0:p.token0.decimals,d1:p.token1.decimals,wallet:book.wallets[0],status:'open',opened_ts:now-3600};
const fixture={version:9,wallets:book.wallets,positions:{[position.key]:position}};
eq(candidatePositions(fixture,p).length,1,'Only an open matching NFT');
eq(candidatePositions(fixture,{...p,fee:100}),[],'Wrong fee tier');
eq(candidatePositions({...fixture,wallets:[]},p),[],'Wrong owner');
const opts={market:constant,now,hours:24,gas:.25,swap:.5};
const unchanged=compareRanges(p,position,{tickLower:position.lo,tickUpper:position.hi},opts);
near(unchanged.extra,0,'Same range earns the same fees');
near(unchanged.delta,-.75,'Do not ignore costs on an unnecessary move');
eq(unchanged.payback,null,'No payback when incremental income is zero');
eq(unchanged.turnover,0,'Same range needs no swap');
const narrow={tickLower:p.tick-550,tickUpper:p.tick+550};
const moved=compareRanges(p,position,narrow,opts);
ok(moved.extra>0,'More fee share at constant price');
near(moved.delta,moved.extra-.75,'Both costs included exactly once');
near(moved.payback,.75*24/moved.extra,'Payback in hours');
near(moved.moved.low,0,'Equal starting capital at spot');
eq(compareRanges(p,position,narrow,{...opts,swap:undefined}).delta,null,'Unspecified costs are unknown');
eq(compareRanges(p,position,narrow,{...opts,gas:-1}).payback,null,'No negative costs');
eq(compareRanges(p,position,narrow,{...opts,now:now+9*3600}),null,'Stale pool cannot support a comparison');
eq(compareRanges(p,{...position,liq:2*p.activeLiquidity},narrow,opts),null,'Impossible active liquidity');
ok(compareRanges(p,{...position,liq:p.activeLiquidity},narrow,opts)?.moved,'A sole LP can move');
const stats=[];
for(const pool of pools){
  const at=pool.at;
  for(const hours of PERIODS){
    const result=uniEstimate(pool,uniDefaultInput(pool,'balanced'),{now:at,history,market,hours}),f=result.forecast;
    if(!f?.expected)continue;
    ok(f.probability>=0&&f.probability<=1&&f.timeInRange>=0&&f.timeInRange<=1&&f.days>=3,'Replay coverage bounds');
    ok(f.conservative.fees<=f.expected.fees&&f.expected.fees<=f.optimistic.fees,'Ordered scenarios');
    near(f.expected.fees,f.expected.daily*hours/24,'Horizon fee amount');
    stats.push([pool.chain,pool.fee,hours,f.days]);
    for(const current of candidatePositions(book,pool)){
      const comp=compareRanges(pool,current,result.range,{now:at,history,market,hours,gas:0,swap:0});
      if(comp)near(comp.delta,comp.moved.fees-comp.keep.fees,'Matched personal position uses like-for-like fees');
    }
  }
}
for(const pool of pools){
  const lo=pool.tick-800,hi=pool.tick+1000,L=pool.activeLiquidity*.01;
  const below=inventory(pool,lo,hi,L,pool.price/2),above=inventory(pool,lo,hi,L,pool.price*2);
  near(below.stable,0,'Below range holds UNI only');
  near(above.uni,0,'Above range holds stable only');
  near(above.usd,inventory(pool,lo,hi,L,pool.price*3).usd,'LP upside caps at the upper edge');
  const atEdge=priceAtTick(pool.baseIndex===1?lo:hi,pool);
  near(inventory(pool,lo,hi,L,atEdge).usd,above.stable,'At the high price edge either token order is stable');
}
const midnight=Date.parse('2026-12-25T16:00:00Z')/1000;
eq(mytDate(midnight-1),'2026-12-25','Last second on MYT day');
eq(mytDate(midnight),'2026-12-26','MYT midnight');
const snapshots=values=>({data:values.map(([i,total_usd,vault_usd])=>({
  timestamp:new Date((midnight+i*86400)*1000).toISOString(),total_usd,vault_usd}))});
const days=earningsDays(null,null,snapshots([[0,100,50],[1,125,50],[2,150,25],[4,100,20],[5,100,null]]));
const d=days.get('2026-12-27');
eq(d.change,25,'Portfolio includes the vault');
eq(investmentReturn(d,{}),null,'No inference about external deposits');
eq(investmentReturn(d,{[d.flowKey]:10}),{gain:15,rate:.1},'Exclude deposits');
near(investmentReturn(d,{[d.flowKey]:-10}).gain,35,'Add back withdrawals');
eq(days.get('2026-12-28').change,0,'Transfer to or from the vault is neutral');
eq(days.get('2026-12-30').change,undefined,'Missing day');
eq(days.get('2026-12-31').change,undefined,'Missing vault');
const sample=(ts,debt,supply,shares='1000000')=>({ts,markets:[{id:'m',loan_token:'A',loan_decimals:0,loan_usd:2,raw:{
  debt:String(debt),borrow_shares:shares,supply_shares:shares,total_supply_assets:String(supply),total_supply_shares:'0'}}]});
const first=sample(midnight,10,30),last=sample(midnight+86400,12,34);
const mday=(a,b)=>earningsDays(null,{markets:[{id:'m'}],samples:[a,b]},null).get(mytDate(b.ts));
near(mday(first,last).supplyUsd,8,'Lender interest at end price');
near(mday(first,last).borrowUsd,4,'Borrower interest at end price');
eq(mday(first,sample(last.ts,100,30,'2000000')).borrowUsd,null,'Borrowing is not interest');
eq(mday(first,sample(last.ts+86400,100,30)).borrowUsd,null,'Do not bridge interest gaps');
delete first.markets[0].raw.supply_shares;
eq(mday(first,last).supplyUsd,null,'No invented historical lending interest');
const proof={version:9,positions:{x:{key:'x',t0:'A',t1:'B',status:'closed',opened_ts:midnight-86400,closed_ts:last.ts,
  frozen:{fee_tokens:{A:5},pnl_usd:-11},claims:[{ts:last.ts,usd:4}]}},fee_series:[
    {ts:first.ts,pp:{x:-5},pos:{x:{A:3}}},{ts:last.ts,pp:{},pos:{}}]};
const paid=earningsDays(proof,null,null).get('2026-12-27');
eq(paid.accrued,{A:2},'Only the increase in cumulative fees at close');
eq(paid.paid,4,'Claim is separate from accrual');
eq(paid.open,0,'Closed position leaves the open book');
eq(paid.realized,-11,'Only principal P&L at close');
proof.fee_series[0].pp={};
eq(earningsDays(proof,null,null).get('2026-12-26').open,null,'Missing mark cannot look like zero');
const archive=earningsDays(book,loans,read('history'));
console.log('LP Guide and earnings calendar: '+checks+' assertions passed. '+stats.length+' pool/period replays and '+archive.size+' MYT dates.');
