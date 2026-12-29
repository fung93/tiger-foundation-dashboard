/* Real private SQLite, recorded LP Book and UNI readings. All outbound calls
   (including model responses) are closed fixtures. No credentials required. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createAgentSQLiteFixture} from './fixtures/agent-sqlite.mjs';
import {autofillContext} from './fixtures/agent-lp-autofill.mjs';
import {createAgentStore} from '../api/_agent-store.mjs';
import {DEFAULT_SETTINGS} from '../api/_agent-settings.mjs';
import {bookView} from '../api/_core.mjs';
import {screen,riskReview,principalEdge} from '../api/_agent-opportunities.mjs';
import {openPaper,updatePapers,learnedOrder} from '../api/_agent-paper.mjs';
import {analystStatus,runAnalyst,analystAction,briefLine} from '../api/_agent-analyst.mjs';
import {probe} from './verify-cloudflare.mjs';
import {meterKey,openAIReview} from '../api/_agent-openai.mjs';
const status=await probe('/api/agent-investor?action=status',{fetcher:async()=>Response.json({configured:true,authenticated:false,readiness:{analyst:true,monitor:true},private:'never copy'})});
assert(status.ok&&status.analystAvailable&&status.monitorConfigured&&!JSON.stringify(status).includes('never copy'));
const unavailable=await probe('/api/agent-investor?action=status',{fetcher:async()=>Response.json({error:'offline'},{status:503})});
assert.equal(unavailable.openaiKeyPresent,null);
const partial=await probe('/api/agent-investor?action=status',{fetcher:async()=>Response.json({configured:false,readiness:{owner:false,openaiKey:false,storage:true,recentTick:true}})});
assert.equal(partial.openaiKeyPresent,false);
assert.equal(partial.ownerConfigured,false);
assert.equal(partial.recentTick,true);
const read=f=>JSON.parse(readFileSync(new URL('../'+f,import.meta.url)));
const uni=read('uni-pools.json'),book=read('lpbook.json'),market=read('uni-pool-history.json');
const now=uni.pools[0].at*1000,context=await autofillContext(now),settings=DEFAULT_SETTINGS,policy={version:0,constraints:{}};
context.tracking={positions:context.lp.positions.map(p=>p.canonical),enumerationComplete:true,
  closed:bookView(book,{rows:[],prices:{},merkl:{},errors:{},behind:{}}).alltime.history};
const params={context,uni:[uni],now,policy,settings};
const stressed=structuredClone(context);
Object.assign(stressed.lending.markets[0],{debt_amount:1,health:1.03,ltv:.748,lltv:.77});
assert.equal(riskReview(stressed,policy,settings,now).gate,'debt');
assert.equal(riskReview({...context,lp:{status:'stale'}},policy,settings,now).gate,'incomplete');
for(const m of context.lending.markets)m.debt_amount=0;
const snap=screen(params);
assert.equal(snap.risk.gate,'clear');
assert(snap.shortlist.length>0);
const examples=snap.shortlist.map(r=>r.chain);
assert(examples.includes('katana'));
assert.equal(screen({...params,now:now+100000}).shortlist.length,0);
assert.equal(screen({...params,policy:{constraints:{eligibleAssets:['DISALLOWED']}}}).shortlist.length,0);
assert.equal(screen({...params,policy:{constraints:{minLiquidReserveUsd:10}}}).shortlist.length,0);
assert.equal(screen({...params,uni:[{...uni,pools:uni.pools.map(p=>({...p,feeHistoryRetained:true}))}]}).sources.includes('base'),false);
const row=snap.shortlist[0],quote=snap.quotes[row.key];
assert(row.options.length===3);
for(const option of row.options)assert(Math.abs(principalEdge(option,quote))<1e-7);
const paper=openPaper(row,quote,{id:'demo',policyVersion:0});
const start=paper.at;
let state=updatePapers(null,{},start,0).state;state.active.push(paper);
for(let n=1;n<=180;n++){
  const at=start+n*14400000;
  state=updatePapers(state,{[row.key]:{...quote,observed:at}},at,0).state;
}
assert.deepEqual(Object.keys(state.results),['1','7','14','30']);
assert.equal(state.active.length,0);
const reviewed=openPaper(row,quote,{id:'AI',policyVersion:0,ai:{status:'reviewed'}});
const next=updatePapers({...state,active:[reviewed]},{[row.key]:{...quote,observed:start+86400000}},start+86400000,0);
assert.equal(next.state.reviewed[1].count,1);
assert.deepEqual(next.state.results,state.results,'Independent paper and OpenAI performance');
assert.equal(state.lessons[row.key].samples,1);
for(const result of Object.values(state.results)){
  assert.equal(result.count,1);assert.equal(result.modeled,1);assert(Math.abs(result.edgeSum)<1e-6);
}
assert.equal(state.recent[0].alternatives.length,3);
const missing=updatePapers({...state,active:[paper]}, {},start+31*86400000,0);
assert.equal(missing.completed.length,4);assert(missing.completed.every(m=>m.missed));
const lost=updatePapers({...state,active:[paper]}, {[row.key]:{...quote,observed:start+86400000}},start+86400000,0);
assert.equal(lost.completed[0].alternatives[0].scenario,null);
const narrow=structuredClone(row);narrow.options.sort((a,b)=>a.width-b.width);
learnedOrder([narrow],{[row.key]:{samples:3,insideSum:1.5}});
assert.equal(narrow.options[0].width,10);
const fixture=createAgentSQLiteFixture({usage:true});
const env={AGENT_DB:fixture.db,AGENT_ANALYST_ENABLED:'true',AGENT_ORIGIN:'https://agent.fixture.test',OPENAI_API_KEY:'fake-key-for-local-tests'};
const store=createAgentStore(env),clock=()=>now;
let paid=0,mode='ok',prompt;
const fetcher=async(url,opt)=>{
  if(url.startsWith(env.AGENT_ORIGIN+'/api/uni?chain=')){
    const chain=new URL(url).searchParams.get('chain');
    return Response.json({chains:uni.chains.filter(c=>c.key===chain),pools:uni.pools.filter(p=>p.chain===chain)});
  }
  if(url===env.AGENT_ORIGIN+'/lpbook.json')return Response.json(book);
  if(url===env.AGENT_ORIGIN+'/uni-pool-history.json')return Response.json(market);
  assert.equal(url,'https://api.openai.com/v1/responses');paid++;
  assert.equal(opt.redirect,'manual');assert.equal(opt.headers.authorization,'Bearer '+env.OPENAI_API_KEY);
  const body=JSON.parse(opt.body);
  assert.equal(body.store,false);assert(body.text.format.strict);assert(!body.tools);
  assert(!opt.body.includes(env.OPENAI_API_KEY));assert(!/0x[0-9a-f]{8}/i.test(opt.body));
  prompt=JSON.parse(body.input);
  if(mode==='fail')return new Response('private diagnostic',{status:429});
  return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',
    text:JSON.stringify(mode==='ok'?{study:'P0',caution:'costs'}:{study:'P100',caution:'income',usd:200})}]}]});
};
try{
  const options={store,env,context,clock,fetcher};
  const test=await runAnalyst(options);
  assert.equal(test.status,'ready');
  assert.equal(test.report.ai.status,'reviewed');
  assert(test.report.history.count>0&&test.report.performance.active===1);
  assert(briefLine(test.report,now).includes('Paper study'));
  assert.equal(briefLine(test.report,now+100000),'');
  assert.equal(prompt.candidates.length,test.report.picks.length);
  assert((await store.get('analyst:original:'+test.report.id)).idea);
  assert.equal((await runAnalyst(options)).status,'not_due');
  assert.equal((await analystStatus(store,env,now)).budget.reservedUsd,.02);
  assert.equal((await analystStatus(store,env,now+100000)).latest.current,false);
  const call={env,store,screen:snap,lessons:{},focus:'risk',now,fetcher};
  assert.equal((await openAIReview({...call,requestId:test.report.id})).status,'duplicate');
  assert.equal((await openAIReview({...call,env:{},requestId:'missing'})).status,'key_missing');
  assert.equal(paid,1);
  mode='bad';
  assert.equal((await openAIReview({...call,requestId:'bad'})).status,'invalid');
  mode='fail';
  assert.equal((await openAIReview({...call,requestId:'failure'})).status,'limited');
  await store.set(meterKey(now),500);
  assert.equal((await openAIReview({...call,requestId:'limit'})).status,'budget');
  assert.equal(paid,3);
  await assert.rejects(analystAction({action:'analystReview',focus:'risk',url:'untrusted'},options),/Choose/);
  await store.set('automation:controls',{schemaVersion:'agent-automation-v1',enabled:false,revision:1});
  assert.equal((await runAnalyst({...options,manual:true})).status,'paused');
  const data=JSON.stringify(await analystStatus(store,env,now));
  assert(!data.includes(env.OPENAI_API_KEY)&&!data.includes('private diagnostic'));
  console.log('Private analyst tests passed. Historical sources',snap.sources,'pools',snap.screened,'closed',snap.history.count);
}finally{fixture.close();}
