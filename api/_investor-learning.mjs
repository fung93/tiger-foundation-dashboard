// Private evidence, independent of paid calls. Never infer trade execution
// from a chat or a simulated position. Only quotes saved before entry qualify.
import {autoFresh,autoHash} from './_agent-auto-state.mjs';
import {verifiedCloses} from './_agent-lp-replay.mjs';
import {validateUniStrategy} from '../uni-strategy-core.mjs';
import {openPaper} from './_agent-paper.mjs';
import {freshVkatHoldings} from '../vkat-core.mjs';

export const JOURNAL='investor:journal';
const DAY=86400000,MYT=28800000,finite=Number.isFinite;
const sum=(rows,key)=>rows.reduce((s,x)=>s+x[key],0);
const round=n=>finite(n)?Number(n.toFixed(2)):null;
const label=s=>typeof s==='string'&&/^[A-Za-z0-9 .+/_-]{1,45}$/.test(s)&&!s.includes('0x')?s:'LP';
const newest=(a,b)=>b.at-a.at;
const date=at=>Math.floor((at+MYT)/DAY);
const validTime=(n,now)=>Number.isSafeInteger(n)&&n>0&&n*1000<=now;

// Debt value grows with interest even if nobody borrowed. Compare shares only.
export function debtObservations(old,lending,revision,now){
  const baseline=old?.revision===revision?{...old.baseline}:{},events=[...(old?.events||[])];
  for(const m of lending?.markets||[]){
    const shares=m.raw?.borrow_shares,at=Date.parse(m.ts),name=label(m.key);
    if(m.status!=='fresh'||!autoFresh(m.ts,now)||typeof shares!=='string'||!/^\d{1,160}$/.test(shares))continue;
    const prev=baseline[name];
    if(prev&&prev.at>=at)continue;
    if(prev&&BigInt(prev.shares)!==BigInt(shares))
      events.push({at,name,kind:BigInt(shares)>BigInt(prev.shares)?'debtUp':'debtDown'});
    baseline[name]={at,shares};
  }
  return {revision,baseline,events:events.sort(newest).slice(0,100)};
}

function decisions(book,uni,now){
  const actions=[],positions=Object.values(book?.positions||{}).filter(p=>(p?.pool||p?.pool_id)&&p.wallet&&
    typeof p.chain==='string'&&typeof p.pair==='string'&&validTime(p.opened_ts,now)&&['open','closed'].includes(p.status));
  for(const p of positions){
    const name=label(p.chain)+' · '+label(p.pair);
    const add=(kind,ts,usd)=>{
      if(validTime(ts,now)&&ts>=p.opened_ts)actions.push({name,kind,at:ts*1000,usd:round(usd)});
    };
    if(!p.at_start)add('open',p.opened_ts,p.deposits?.[0]?.usd);
    for(const d of (p.deposits||[]).slice(1))add('add',d.ts,d.usd);
    for(const d of p.withdrawals||[])if(d.ts!==p.closed_ts)add('remove',d.ts,d.usd);
    if(p.status==='closed')add('close',p.closed_ts,p.out_usd);
    // A nearby close and reopen is a possible reset, never proof of intent.
    if(positions.some(q=>q!==p&&q.status==='closed'&&q.chain===p.chain&&(q.pool||q.pool_id)===(p.pool||p.pool_id)&&q.wallet===p.wallet&&
      q.closed_ts<=p.opened_ts&&p.opened_ts-q.closed_ts<=3600&&[q.lo,q.hi,p.lo,p.hi].every(Number.isInteger)&&
      (q.lo!==p.lo||q.hi!==p.hi)))add('reset',p.opened_ts);
  }
  const gas=new Map();
  let trades=null;
  try{
    validateUniStrategy(uni);
    // Whole identified transactions only. Never split a shared receipt or
    // convert historical native gas using a present-day price.
    for(const e of uni.events){
      const ids=[...new Set(e.lp.map(x=>x.id))];
      if(ids.length!==1||e.trade||!validTime(e.ts,now)||!/^\d{1,50}$/.test(e.gas?.raw)||
        e.gas.token!==(e.chain==='base'?'ETH':'BNB')||BigInt(e.gas.raw)<=0n)continue;
      const key=e.chain+':'+ids[0];
      const item=gas.get(key)||{raw:0n,token:e.gas.token,count:0};
      item.raw+=BigInt(e.gas.raw);item.count++;gas.set(key,item);
    }
    trades=uni.events.filter(e=>e.trade?.verified&&validTime(e.ts,now)).map(e=>({
      name:label(e.chain)+' · UNI',at:e.ts*1000,kind:e.trade.side,usd:round(e.trade.usd)}));
  }catch{/* Never learn a trade from a partial receipt. */}
  return {gas,lp:positions.length?actions.sort(newest).slice(0,350):null,trades:trades?.sort(newest).slice(0,150)};
}

