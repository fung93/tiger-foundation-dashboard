/* Authenticated dashboard and scheduled observations share one read-only
   analyst, one private journal and one paid allowance. */
import {loadAgentContext,readAgentJSON} from './_agent-context.mjs';
import {automaticInputs,automationEnabled,autoPaused,autoHash} from './_agent-auto-state.mjs';
import {httpError,getAgentOrigin} from './_agent-http.mjs';
import {mytDayAndTime} from './_agent-notifications.mjs';
import {buildUniFeeHistory} from '../uni-fee-model.mjs';
import {readAgentState} from './_agent-store.mjs';
import {trackedIdentity} from './_agent-auto-analysis.mjs';
import {marketKey} from './_agent-lp-replay.mjs';
import {screen} from './_agent-opportunities.mjs';
import {openAIReview,connected,meterKey,budgetView} from './_agent-openai.mjs';
import {updatePapers,openPaper,learnedOrder} from './_agent-paper.mjs';

const SLOT=4*3600000,ACTIVE='analyst:papers',LATEST='analyst:latest';
const enabled=env=>env.AGENT_ANALYST_ENABLED==='true'&&env.AGENT_INVESTMENT_ENABLED!=='false'&&
  env.AGENT_STRATEGY_ENABLED!=='false'&&automationEnabled(env);
const paused=(input,now)=>!input.controls.enabled||autoPaused(input.settings,now);
const current=(report,input,now)=>report&&report.policyVersion===input.policy.version&&
  report.revision===input.controls.revision&&now<report.validUntil&&now>=report.at-30000&&!paused(input,now);

