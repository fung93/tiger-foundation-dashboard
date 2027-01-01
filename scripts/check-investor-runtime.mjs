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
// Use an empty position set to run real three-chain log scans and head checks
// without any network or synthetic financial observations in the repository.
const archive=JSON.parse(readFileSync(new URL('../lpbook.json',import.meta.url),'utf8'));
const seed={version:archive.version,started:archive.started,wallets:archive.wallets,tokens:{},positions:{},
  events:[],fee_series:[],claims:[],carried:{},merkl_claimed:{},reward_native:{},reward_rollovers:[],
  last_block:{katana:100,robinhood:100,base:100},
  runs:[{ts:Math.floor(Date.now()/1000)-7200,behind:{katana:0,robinhood:0,base:0}}]};
let simulateChains=false, count=0;
async function simulatedRead(request) {
  if (!simulateChains) return new Response('{}',{status:503});
  count++;
  if(request.method==='GET')return Response.json([]);
  const {id,method}=await request.json();
  const values={eth_chainId:request.url.includes('robinhood')?'0x1237':'0x2105',
    eth_getLogs:[],eth_blockNumber:'0x66',eth_getBlockByNumber:{number:'0x66',timestamp:'0x'+Math.floor(Date.now()/1000).toString(16)}};
  assert(method in values,method);
  return Response.json({jsonrpc:'2.0',id,result:values[method]});
}
const options = { workers: [
  { ...common, name:website.name, script:readFileSync(webBundle,'utf8'),
    outboundService:simulatedRead,
    serviceBindings:{...Object.fromEntries(website.services.map(x=>[x.binding,x.service])),
      ASSETS:async req=>{
        const path=new URL(req.url).pathname;
        if (path==='/lpbook.json')return Response.json(seed);
        if (['/','/agent.html','/sw.js'].includes(path)){
          const file=path==='/'?'index.html':path.slice(1);
          return new Response(readFileSync(new URL('../cloudflare/web/public/'+file,import.meta.url)));
        }
        return new Response(null,{status:404});
      }} },
  { ...common, name:config.name, script:readFileSync(privateBundle,'utf8'),
    serviceBindings:Object.fromEntries(config.services.map(x=>[x.binding,x.service])),
    bindings:{...config.vars, INVESTOR_ACCESS_KEY:accessKey}, d1Databases:config.d1_databases.map(db=>db.binding),
    workflows:Object.fromEntries(config.workflows.map(w=>[w.binding,{name:w.name,className:w.class_name}])) },
  // Test-only caller of the private RPC. No public Worker routes to it.
  { ...common, name:'private-test', serviceBindings:{SITE:website.name},
    script:'export default {fetch(request,env){return env.SITE.readDashboard(request)}}' }
] };
const mf = new Miniflare(convertV4MiniflareOptions ? {...convertV4MiniflareOptions(options),telemetry:{enabled:false}} : options);
let cookie = '';
async function call(action, body = {}) {
  const response = await mf.dispatchFetch(origin+'/api/agent-investor', {
    method:action?'POST':'GET', headers:{'content-type':'application/json',origin,cookie},
    ...(action ? { body:JSON.stringify({action,...body}) } : {}),
  });
  assert.equal(response.status,200,action || 'private readiness');
  if (response.headers.has('set-cookie')) cookie=response.headers.get('set-cookie').split(';')[0];
  return response.json();
}
try {
  assert.match(await (await mf.dispatchFetch(origin+'/')).text(),/Tiger Foundation/i);
  assert.match(await (await mf.dispatchFetch(origin+'/agent.html')).text(),/id="investorKey"/);
  assert.match(await (await mf.dispatchFetch(origin+'/sw.js')).text(),/var CACHE_VERSION = 'tiger-v\d+'/);
  for (const action of ['conversation','analystStatus','markRead']) {
    const denied=await mf.dispatchFetch(origin+'/api/agent-investor',{method:'POST',
      headers:{origin,'content-type':'application/json'},body:JSON.stringify({action})});
    assert.equal(denied.status,401);
    assert.match(denied.headers.get('cache-control'),/private, no-store/);
    assert.equal(denied.headers.get('set-cookie'),null);
  }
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
  const site=await mf.getWorker(website.name);
  const reader=await mf.getWorker('private-test');
  assert.equal((await reader.fetch(origin+'/api/agent-investor')).status,404);
  const snapshot=()=>mf.dispatchFetch(origin+'/lpbook.json');
  assert.equal((await reader.fetch(origin+'/lpbook.json')).headers.get('x-lp-snapshot'),'repository');
  assert.equal((await snapshot()).headers.get('x-lp-snapshot'),'repository');
  simulateChains=true;
  await site.scheduled({cron:website.triggers.crons[0]});
  const published=await snapshot();
  assert.equal(published.headers.get('x-lp-snapshot'),'cloudflare');
  const book=await published.json();
  assert.deepEqual(book.last_block,{katana:102,robinhood:102,base:102});
  assert(book.runs.at(-1).ts>seed.runs[0].ts && count>10 && count<=44);
  const reads=count;
  await site.scheduled({cron:website.triggers.crons[0]});
  assert.equal(count,reads,'A second trigger skips the fresh reading');
  console.log('LP schedule published through the private binding with '+reads+' simulated chain reads.');
  console.log('Local workerd service binding, fresh D1, first start, Cron, Workflow, data gaps and logout passed.');
} finally {
  await mf.dispose();
}