function outcome({row,key,start,end,capital,net,income,edge},book,ideas){
  const p=book?.positions?.[row.chain+':'+row.id];
  const matches=p&&p.status==='closed'&&p.wallet===row.wallet_address&&(p.pool||p.pool_id)===row.pool&&
    p.opened_ts*1000===start&&p.closed_ts*1000===end;
  const range=matches?p.range:null;
  const inside=range?.all_s>0&&range.in_s>=0&&finite(range.in_s)&&range.in_s<=range.all_s&&
    Math.abs(range.all_s-(end-start)/1000)<=Math.max(10,(end-start)/100000)?round(100*range.in_s/range.all_s):null;
  const flat=matches&&!p.at_start&&p.deposits?.length===1&&p.withdrawals?.length===1&&p.withdrawals[0].ts===p.closed_ts;
  const actual=flat&&end-start>=3600000?round(income/capital*36500*DAY/(end-start)):null;
  const pool=autoHash(key),idea=matches&&ideas.find(i=>i.pool===pool&&i.at<start&&start-i.at<=DAY&&i.lo===p.lo&&i.hi===p.hi);
  // A campaign reward estimate is not an estimate of all booked income.
  const estimate=idea?.kind==='fees'&&actual!==null&&!Object.keys(p.merkl||{}).length?idea.apr:null;
  return {ref:autoHash([row.chain,row.contract,row.wallet_address,row.id]),pool,name:label(row.chain)+' · '+label(row.pair),
    at:end,net,income,edge,il:round(row.comparison.il_usd),inside,actual,estimate,
    matched:!!idea,error:estimate!=null?round(actual-estimate):null};
}
function stats(rows){
  const measured=rows.filter(x=>finite(x.error)),ranges=rows.filter(x=>finite(x.inside)),il=rows.filter(x=>finite(x.il));
  return {count:rows.length,beat:rows.filter(x=>x.edge>0).length,net:round(sum(rows,'net')),income:round(sum(rows,'income')),
    edge:round(sum(rows,'edge')),il:il.length===rows.length&&il.length?round(sum(il,'il')):null,
    ranged:ranges.length,inside:round(sum(ranges,'inside')/ranges.length),matched:rows.filter(x=>x.matched).length,
    measured:measured.length,error:round(sum(measured,'error')/measured.length)};
}
function weeklyReview(closes,actions,at,records){
  // Monday 00:00 MYT. Never use a future close to explain an earlier week.
  const until=(date(at)-(date(at)+3)%7)*DAY-MYT;
  const during=(list,week)=>list.filter(x=>x.at>=until-week*7*DAY&&x.at<until-(week-1)*7*DAY);
  const current=during(closes,1),previous=during(closes,2),changes=during(actions,1);
  const counts=list=>Object.fromEntries(['open','reset','add','remove','buy','sell','debtUp','debtDown','avUp','avDown']
    .map(key=>[key,list.filter(x=>x.kind===key).length]));
  const sample=closes.filter(x=>x.at<until).slice(0,30);
  const rated=sample.filter(x=>finite(x.inside));
  const independent=xs=>new Set(xs.map(x=>date(x.at))).size>=3;
  const caution=independent(sample)&&sum(sample,'edge')<0;
  const wider=independent(rated)&&stats(rated).inside<80;
  const forecasts=sample.filter(x=>finite(x.error));
  const overestimated=independent(forecasts)&&sum(forecasts,'error')<0;
  const marks=during(records,1);
  return {until,current:stats(current),previous:stats(previous),actions:counts(changes),priorActions:counts(during(actions,2)),
    sample:sample.length,caution,wider,overestimated,paperChecks:marks.length,
    paperMisses:marks.filter(m=>m.behind).length};
}

