/* First-party service path, isolated SQLite, inactive by default, no network. */
import assert from 'node:assert/strict';
import { createAgentSQLiteFixture } from './fixtures/agent-sqlite.mjs';
import { createAgentStore, createInvestorStore } from '../api/_agent-store.mjs';
import { createInvestmentWorker } from '../cloudflare/worker.mjs';
import { createDashboardWorker } from '../cloudflare/web/worker.mjs';
import { scheduledCheck, scheduledReview, INVESTOR_PATH } from '../api/_investor.mjs';
import { autofillContext } from './fixtures/agent-lp-autofill.mjs';


const fixture = createAgentSQLiteFixture({ usage:true });
const site = 'https://example.test', accessKey = 'new-investor-test-key-1234567';
const retired = { AGENT_ACCESS_KEY: 'previous-key-1234567890123456', OPENAI_API_KEY:'retired-paid-provider-secret',
  AGENT_DB:fixture.db, CRON_SECRET:'legacy-test-key-123456789000', TELEGRAM_BOT_TOKEN:'unused' };
const previous = createAgentStore(retired);
const investor = createInvestorStore(fixture.db);
const queued = [];
const env = { ...retired, INVESTOR_DB:fixture.db, INVESTOR_ORIGIN:site, INVESTOR_ACCESS_KEY:accessKey,
  INVESTOR_REVIEWS:{ create:async item => queued.push(item) } };
const now = Date.now();
const context = await autofillContext(now);
context.tracking = { positions:context.lp.positions.map(p=>p.canonical), enumerationComplete:true, closed:[] };
let calls = 0;
let pauseWhileLoading = false;
const options = { clock:()=>now, loadContext:async () => {
  if (pauseWhileLoading) {
    const existing = await investor.get('automation:controls');
    await investor.set('automation:controls',{...existing,enabled:false,revision:existing.revision+1});
  }
  return context;
}, fetcher:async url => {
  if (url.startsWith(site+'/')) return Response.json({});
  calls++;
  return Response.json({ status:'completed', output:[{ type:'message', content:[{
    type:'output_text', text:JSON.stringify({study:'wait',caution:'price'}) }] }] });
} };
const worker = createInvestmentWorker(options);
const website = createDashboardWorker();
const web = { INVESTOR_SERVICE: { fetch: request => worker.fetch(request,env) } };
let cookie = 'tiger_agent_session='+'0'.repeat(64);
const call = (action, extra={}, origin=site, path=INVESTOR_PATH) => website.fetch(new Request(site+path, {
  method:action?'POST':'GET', headers:{ origin, cookie, 'content-type':'application/json' },
  ...(action?{body:JSON.stringify({action,...extra})}:{})
}), web);
try {
  const saved = { private:'archived' };
  for (const name of ['messages','telegram','analyst:latest','automation:controls','settings','watch:last'])
    await previous.set(name,saved);
  for (const path of ['/api/agent','/api/agent-monitor','/api/agent-telegram']) {
    assert.equal((await call('login',{},site,path)).status,410);
    assert.equal((await worker.fetch(new Request(site+path),env)).status,410);
  }
  assert.equal(await scheduledCheck(retired,options),'setup');
  assert.equal(await scheduledCheck(env,options),'inactive');
  assert.equal((await (await call()).json()).configured,true);
  assert.equal((await (await call('status')).json()).authenticated,false);
  assert.equal((await call('login',{accessKey},'https://wrong.test')).status,403);
  assert.equal((await call('login',{accessKey:retired.AGENT_ACCESS_KEY})).status,401);
  const login = await call('login',{accessKey});
  assert.equal(login.status,200);
  assert.match(login.headers.get('set-cookie'),/^tiger_investor=[a-f0-9]{64}; HttpOnly; Secure; SameSite=Strict/);
  cookie = login.headers.get('set-cookie').split(';')[0];
  const status = async () => (await call('status')).json();
  const check = await status();
  assert.equal(check.watch.controls.enabled,false);
  assert.equal(check.watch.reading,null);
  assert.equal((await (await call()).json()).authenticated,false);
  assert.equal((await call('telegramConnect')).status,400);
  assert.equal((await call('chat')).status,400);
  const initial = (await (await call('analystStatus')).json()).analyst;
  assert.equal(initial.configured,false);
  assert.equal(initial.latest,null);
  assert.equal((await call('analystReview',{focus:'risk'})).status,409);
  assert.equal(calls,0);
  assert.equal(await scheduledCheck(env,options),'inactive');
  assert.equal((await call('tracking',{enabled:true,revision:1})).status,200);
  assert.equal((await call('tracking',{enabled:false,revision:1})).status,409);
  assert.equal(await scheduledCheck(env,options),'queued');
  assert.equal(await scheduledCheck(env,options),'duplicate');
  assert.equal(queued.length,1);
  assert.ok((await status()).watch.reading);
  assert.equal(await scheduledReview(env,queued[0].params,options),'ready');
  assert.equal(calls,0,'no legacy OpenAI key can be used');
  env.INVESTOR_OPENAI_KEY='investor-paid-fixture-12345';
  const response=await call('analystReview',{focus:'risk'});
  assert.equal(response.status,200);
  const report=(await response.json()).analyst.latest;
  assert.equal(report.ai.status,'reviewed');
  assert.equal(calls,1);
  pauseWhileLoading = true;
  assert.equal((await call('analystReview',{focus:'income'})).status,409);
  assert.equal(calls,1,'Pausing during a source read must prevent the paid call');
  assert.equal((await call('tracking',{enabled:true,revision:3})).status,200);
  assert.equal((await call('tracking',{enabled:false,revision:4})).status,200);
  assert.equal(await scheduledReview(env,queued[0].params,options),'inactive');
  assert.equal(await scheduledCheck(env,options),'inactive');
  assert.equal((await investor.get('automation:controls')).enabled,false);
  assert.equal(calls,1);
  const oldKey=env.INVESTOR_ACCESS_KEY;
  env.INVESTOR_ACCESS_KEY+='x';
  assert.equal((await status()).authenticated,false);
  env.INVESTOR_ACCESS_KEY=oldKey;
  assert.equal((await call('logout')).status,200);
  assert.equal((await status()).authenticated,false);
  for (const name of ['messages','telegram','analyst:latest','automation:controls','settings','watch:last'])
    assert.deepEqual(await previous.get(name),saved);
  console.log('Investment isolation, authentication, paid opt-in, scheduling and retirement passed.');
} finally { fixture.close(); }