export async function analystStatus(store,env,now=Date.now()){
  const input=await automaticInputs(store,[LATEST,meterKey(now)]);
  const latest=input.raw[LATEST],available=enabled(env);
  return {enabled:available,paused:paused(input,now),configured:connected(env),budget:budgetView(input.raw[meterKey(now)]),
    latest:latest?{...latest,current:!!(available&&current(latest,input,now))}:null};
}
export function briefLine(report,now){
  if(!report||now>=report.validUntil)return '';
  if(report.risk.gate==='debt')return 'Review loan risk first. A loan crosses your limit now or under a 15% collateral shock.';
  const pick=report.picks[report.index];
  if(!pick)return '';
  return 'Paper study · '+pick.chain+' '+pick.pair+' · '+pick.lower.toPrecision(5)+'–'+pick.upper.toPrecision(5)+
    '. Conditional gross income $'+pick.daily.toFixed(2)+'/day per $1,000 in range. Check costs and current prices in Agent.';
}
function viewRow(row){
  const {chain,pair,kind,fee,price,tilt,prior,widened,end}=row;
  const {lower,upper,daily,week,downside,width}=row.options[0];
  return {chain,pair,kind,fee,price,lower,upper,daily,week,downside,width,tilt,prior,widened,end};
}
export async function runAnalyst({env,store,context,focus='balanced',manual=false,loadContext=loadAgentContext,
  fetcher=fetch,clock=Date.now,revision}){
  if(!enabled(env))return {status:'disabled'};
  const started=clock(),slot=Math.floor(started/SLOT),{day,time}=mytDayAndTime(started);
  const lease=await store.lock('analyst',55);
  if(!lease)return {status:'busy'};
  try{
    const input=await automaticInputs(store,[ACTIVE,'analyst:schedule']);
    if(paused(input,started)||revision!==undefined&&input.controls.revision!==revision)return {status:'paused'};
    const {policy,settings}=input,prior=input.raw['analyst:schedule'];
    const daily=day!==prior?.daily&&time>=settings.dailyTime;
    const weekly=daily&&new Date(day+'T00:00Z').getUTCDay()===1;
    if(!manual&&prior?.slot===slot&&!daily)return {status:'not_due'};
    if(!manual&&prior?.retryAfter>started)return {status:'not_due'};
    if(manual){
      if(await store.increment('analyst:manual:minute',60)>2||await store.increment('analyst:manual:'+day,172800)>4)
        throw httpError(429,'Manual analysis is limited to four reviews per Malaysian day. Scheduled reviews continue.');
    }else focus=weekly?'weekly':daily?'daily':'balanced';
    const origin=getAgentOrigin(env);
    const loadChain=chain=>readAgentJSON(origin+'/api/uni?chain='+chain,{fetcher,timeoutMs:12000}).catch(()=>null);
    const reuse=context&&started-Date.parse(context.asOf)<45000;
    const readArchive=file=>readAgentJSON(origin+'/'+file,{fetcher,timeoutMs:5000}).catch(()=>null);
    const [snapshot,base,bnb,historyData,market]=await Promise.all([reuse?context:loadContext({origin,fetcher,now:clock,
      timeoutMs:12000,needs:['strategy'],tracking:true}),loadChain('base'),loadChain('bnb'),
      readArchive('lpbook.json').then(buildUniFeeHistory).catch(()=>null),readArchive('uni-pool-history.json')]);
    const now=clock();
    const data=screen({context:snapshot,uni:[base,bnb],calibration:{history:historyData,market},policy,settings,now});
    const watched=(snapshot.tracking?.positions||[]).filter(p=>p.pool&&trackedIdentity(p));
    const feedbackKeys=watched.map(p=>'automation:feedback:'+autoHash([trackedIdentity(p),policy.version]));
    if(feedbackKeys.length){
      const feedback=await readAgentState(store,feedbackKeys);
      const rejected=new Set(watched.filter((p,i)=>{
        const reply=feedback[feedbackKeys[i]];
        return reply?.policyVersion===policy.version&&['rejected','invalidated'].includes(reply.state);
      }).map(p=>marketKey(p.chain,p.pool)));
      data.shortlist=data.shortlist.filter(r=>!rejected.has(r.key));
    }
    const old=input.raw[ACTIVE];
    const {state,completed}=updatePapers(old,data.quotes,now,policy.version);
    if(old?.policyVersion!==policy.version)state.lessons={};
    state.policyVersion=policy.version;
    if(env.AGENT_LEARNING_ENABLED!=='false')learnedOrder(data.shortlist,state.lessons);
    // The default screen remains visible even when the model is offline.
    // Focus changes the order of comparable studies, never the risk controls.
    if(focus==='risk')data.shortlist.sort((a,b)=>b.options[0].downside-a.options[0].downside);
    if(focus==='income')data.shortlist.sort((a,b)=>b.options[0].week-a.options[0].week);
    if(focus==='learning')data.shortlist.sort((a,b)=>b.prior-a.prior);
    const id=autoHash([slot,manual?Math.floor(started/60000):focus,policy.version,input.controls.revision,manual?focus:null]);
    // The owner may have paused during the slow source reads. Check again
    // before reserving any credit. The commit below also fences late replies.
    if(revision!==undefined){
      const controls=await store.get('automation:controls');
      if(!controls?.enabled||controls.revision!==revision)return {status:'superseded'};
    }
    const ai=await openAIReview({env,store,screen:data,focus,lessons:state.lessons,now,fetcher,requestId:id});
    if(ai.status==='duplicate')return {status:'duplicate'};
    const at=clock();
    const owner=await store.lock('owner',15);
    if(!owner)return {status:'busy'};
    try{
      const latest=await automaticInputs(store);
      if(paused(latest,at)||latest.controls.revision!==input.controls.revision||
         policy.version!==latest.policy.version||JSON.stringify(latest.settings)!==JSON.stringify(settings))return {status:'superseded'};
      const {groups,...history}=data.history;
      const picks=data.shortlist.map(viewRow);
      const verifiedTimes=[snapshot.lp?.ts,snapshot.lending?.ts,...(snapshot.lending?.markets||[]).map(m=>m.ts)]
        .map(t=>Date.parse(t)).filter(Number.isFinite);
      const validUntil=Math.min(Math.min(now,...verifiedTimes,...data.shortlist.map(r=>r.observed))+90000,
        ...data.shortlist.filter(r=>r.end).map(r=>r.end));
      const index=!['clear','debt'].includes(data.risk.gate)||validUntil<=at||!picks.length?-1:
        ai.status==='reviewed'?ai.index:0;
      const report={id,at,validUntil,focus,index,picks,risk:data.risk,history,ai,revision:input.controls.revision,
        policyVersion:policy.version,screened:data.screened,sources:data.sources,omitted:snapshot.tracking?.closedOmitted===true};
      const entries=[];
      if(!manual&&!['incomplete','policy'].includes(data.risk.gate)){
        if(daily)entries.push({key:'analyst:day:'+day,value:report,immutable:true});
        if(weekly)entries.push({key:'analyst:week:'+day,value:report,immutable:true});
      }
      if(index>=0&&env.AGENT_LEARNING_ENABLED!=='false'){
        const row=data.shortlist[index];
        const idea=openPaper(row,data.quotes[row.key],report);
        // Same initial quote and policy cannot produce multiple lessons.
        if(!state.active.some(p=>p.key===idea.key&&p.policyVersion===policy.version&&p.at===idea.at)){
          state.active.push(idea);
          entries.push({key:'analyst:original:'+id,value:{...report,idea},immutable:true});
        }
      }
      const retry=data.risk.gate==='incomplete'||ai.status==='data_needed'&&data.risk.gate==='clear';
      if(!manual)entries.push({key:'analyst:schedule',value:retry?{...prior,retryAfter:at+1200000}:
        {slot,daily:daily?day:prior?.daily||null}});
      if(completed.length)entries.push({key:'analyst:marks:'+at+':'+id,value:completed,immutable:true});
      report.performance={active:state.active.length,reviewed:state.reviewed||{},results:state.results,recent:state.recent.slice(0,4)};
      entries.push({key:ACTIVE,value:state},{key:LATEST,value:report});
      await owner.commit(entries,{alsoOwned:[lease]});
      return {status:'ready',report};
    }finally{await owner.release();}
  }finally{await lease.release();}
}

export async function analystAction(body,options){
  const {store,env}=options;
  if(body.action==='analystReview'){
    if(Object.keys(body).some(k=>!['action','focus'].includes(k))||
      !['balanced','risk','income','learning'].includes(body.focus))throw httpError(400,'Choose a review focus.');
    const result=await runAnalyst({...options,manual:true,focus:body.focus});
    if(['duplicate','busy','superseded'].includes(result.status))
      throw httpError(409,'Another review is in progress or this minute has already been checked. Refresh shortly.');
  }
  return {analyst:await analystStatus(store,env)};
}
