/* Website routing, cache provenance, private relay and asset boundaries. No live providers. */
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, cp, readdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { createDashboardWorker } from '../cloudflare/web/worker.mjs';
import { buildCloudflare } from './build-cloudflare.mjs';
import { fetchJSON } from '../api/_live-cache.mjs';
import {publicReadFetch} from '../api/_read-context.mjs';

let checks = 0;
const eq = (actual, expected, note) => { assert.deepEqual(actual, expected, note); checks++; };
const ok = (value, note) => { assert.ok(value, note); checks++; };
let now = 0, reads = 0, broken = false, partial = false, seen;
const savedAt = '2026-12-01T00:00:00.000Z', entries = new Map(), puts = [];
const cache = {
  async match(key) { const entry = entries.get(key.url); return entry && entry.until > now ? entry.value.clone() : undefined; },
  async put(key, value) {
    puts.push(key.url);
    entries.set(key.url, { value: value.clone(), until: now + Number(value.headers.get('cache-control').match(/max-age=(\d+)/)[1]) * 1000 });
  },
};
const handler = async (req, res) => {
  reads++; seen = req;
  await Promise.resolve();
  if (broken) throw Error('fixture-private-secret must never be returned');
  res.setHeader('cache-control', partial ? 'no-store' : 'public, s-maxage=3, must-revalidate');
  res.status(200).json({ at: savedAt, scope: req.query.scope || 'all', complete: !partial });
};
const worker = createDashboardWorker({ handlers: new Map([['/api/uni', handler]]), cache });
const env = { DEPLOYMENT: { id: 'one' }, ASSETS: { fetch: async () => new Response('static') } };
const req = (path, options) => new Request('https://web.test' + path, options);
const originalFetch = globalThis.fetch;
globalThis.fetch = () => { throw Error('No external requests are allowed'); };
try {
  const [a, b] = await Promise.all([
    worker.fetch(req('/api/uni?scope=base&t=1', { headers: { 'x-forwarded-host': 'untrusted.test' } }), env),
    worker.fetch(req('/api/uni?t=2&scope=base'), env),
  ]);
  eq(reads, 2, 'Cold Worker invocations keep their active readings independent');
  eq(await a.json(), await b.json(), 'Independent callers preserve the same source evidence');
  eq(seen.headers['x-forwarded-host'], 'web.test', 'Caller headers cannot redirect same-origin snapshot requests');
  eq(seen.headers.host, 'web.test', 'The platform host is preserved');
  eq(a.headers.get('cache-control'), 'no-store', 'Browsers always revalidate readings');
  eq(a.headers.get('x-dashboard-complete'),'1','Eligible offline readings are identified before applying browser no-store');
  const cached = await worker.fetch(req('/api/uni?scope=base&t=3'), env);
  eq((await cached.json()).at, savedAt, 'Cached values retain their source clock');
  eq(reads, 2, 'The completed reading is reused at the edge');
  eq(puts.length, 2, 'Only completed responses are stored');
  eq(entries.values().next().value.until, 3000, 'The edge cannot extend the handler’s three-second freshness policy');
  const head = await worker.fetch(req('/api/uni?scope=base', { method: 'HEAD' }), env);
  eq(await head.text(), '', 'HEAD returns no response body');
  eq(reads, 2, 'HEAD shares the completed GET cache');
  await worker.fetch(req('/api/uni?scope=all'), env);
  eq(reads, 3, 'Financial scopes have distinct cache entries');
  await worker.fetch(req('/api/uni?scope=base'), { ...env, DEPLOYMENT: { id: 'two' } });
  eq(reads, 4, 'A new deployment cannot inherit cached snapshots from the old deployment');
  now = 3001;
  await worker.fetch(req('/api/uni?scope=base'), env);
  eq(reads, 5, 'The bounded cache expires and performs a new reading');
  const before = puts.length;
  partial = true;
  await worker.fetch(req('/api/uni?scope=partial'), env);
  await worker.fetch(req('/api/uni?scope=partial'), env);
  eq(puts.length, before, 'Incomplete readings cannot enter the complete cache');
  partial = false; broken = true;
  const failed = await worker.fetch(req('/api/uni?scope=error'), env);
  eq(failed.status, 502, 'A failed read remains explicit');
  ok(!(await failed.text()).includes('fixture-private-secret'), 'Unexpected failures cannot leak internal values');
  broken = false;
  eq((await worker.fetch(req('/api/uni?scope=error'), env)).status, 200, 'Failed readings retry immediately');
  eq((await worker.fetch(req('/api/uni', { method: 'POST', body: '{}' }), env)).status, 405, 'Public APIs remain read-only');
  eq((await worker.fetch(req('/api/_core.mjs'), env)).status, 404, 'API implementation files are never served');
  eq(await (await worker.fetch(req('/uni-trade.html'), env)).text(), 'static', 'Pages use the asset binding');
  const cacheFailure = createDashboardWorker({ handlers: new Map([['/api/uni', handler]]), cache: {
    async match() { throw Error('Cache unavailable'); }, async put() { throw Error('Cache unavailable'); },
  } });
  eq((await cacheFailure.fetch(req('/api/uni'), env)).status, 200, 'A cache outage cannot prevent a live reading');
  const token = 'a'.repeat(64), relayCalls = [];
  const privateEnv = { ...env, AGENT_WORKER_URL: 'https://retired.test', AGENT_GATEWAY_SECRET: 'old-secret',
    INVESTOR_SERVICE: { async fetch(request) {
      relayCalls.push(request);
      return Response.json({ authenticated: true }, { headers: {
        'set-cookie': 'tiger_investor=' + token + '; HttpOnly; Secure; SameSite=Strict; Path=/api; Max-Age=60',
      } });
    } },
  };
  for (let i = 0; i < 2; i++) {
    const answer = await worker.fetch(req('/api/agent-investor', { method: 'POST', body: '{"action":"status"}', headers: {
      'content-type': 'application/json', origin: 'https://web.test', cookie: 'tiger_agent_session=' + token + '; tiger_investor=' + token,
      'x-agent-gateway-secret':'ignored', authorization:'Bearer ignore',
    } }), privateEnv);
    eq(answer.status, 200, 'The owner status reaches the new investor service');
    ok(answer.headers.get('cache-control').includes('private, no-store'), 'Private replies are never cached');
    ok(answer.headers.get('set-cookie').includes('HttpOnly; Secure; SameSite=Strict'), 'Session protections survive the migration');
  }
  eq(relayCalls.length, 2, 'Each private status request reaches the service directly');
  eq(relayCalls[0].headers.get('origin'), 'https://web.test', 'The actual dashboard origin reaches authentication');
  eq(relayCalls[0].headers.get('cookie'), 'tiger_investor=' + token, 'Old cookies are stripped');
  for (const name of ['x-agent-gateway-secret','authorization']) eq(relayCalls[0].headers.get(name),null,'No legacy key');
  eq(relayCalls[0].redirect, 'manual', 'No redirect');
  const redirect = await worker.fetch(req('/api/agent-investor'), { ...privateEnv, INVESTOR_SERVICE: {
    fetch: async () => new Response(null, { status: 302, headers: { location: 'https://untrusted.test/' } }),
  } });
  eq(redirect.status, 503, 'Private redirects are refused');
  eq((await worker.fetch(req('/api/agent-investor'), env)).status, 503, 'Unconfigured binding fails closed');
  for (const path of ['/api/agent','/api/agent-telegram','/api/agent-monitor'])
    eq((await worker.fetch(req(path), privateEnv)).status,410,'Old agent routes retired');

  const assetReads = [], sourceWorker = createDashboardWorker({ handlers: new Map([['/api/lpbook', async (req, res) => {
    const origin = 'https://' + req.headers.host;
    const source=new URL(req.query.source || '/lpbook.json',origin);source.searchParams.set('t','1');
    res.json(await fetchJSON(source.href, { fetcher: req.snapshotFetch }));
  }]]) });
  const sourceEnv = { ...env, ASSETS: { async fetch(request) {
    assetReads.push(request);
    return Response.json({ at: savedAt, host: new URL(request.url).host });
  } } };
  const [sourceA, sourceB] = await Promise.all([
    sourceWorker.fetch(req('/api/lpbook', { headers: { cookie: 'private-owner-session', 'x-agent-gateway-secret': 'private-value' } }), sourceEnv),
    sourceWorker.fetch(new Request('https://other.test/api/lpbook'), sourceEnv),
  ]);
  eq(await sourceA.json(), { at: savedAt, host: 'web.test' }, 'The API reads its exact deployed snapshot without a public self-fetch');
  eq(await sourceB.json(), { at: savedAt, host: 'other.test' }, 'Concurrent request origins retain their own asset context');
  eq(assetReads.length, 2, 'Each source read goes directly through the asset binding');
  ok(assetReads.every(request => !request.headers.has('cookie') && !request.headers.has('x-agent-gateway-secret')), 'Private request headers cannot reach the public snapshot binding');
  eq(assetReads[0].method, 'GET', 'The source transport is read-only');
  for (const source of ['/api/agent', '/AGENTS.md', 'https://untrusted.test/data.json']) {
    const response = await sourceWorker.fetch(req('/api/lpbook?source=' + encodeURIComponent(source)), sourceEnv);
    eq(response.status, 502, 'The snapshot adapter refuses non-public paths and foreign origins');
  }
  eq(assetReads.length, 2, 'Rejected source requests never reach any transport');
  const sourceFailed = await sourceWorker.fetch(req('/api/lpbook'), { ...sourceEnv, ASSETS: {
    fetch: async () => new Response('', { status: 404 }),
  } });
  eq(sourceFailed.status, 502, 'A missing asset is a source failure rather than an empty financial reading');
  eq(sourceFailed.headers.get('cache-control'), 'no-store', 'A source failure cannot be cached as fresh');
  eq((await sourceWorker.fetch(req('/api/lpbook'), sourceEnv)).status, 200, 'The next source attempt recovers without a failure cache');
  for(const [path,snapshots,limit]of [['/api/lp',['/positions.json','/data.json','/lpbook.json'],45],['/api/vault',['/data.json','/lpbook.json'],46]]){
    for(const withStore of [false,true]){
      let external=0,assets=0,cacheCalls=0,storage=0;
      globalThis.fetch=async()=>{external++;return Response.json({result:0});};
      const budgetWorker=createDashboardWorker({cache:{async match(){cacheCalls++;},async put(){cacheCalls++;}},handlers:new Map([[path,async(req,res)=>{
        for(const source of snapshots)await (await req.snapshotFetch('https://web.test'+source)).text();
        for(let i=0;i<60;i++)try{await (await publicReadFetch('https://public.fixture.test')).text();}catch(e){if(e.budgetExhausted)break;throw e;}
        res.setHeader('cache-control','public, s-maxage=3');res.json({checked:true});
      }]])});
      const checkpoint=withStore?{INVESTOR_SERVICE:{async fetch(){storage++;return Response.json({});}}}:{};
      const answer=await budgetWorker.fetch(req(path),{...env,...checkpoint,ASSETS:{async fetch(){assets++;return Response.json({});}}});
      eq(answer.status,200,'The endpoint can report a bounded reading without hitting the platform limit');
      eq(storage,Number(withStore),'The LP store is read only once when connected');
      eq(external,limit-storage,'The external allowance leaves room for this endpoint’s actual snapshot count');
      eq(external+assets+storage+cacheCalls,50,'RPCs, snapshots and cache operations together fit Cloudflare Free’s subrequest ceiling');
    }
  }
} finally { globalThis.fetch = originalFetch; }

