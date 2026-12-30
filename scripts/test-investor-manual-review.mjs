// Feed the real Insights click handler through the two Workers and private
// SQLite. Public reads and the model are fixtures. No keys or network needed.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createAgentSQLiteFixture} from './fixtures/agent-sqlite.mjs';
import {reviewFixtureFetcher} from './fixtures/agent-review.mjs';
import {createInvestorStore} from '../api/_agent-store.mjs';
import {mytDayAndTime} from '../api/_agent-notifications.mjs';
import {meterKey} from '../api/_agent-openai.mjs';
import {INVESTOR_PATH,scheduledCheck} from '../api/_investor.mjs';
import {bookView} from '../api/_core.mjs';
import {createInvestmentWorker} from '../cloudflare/worker.mjs';
import {createDashboardWorker} from '../cloudflare/web/worker.mjs';
import {installAnalyst} from '../agent-analyst.mjs';

const origin='https://review.fixture.test',fixture=createAgentSQLiteFixture();
let now=Math.floor(Date.now()/60000)*60000+60000,paid=0,posts=0,cookie='',dropReply=false,offline=false;
const clock=()=>now,store=createInvestorStore(fixture.db,{now:clock});
const book=JSON.parse(readFileSync(new URL('../lpbook.json',import.meta.url)));
const history=bookView(book,{rows:[],prices:{},merkl:{},errors:{},behind:{}}).alltime.history;
const env={INVESTOR_ORIGIN:origin,INVESTOR_DB:fixture.db,INVESTOR_START_ON_DEPLOY:'true',
  INVESTOR_ACCESS_KEY:'private-click-fixture-access-key',
  INVESTOR_OPENAI_KEY:'private-click-fixture-model-key'};
