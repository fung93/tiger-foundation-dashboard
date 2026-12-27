/* Local, deterministic checks. No network or saved ledger writes. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PERIODS,poolKey,forecastUni} from '../uni-forecast.mjs';
import {buildUniFeeHistory,uniDefaultInput,uniEstimate} from '../uni-core.mjs';
import {capturePrediction,savedPredictions} from '../uni-predictions.mjs';
import {candidatePositions,compareRanges,inventory} from '../planner-math.mjs';
import {earningsDays,mytDate,recordCalendarDay} from '../earnings-core.mjs';
import {priceAtTick} from '../strategy-core.mjs';

let checks=0;
const ok=(v,label)=>{assert.ok(v,label);checks++;};
const eq=(v,e,label)=>{assert.deepEqual(v,e,label);checks++;};
const near=(v,e,label)=>ok(Number.isFinite(v)&&Math.abs(v-e)<Math.max(1e-8,1e-10*Math.abs(e)),label+' · '+v+' vs '+e);
const read=name=>JSON.parse(readFileSync(new URL('../'+name+'.json',import.meta.url)));
const book=read('lpbook');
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
const portfolio={},tsFor=i=>new Date(1000*(midnight+i*86400)).toISOString();
const addDay=(i,wallet,total,liquid=15,vaultTotal=50,age=0)=>recordCalendarDay(portfolio,{
  last_updated:tsFor(i),onchain_usd:wallet,total_usd:total,
  vault:{at:tsFor(i-age),complete:true,wallet_usd:liquid,total_usd:vaultTotal}});
addDay(0,25,100);addDay(1,28,100);addDay(1.1,30,100);addDay(1.05,27,99);
addDay(2,50,110);addDay(3,0,33,0,50,1);addDay(4,10,100);
const proofs={version:9,started:{ts:midnight},runs:[{ts:midnight+5*86400}],positions:{
  k:{chain:'katana',claims:[{ts:midnight,usd:100}],trading_claims:[{ts:midnight,usd:1}]},
  b:{chain:'base',claims:[{ts:midnight+86400,usd:5},{ts:midnight+2*86400,usd:null}]}}};
const fees={tz:'UTC+8',lp_fees:{days:{'2026-12-26':{katana:1,arc:2},'2026-12-27':{robinhood:2}}}};
const days=earningsDays(proofs,fees,portfolio);
eq(days.get('2026-12-26').paid,3,'Separate Arc fees without duplicated Katana fees or incentives');
const d=days.get('2026-12-27');
eq(d.wallet,5,'Daily wallet change from the last complete pair');
eq(d.defi,-5,'Offsetting DeFi movement includes the vault');
eq(d.change,0,'Collection from DeFi into wallet cannot inflate value');
eq(d.paid,7,'Include older chain receipts when LP Book has no entry');
eq(days.get('2026-12-28').change,10,'Net portfolio change');
eq(days.get('2026-12-28').wallet,20,'Compare to the prior balance, never to a prior delta');
eq(days.get('2026-12-28').defi,-10,'A decline is signed');
eq(days.get('2026-12-26').wallet,undefined,'First day has no baseline');
eq(days.get('2026-12-30').defi,undefined,'No position delta across a gap');
eq(portfolio.calendar['2026-12-27'].wallet,45,'Saved balances remain unchanged');
const reduced={};
for(const [n,w,d] of [[0,7.77,15.11],[1,5.74,16.11],[2,5.74,16.11]]){
  recordCalendarDay(reduced,{last_updated:tsFor(n),onchain_usd:w,total_usd:w+d,
    vault:{at:tsFor(n),complete:true,wallet_usd:0,total_usd:0}});
}
const decline=earningsDays(null,null,reduced);
eq(decline.get('2026-12-27').wallet,-2.03,'A wallet loss is negative');
eq(decline.get('2026-12-27').defi,1,'A position gain is positive');
eq(decline.get('2026-12-27').change,-1.03,'Daily amounts add up to the cent');
eq(decline.get('2026-12-28').wallet,0,'No movement is a real zero');
eq(days.get('2026-12-28').paid,null,'Unpriced collection');
eq(days.get('2026-12-29'),undefined,'Stale vault reading');
eq(days.get('2026-12-30').change,undefined,'Never bridge a missing day');
eq(days.get('2026-12-30').paid,0,'No fees in a covered day');
eq(earningsDays(null,null,portfolio).get('2026-12-27').paid,undefined,'Unavailable receipt history');
const saved=read('history'),archive=earningsDays(book,read('claims'),saved);
ok(archive.size>0,'Rebuilt calendar has recorded dates');
for(const [date,s] of Object.entries(saved.calendar)){
  const prior=saved.calendar[new Date(Date.parse(date+'T00:00:00Z')-86400000).toISOString().slice(0,10)];
  if(!prior)continue;
  const day=archive.get(date);
  for(const field of ['wallet','defi']){
    eq(Math.round(day[field]*100),Math.round(s[field]*100)-Math.round(prior[field]*100),date+' '+field+' change in cents');
  }
  eq(Math.round(day.change*100),Math.round((s.wallet+s.defi)*100)-Math.round((prior.wallet+prior.defi)*100),date+' total in cents');
}
console.log('LP Guide and earnings calendar: '+checks+' assertions passed. '+stats.length+' pool/period replays and '+archive.size+' MYT dates.');
