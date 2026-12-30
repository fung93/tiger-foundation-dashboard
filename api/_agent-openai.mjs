/* The automatic LP selector accepts only anonymous comparisons. Signed-in
   questions share the meter but use their own data boundary in _investor-chat. */
import {mytDayAndTime} from './_agent-notifications.mjs';

export const MODEL='gpt-4.1-mini',RESERVE_CENTS=2,MONTHLY_CENTS=1000;
const MAX_CALLS=MONTHLY_CENTS/RESERVE_CENTS;
export const meterKey=now=>'analyst:openai:'+mytDayAndTime(now).day.slice(0,7);
export const connected=env=>typeof env.OPENAI_API_KEY==='string'&&env.OPENAI_API_KEY.trim().length>15;
export const budgetView=count=>({monthlyUsd:MONTHLY_CENTS/100,reservedUsd:Math.min(MAX_CALLS,count||0)*RESERVE_CENTS/100,
  remainingCalls:Math.max(0,MAX_CALLS-(count||0))});
const round=x=>Number.isFinite(x)?Number(x.toFixed(4)):null;
const instructions='You review read-only liquidity scenarios. Pick one supplied paper study or wait. '+
  'All pools use the same hypothetical $1000. Do not take actions or infer future returns. '+
  'Weigh high concentration, repayment headroom, recent sampled containment, historical weakness and ending rewards. '+
  'Prefer resilience under stress over headline APR. The stress edge excludes fees and compares the same tokens held. '+
  'Income assumes unchanged conditions. A poor historical rule test is evidence against using that rule. '+
  'Use anonymous owner preferences and weekly evidence as context only. Prefer wider comparisons after poor containment. '+
  'Give less weight to yield after overestimates or weak results versus holding. Never relax a safety constraint. '+
  'Select the most useful caution to show alongside this comparison. Never assume available cash.';
function payload(screen,focus,lessons,guidance){
  const {risk,shortlist,history}=screen;
  const candidates=shortlist.map((r,i)=>{
    const o=r.options[0],l=lessons[r.key];
    return {id:'P'+i,chain:r.chain,kind:r.kind,halfWidthPct:o.width,weekGrossUsd:round(o.week),
      dailyGrossUsd:round(o.daily),worstPrincipalEdgeUsd:round(o.downside),priorCloses:r.prior,
      historicalTilt:r.tilt,coverage:l?.samples?round(l.insideSum/l.samples):null,widened:!!r.widened};
  });
  const details={focus,guidance,gate:risk.gate,lpConcentrationPct:round(risk.concentration),outside:risk.outside,
    stressHealth:risk.loans.map(l=>round(l.stressed)),closed:history.count,beatHold:history.beatHold,
    pastRuleBeatAlwaysLP:history.test.count?history.test.vsAlwaysLpUsd>0:null,candidates};
  const choices=['wait',...candidates.map(c=>c.id)];
  const cautions=['costs','price','competition','range'];
  if(candidates.some(c=>c.kind==='rewards'))cautions.push('campaign');
  if(risk.concentration>=50)cautions.push('concentration');
  if(risk.gate==='debt')cautions.push('debt');
  const fields={study:{type:'string',enum:choices},caution:{type:'string',enum:cautions}};
  const body={model:MODEL,store:false,instructions,input:JSON.stringify(details),
    max_output_tokens:250,text:{format:{type:'json_schema',name:'lp_review',strict:true,
      schema:{type:'object',properties:fields,required:Object.keys(fields),additionalProperties:false}}}};
  return {body,choices,cautions};
}

// Both the signed-in conversation and scheduled reviews reserve credit here.
// Atomic increments keep overlapping requests inside one monthly allowance.
export async function reserveAttempt(store,now,requestId,units=1){
  if(!await store.set('analyst:sent:'+requestId,true,{nx:true,ttlSeconds:172800}))return 'duplicate';
  const count=await store.increment(meterKey(now),35*86400,units);
  return Number.isSafeInteger(count)&&count>=units&&count<=MAX_CALLS?null:'budget';
}

export async function openAIReview({env,store,screen,lessons,focus,now,fetcher=fetch,requestId,guidance}){
  if(!connected(env))return {status:'key_missing'};
  if(screen.risk.gate==='incomplete'||screen.risk.gate==='policy'||screen.risk.gate==='clear'&&!screen.shortlist.length)
    return {status:'data_needed'};
  const {body,choices,cautions}=payload(screen,focus,lessons,guidance),encoded=JSON.stringify(body);
  if(new TextEncoder().encode(encoded).length>12000)return {status:'input_limit'};
  // Durable reservation before sending, including ambiguous network failures.
  // Per-attempt allowance exceeds the bounded prompt/output at documented rates.
  const blocked=await reserveAttempt(store,now,requestId);
  if(blocked)return {status:blocked};
  try{
    const res=await fetcher('https://api.openai.com/v1/responses',{method:'POST',redirect:'manual',
      signal:AbortSignal.timeout(14000),headers:{authorization:'Bearer '+env.OPENAI_API_KEY.trim(),
        'content-type':'application/json'},body:encoded});
    if(!res.ok||res.redirected)return {status:res.status===401?'key_rejected':res.status===429?'limited':'unavailable'};
    const data=await res.json();
    if(data.status!=='completed')return {status:'unavailable'};
    const parts=data.output?.filter(o=>o.type==='message').flatMap(o=>o.content);
    if(parts?.length!==1||parts[0]?.type!=='output_text')return {status:'invalid'};
    const out=JSON.parse(parts[0].text);
    if(Object.keys(out).length!==2||!choices.includes(out.study)||!cautions.includes(out.caution))return {status:'invalid'};
    const index=choices.indexOf(out.study)-1;
    if(index>=0&&out.caution==='campaign'&&screen.shortlist[index].kind!=='rewards')return {status:'invalid'};
    return {status:'reviewed',index,caution:out.caution,model:MODEL};
  }catch{return {status:'unavailable'};}
}