// A completely fresh deployment can start the risk reader before sign-in.
// Neither legacy secrets nor a model key alone may trigger a paid review.
const fresh = createAgentSQLiteFixture();
try {
  const startup = { ...env, INVESTOR_DB:fresh.db, INVESTOR_ACCESS_KEY:undefined, INVESTOR_START_ON_DEPLOY:'true' };
  const active = createInvestorStore(fresh.db,{now:()=>now});
  const before = calls, beforeJobs = queued.length;
  const args = { ...options, loadContext:async()=>context };
  assert.equal(await scheduledCheck(startup,args),'risk_only');
  assert.ok((await active.get('watch:last')).at);
  const status = await worker.fetch(new Request(site+INVESTOR_PATH),startup);
  const publicView = await status.json();
  assert.equal(publicView.readiness.recentTick,true);
  assert.equal(publicView.readiness.owner,false);
  assert.equal(publicView.readiness.openaiKey,true);
  assert.equal(publicView.configured,false);
  assert.equal(JSON.stringify(publicView).includes(startup.INVESTOR_OPENAI_KEY),false);
  assert.equal(Object.hasOwn(publicView,'watch'),false);
  assert.equal(calls,before);
  assert.equal(queued.length,beforeJobs);
  const controls = await active.get('automation:controls');
  await active.set('automation:controls',{...controls,enabled:false,revision:2});
  assert.equal(await scheduledCheck({...startup,INVESTOR_ACCESS_KEY:accessKey},args),'inactive');
  assert.equal(calls,before);
  console.log('First-run risk check without owner credentials, privacy and pause retention passed.');
} finally { fresh.close(); }