export function updateJournal({prior={},snapshot,book,uni,holdings,debt,now,revision,turns=[],studies=[],completed=[]}){
  const {lp,trades,gas}=decisions(book,uni,now);
  const ideas=[...studies.map(x=>x.forecast),...(prior.ideas||[])].sort(newest).slice(0,400);
  const outcomes=verifiedCloses(snapshot?.tracking?.closed||[],now).map(r=>{
    const result=outcome(r,book,ideas),cost=gas.get(r.row.chain+':'+r.row.id);
    if(cost)result.identifiedGas={token:cost.token,amount:Number(cost.raw)/1e18,transactions:cost.count};
    return result;
  });
  const closed=new Map((prior.closes||[]).map(r=>[r.ref,r]));
  for(const row of outcomes){
    const prev=closed.get(row.ref);
    if(prev){
      if(!book||prev.matched&&!row.matched)continue;
      if(!trades&&prev.identifiedGas)row.identifiedGas=prev.identifiedGas;
    }
    closed.set(row.ref,row);
  }
  const closes=[...closed.values()].sort(newest).slice(0,350);
  const av=[...(prior.av||[])];
  let balance=prior.revision===revision?prior.balance:null;
  if(freshVkatHoldings(holdings,now)){
    const amount=holdings.holdings.avkat.amount,at=holdings.head_ts*1000;
    if(balance&&at>balance.at&&Math.abs(amount-balance.amount)>1e-8)
      av.unshift({kind:amount>balance.amount?'avUp':'avDown',at,name:'avKAT',amount:round(Math.abs(amount-balance.amount))});
    if(!balance||balance.at<at)balance={at,amount};
  }
  const state={revision,closes,ideas,lp:lp||prior.lp||[],trades:trades||prior.trades||[],balance,av:av.slice(0,50)};
  const actions=[...state.lp,...state.trades,...state.av,...(debt?.events||[])].sort(newest);
  const marks=completed.filter(r=>r.days===7&&!r.missed&&r.coverage>=.8).map(r=>({at:r.at,behind:r.alternatives[0]?.scenario<0}));
  state.marks=[...marks,...(prior.marks||[])].filter(m=>m.at>now-15*DAY).slice(0,200);
  const weekly=weeklyReview(closes,actions,now,state.marks);
  const recent=actions.slice(0,10).map(action=>{
    const subjects=action.name.toUpperCase().split(/[^A-Z0-9]+/).slice(1).filter(x=>x.length>=3);
    if(action.name==='avKAT')subjects.push('AVKAT');
    const chat=turns.findLast(t=>t.mode==='personal'&&!t.forgotten&&t.status==='answered'&&t.at<action.at&&action.at-t.at<7*DAY&&
      subjects.some(s=>t.question.toUpperCase().split(/[^A-Z0-9]+/).includes(s)));
    return {...action,discussedAt:chat?.at||null};
  });
  const view={asOf:now,weekly,totals:stats(closes),recent,missing:[...(!lp?['LP Book']:[]),...(!trades?['UNI']:[]),
    ...(!freshVkatHoldings(holdings,now)?['avKAT']:[])],
    last:closes.slice(0,6).map(({pool,ref,...row})=>row)};
  return {state,view};
}
// The chat lease owns the queue. The analyst incorporates each id exactly
// once under its own lease. No lock is held waiting for another model call.
export function queueStudy(queue,{row,quote,policyVersion},{id,at}){
  if(!quote||quote.observed>at+30000||at-quote.observed>=90000||row.end&&row.end<=at)return null;
  const kept=(queue||[]).filter(item=>item.at>at-7*DAY);
  const today=kept.filter(item=>date(item.at)===date(at));
  if(today.length>=2||today.some(item=>item.idea.key===row.key))return null;
  const idea=openPaper(row,quote,{id,policyVersion,ai:{status:'reviewed'}});
  const draft={ideas:[]};
  recordStudy(draft,row,at);
  return [{id,at,idea,forecast:draft.ideas[0]},...kept];
}
export function mergeStudies(old,queue,version,now){
  const state=structuredClone(old||{active:[],results:{},recent:[],lessons:{}});
  const studies=(queue||[]).filter(x=>x.idea.policyVersion===version&&x.at<=now&&x.at>now-7*DAY&&
    !state.imported?.includes(x.id)&&!state.active.some(y=>y.key===x.idea.key&&y.at===x.idea.at));
  for(const x of studies)state.active.push(x.idea);
  state.imported=[...studies.map(x=>x.id),...(state.imported||[])].slice(0,32);
  return {state,studies};
}
export function recordStudy(state,row,at){
  const band=row.options[0];
  state.ideas.unshift({pool:autoHash(row.key),at,kind:row.kind,lo:band.low,hi:band.high,apr:round(band.daily*36.5)});
  state.ideas.length=Math.min(400,state.ideas.length);
}