const options={clock,fetcher:async url=>{
  if(url==='https://api.openai.com/v1/responses'){
    paid++;
    return Response.json({status:'completed',output:[{type:'message',content:[
      {type:'output_text',text:JSON.stringify({study:'P0',caution:'costs'})}]}]});
  }
  if(offline)return new Response('{}',{status:503});
  const {pathname}=new URL(url);
  assert.equal(new URL(url).origin,origin);
  if(pathname==='/lpbook.json')return Response.json(book);
  if(!['/api/strategy','/api/morpho','/api/lpbook'].includes(pathname))return new Response('{}',{status:503});
  const sample=await (await reviewFixtureFetcher(now)(url)).json();
  if(pathname==='/api/lpbook')sample.alltime={history};
  if(pathname==='/api/strategy')sample.kat_usd=.01;
  return Response.json(sample);
}};
const site=createDashboardWorker(),service=createInvestmentWorker(options);
const web={INVESTOR_SERVICE:{fetch:req=>service.fetch(req,env)}};
async function call(action,args={}){
  if(action==='analystReview')posts++;
  const response=await site.fetch(new Request(origin+INVESTOR_PATH,{method:'POST',
    headers:{cookie,origin,'content-type':'application/json'},body:JSON.stringify({action,...args})}),web);
  if(response.headers.has('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];
  const data=await response.json();
  if(!response.ok)throw Object.assign(Error(data.error),{status:response.status});
  if(dropReply&&action==='analystReview'){dropReply=false;throw Error('Lost response');}
  return data;
}

const element=()=>({dataset:{},textContent:'',children:[],options:[{},{},{},{}],listeners:{},
  append(...items){this.children.push(...items);},replaceChildren(){this.children=[];this.textContent='';},
  addEventListener(name,fn){this.listeners[name]=fn;},setAttribute(){},querySelector(){return details;}});
const details=element(),nodes={},el=id=>nodes[id]??=element();
globalThis.document={documentElement:{lang:'en'},getElementById:el,createElement:element};
globalThis.window={addEventListener(){}};
const contents=e=>[e.textContent,...e.children.map(contents)].join(' ');
const summary=()=>contents(el('analystSummary')),click=()=>el('analystRun').listeners.click();
let stalePoll,releasePoll,oldReply=false;
const request=async(action,args)=>{
  if(oldReply&&action==='analystReview')return call('analystStatus');
  if(stalePoll&&action==='analystStatus'){
    const snapshot=stalePoll;stalePoll=null;
    return new Promise(resolve=>{releasePoll=()=>resolve(snapshot);});
  }
  return call(action,args);
};
let analyst;
try{
  await call('login',{accessKey:env.INVESTOR_ACCESS_KEY});
  await scheduledCheck(env,options);
  const {watch}=await call('status');
  assert.equal(watch.reading.risk.lpSummary.principalUsd,500);
  assert(watch.reading.closed.count>0);
  assert(!JSON.stringify(watch.reading.closed).includes('0x'));
  // Before the fix even incomplete attempts consumed the four daily slots.
  const key='analyst:manual:'+mytDayAndTime(now).day,old=now-40*60000;
  await store.set(key,4,{ttlSeconds:172800});
  await store.set('analyst:latest',{at:old,validUntil:old+90000,screened:0,picks:[],index:-1,
    risk:{gate:'incomplete',loans:[],gaps:['LP Book','Morpho']},ai:{status:'data_needed'},sources:[],
    history:{count:0,test:{count:0}},performance:{active:0,results:{},recent:[]}});
  analyst=installAnalyst({request,authenticated:()=>true,date:t=>t===old?'09:48 MYT':'new MYT',monitor:()=>watch.reading});
  await analyst.load();
  assert.match(summary(),/09:48 MYT/);
  assert.match(summary(),/Risk check.*500.00/);
  assert.match(summary(),/LP Book at.*beat holding on/);
  assert.doesNotMatch(summary(),/incomplete reading|Pools compared · 0/);
  stalePoll=await call('analystStatus');
  const background=analyst.load();
  assert(!el('analystRun').disabled);
  await click();
  releasePoll();await background;
  assert.match(summary(),/Review complete.*(Simulated range|Review borrowing risk first).*midnight MYT/);
  assert.match(contents(el('analystReport')),/Pools compared · [1-9]/);
  assert.equal(details.open,false);
  assert.doesNotMatch(summary(),/09:48/);
  const fresh=(await call('analystStatus')).analyst.latest;
  assert(fresh.current&&fresh.history.count>0&&fresh.picks.length);
  assert.equal(fresh.ai.status,'daily_limit');
  assert.equal(fresh.performance.active,0);
  assert.equal(await store.get(key),4);
  assert.equal(await store.get(meterKey(now)),null);
  assert.equal(paid,0);
  // A stale HTTP success and a rate-limit error must survive ordinary status refreshes.
  oldReply=true;await click();oldReply=false;await analyst.load();
  assert.match(el('analystError').textContent,/No new review/);
  assert.doesNotMatch(summary(),/Review complete/);
  await store.set('analyst:manual:minute',2,{ttlSeconds:60});
  await click();await analyst.load();
  assert.match(el('analystError').textContent,/one minute/);
  assert.match(summary(),/Previous review/);
  // A new day permits an AI review. Recover a lost reply via status only.
  now+=86400000;
  const previousPosts=posts;
  dropReply=true;
  await click();
  assert.equal(posts,previousPosts+1);
  assert.equal(paid,1);
  assert.equal(el('analystError').textContent,'');
  assert.equal(el('analystState').textContent,'OpenAI reviewed');
  const count=(await call('analystStatus')).analyst.latest.performance.active;
  assert.equal(count,1);
  now+=2000;
  await click();
  assert.match(summary(),/without a second OpenAI request/);
  const repeated=(await call('analystStatus')).analyst;
  assert.equal(repeated.latest.performance.active,count);
  assert.equal(repeated.budget.monthlyUsd,10);
  assert.equal(repeated.budget.reservedUsd,.02);
  assert.equal(await store.get('analyst:manual:'+mytDayAndTime(now).day),1);
  assert.equal(paid,1);
  // A later full outage keeps only dated evidence and cannot spend credit.
  now+=300000;offline=true;
  await scheduledCheck(env,options);
  const failed=(await call('status')).watch.reading;
  assert.equal(failed.risk.gate,'incomplete');
  assert.equal(failed.risk.lpSummary,null);
  assert.deepEqual(failed.closed,watch.reading.closed);
  watch.reading=failed;
  await click();
  assert.equal(paid,1);
  assert.match(summary(),/Recorded LP history|LP Book at/);
  assert.doesNotMatch(summary(),/Pools compared · 0|Calculated range|Price range|Open LPs/);
  console.log('Insights click recovered from an exhausted day, late poll, stale reply, throttling and dropped response. LP closes:',fresh.history.count);
}finally{analyst?.clear();fixture.close();}
