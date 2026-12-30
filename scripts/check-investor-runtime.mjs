// Optional integration check for the two exact Wrangler dry-run bundles.
// The D1 store and Workflow are local. Outbound traffic is always intercepted.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const [dependencies, webBundle, privateBundle] = process.argv.slice(2);
if (!privateBundle) throw Error('Pass the validation node_modules directory, web bundle and private Worker bundle.');
const runtime = createRequire(resolve(dependencies, 'validation.cjs'));
const { Miniflare, convertV4MiniflareOptions } = runtime('miniflare');
const config = JSON.parse(readFileSync(new URL('../cloudflare/wrangler.jsonc',import.meta.url),'utf8'));
const website = JSON.parse(readFileSync(new URL('../cloudflare/web/wrangler.jsonc',import.meta.url),'utf8'));
const origin = config.vars.INVESTOR_ORIGIN;
const accessKey = 'local-only-key-for-workerd-checks';
const common = {
  modules: true, compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags,
  outboundService: async () => new Response('{}',{status:503}),
};
const options = { workers: [
  { ...common, name:website.name, script:readFileSync(webBundle,'utf8'),
    serviceBindings:Object.fromEntries(website.services.map(x=>[x.binding,x.service])) },
  { ...common, name:config.name, script:readFileSync(privateBundle,'utf8'),
    serviceBindings:Object.fromEntries(config.services.map(x=>[x.binding,x.service])),
    bindings:{...config.vars, INVESTOR_ACCESS_KEY:accessKey}, d1Databases:config.d1_databases.map(db=>db.binding),
    workflows:Object.fromEntries(config.workflows.map(w=>[w.binding,{name:w.name,className:w.class_name}])) }
] };
const mf = new Miniflare(convertV4MiniflareOptions ? {...convertV4MiniflareOptions(options),telemetry:{enabled:false}} : options);
let cookie = '';
async function call(action, body = {}) {
  const response = await mf.dispatchFetch(origin+'/api/agent-investor', {
    method:action?'POST':'GET', headers:{'content-type':'application/json',origin,cookie},
    ...(action ? { body:JSON.stringify({action,...body}) } : {}),
  });
  assert.equal(response.status,200,action || 'public readiness');
  if (response.headers.has('set-cookie')) cookie=response.headers.get('set-cookie').split(';')[0];
  return response.json();
}
try {
  assert.ok((await call()).configured);
  assert.equal((await call('status')).authenticated,false);
  assert.equal((await call('login',{accessKey})).authenticated,true);
  assert.ok(cookie.startsWith('tiger_investor='));
  assert.equal((await call('status')).watch.controls.enabled,true);
  const id='1587a654-30ad-4457-8be0-948e675e61cc';
  assert.equal((await call('badge')).unread,0);
  const reply = await call('ask',{id,mode:'personal',question:'What is my loan risk?'});
  assert.equal(reply.conversation.issue,'key_missing');
  assert.equal(reply.conversation.turns.length,0);
  assert.equal((await call('clearChat')).conversation.notes.length,0);
  assert.equal((await call('forget',{id})).conversation.notes.length,0);
  const worker = await mf.getWorker(config.name);
  assert.equal((await call('status')).watch.reading,null);
  assert.equal((await call('analystStatus')).analyst.latest,null);
  await worker.scheduled({cron:config.triggers.crons[0]});
  let latest;
  for(let n=0;n<40 && !latest;n++){
    await new Promise(resolve=>setTimeout(resolve,250));
    latest=(await call('analystStatus')).analyst.latest;
  }
  assert.ok((await call('status')).watch.reading);
  assert.equal(latest?.risk.gate,'incomplete');
  assert.equal((await call('badge')).unread,1);
  assert.equal((await call('markRead',{through:1})).inbox.unread,0);
  assert(latest.learning?.weekly);
  assert.equal((await call('analystReview',{focus:'risk'})).analyst.latest.risk.gate,'incomplete');
  assert.equal((await call()).readiness.recentTick,true);
  assert.equal((await call()).readiness.reviewInputs,false);
  assert.equal((await call('tracking',{enabled:false,revision:1})).watch.controls.enabled,false);
  await worker.scheduled({cron:config.triggers.crons[0]});
  assert.equal((await call('status')).watch.controls.enabled,false);
  assert.equal((await call('logout')).authenticated,false);
  assert.equal((await call('status')).authenticated,false);
  console.log('Local workerd service binding, fresh D1, first start, Cron, Workflow, data gaps and logout passed.');
} finally {
  await mf.dispose();
}