const root = fileURLToPath(new URL('../', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'tiger-cloudflare-web-'));
try {
  const built = await buildCloudflare();
  ok(built.files > 0, 'The internal snapshot service has inputs');
  for (const file of ['wrangler.jsonc','web/wrangler.jsonc','web/wrangler.tigerfoundation.jsonc']) {
    await cp(join(root, 'cloudflare', file), join(temp, 'cloudflare', file));
  }
  await cp(built.output, temp, { recursive: true });
  await writeFile(join(temp, '.env'), 'fixture-secret');
  await writeFile(join(temp, 'AGENTS.md'), 'private instructions');
  await writeFile(join(temp, 'index.html'), 'Dashboard');
  await writeFile(join(temp, 'sw.js'), 'Old offline shell');
  // A cached build directory must lose any previously published pages.
  const output = join(temp, 'cloudflare/web/public');
  await cp(join(temp,'index.html'),join(output,'index.html'));
  const rebuilt = await buildCloudflare({ root: temp });
  const names = await readdir(rebuilt.output);
  ok(!names.includes('.env') && !names.includes('AGENTS.md') && !names.includes('api') && !names.includes('cloudflare') && !names.includes('scripts') && !names.includes('LOCAL.md') && !names.includes('Start Dashboard.cmd'), 'Secrets, source APIs and internal instructions stay outside the asset upload');
  for (const file of ['kat.html','kat.js','kat.css'])ok(!names.includes(file),'Retired KAT Trades files are absent from public assets');
  for (const name of ['avkat-events.json', 'lpbook.json', 'uni-bnb-logs.json', 'uni-base-logs.json', 'uni-trades.json', 'uni-strategy.json', 'history.json']) {
    eq(await readFile(join(rebuilt.output, name), 'utf8'), await readFile(join(root, name), 'utf8'), 'Financial snapshots are copied byte-for-byte');
  }
  ok(names.every(name => name.endsWith('.json')), 'No dashboard, service worker or redirect is uploaded');
  await assert.rejects(() => buildCloudflare({ root: temp, output: temp }), /generated/); checks++;
  const web = join(temp,'cloudflare/web/wrangler.jsonc');
  const closed = JSON.parse(await readFile(web,'utf8'));
  for (const change of [{workers_dev:true}, {workers_dev:undefined}, {preview_urls:true},
    {main:'worker.mjs'}, {assets:{run_worker_first:['/api/*']}}, {routes:['example.org/*']}]) {
    await writeFile(web,JSON.stringify({...closed,...change}));
    await assert.rejects(buildCloudflare({root:temp}),/access must stay disabled/); checks++;
  }
} finally { await rm(temp, { recursive: true, force: true }); }

const config = JSON.parse((await readFile(join(root, 'cloudflare/web/wrangler.jsonc'), 'utf8')));
for (const file of ['wrangler.jsonc','wrangler.tigerfoundation.jsonc']) {
  const site = JSON.parse(await readFile(join(root, 'cloudflare/web', file), 'utf8'));
  eq(site.workers_dev, false, 'Deployments keep workers.dev disabled');
  eq(site.preview_urls, false, 'Version previews stay off');
  eq(site.assets.run_worker_first, true, 'Direct snapshot requests cannot bypass the Worker');
}
eq(config.assets.html_handling, 'none', 'Existing .html routes keep their paths');
eq(config.define['import.meta.url'], '"file:///api/worker.mjs"', 'The bundled snapshot adapter has a valid virtual file base');
ok(config.triggers.crons.length===1 && !config.d1_databases, 'One independent LP schedule with no public database binding');
ok(!Object.hasOwn(config.vars, 'AGENT_GATEWAY_SECRET'), 'The gateway credential remains a deployment secret');

console.log('Cloudflare website, caching, authentication and public asset boundaries: ' + checks + ' assertions passed.');
