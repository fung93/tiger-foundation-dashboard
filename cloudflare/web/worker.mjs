import { lpSnapshot, refreshLpSnapshot } from './lp-snapshot.mjs';
import lpbook from '../../api/lpbook.mjs';
import vault from '../../api/vault.mjs';
import fables from '../../api/fables.mjs';
import morpho from '../../api/morpho.mjs';
import lp from '../../api/lp.mjs';
import strategy from '../../api/strategy.mjs';
import uni from '../../api/uni.mjs';
import katTrades from '../../api/kat-trades.mjs';
import vkat from '../../api/vkat.mjs';
import { invokeNodeHandler } from '../http.mjs';
import {withPublicReadContext,publicReadStats} from '../../api/_read-context.mjs';

const routes = new Map([
  ['/api/lpbook', lpbook], ['/api/vault', vault], ['/api/fables', fables],
  ['/api/morpho', morpho], ['/api/lp', lp], ['/api/strategy', strategy],
  ['/api/uni', uni], ['/api/kat-trades', katTrades], ['/api/vkat', vkat],
]);
const retiredRoutes = new Set(['/api/agent', '/api/agent-telegram', '/api/agent-monitor']);
const snapshotPaths = new Set([
  '/data.json', '/history.json', '/claims.json', '/positions.json', '/lpbook.json',
  '/morpho-history.json', '/strategy-ranges.json', '/kat-trades.json', '/vkat-votes.json',
  '/avkat-events.json', '/katana-revenue.json', '/uni-pools.json', '/uni-bnb-logs.json', '/uni-base-logs.json', '/uni-trades.json', '/uni-strategy.json',
]);

function snapshotReader(request, env) {
  const origin = new URL(request.url).origin;
  return (input, options = {}) => {
    const url = new URL(input, origin), method = options.method || 'GET';
    if (url.origin !== origin || !snapshotPaths.has(url.pathname) || !['GET', 'HEAD'].includes(method)) {
      throw Error('Invalid dashboard snapshot request.');
    }
    // The asset binding avoids a recursive public fetch of this Worker and
    // cannot forward owner cookies or private gateway headers.
    const source = new Request(url, { method, signal: options.signal });
    return url.pathname === '/lpbook.json' ? lpSnapshot(env,source) : env.ASSETS.fetch(source);
  };
}

function error(status, message, headers = {}) {
  return Response.json({ error: message }, { status, headers: {
    'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers,
  } });
}

// Service binding only. No public fallback, shared gateway password, legacy
// cookie, or client-selected upstream. Forward only the fields used for login.
async function privateService(request, env) {
  if (!['GET', 'POST'].includes(request.method)) return error(405, 'Use GET or POST.');
  if (!env.INVESTOR_SERVICE?.fetch) return error(503, 'Connect the investment service binding.');
  const headers = new Headers();
  for (const name of ['origin', 'sec-fetch-site', 'content-type', 'content-length', 'cf-connecting-ip']) {
    if (request.headers.has(name)) headers.set(name, request.headers.get(name));
  }
  const session = request.headers.get('cookie')?.split(';').map(s => s.trim())
    .find(s => /^tiger_investor=[0-9a-f]{64}$/.test(s));
  if (session) headers.set('cookie', session);
  try {
    const upstream = await env.INVESTOR_SERVICE.fetch(new Request(request, { headers, redirect: 'manual' }));
    if (!upstream.headers.get('content-type')?.startsWith('application/json') ||
        (upstream.status >= 300 && upstream.status < 400)) throw Error();
    const reply = new Headers({
      'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff', 'vary': 'Cookie, Origin',
    });
    const cookie = upstream.headers.get('set-cookie');
    if (cookie && /^tiger_investor=(?:[a-f0-9]{64})?; HttpOnly; Secure; SameSite=Strict; Path=\/api; Max-Age=\d+$/.test(cookie))
      reply.set('set-cookie', cookie);
    if (upstream.status === 404) return error(503, 'Deploy the current private investment service.');
    return new Response(upstream.body, { status: upstream.status, headers: reply });
  } catch {
    return error(503, 'The investment service is unavailable.');
  }
}

function cacheRequest(request, env) {
  const url = new URL(request.url);
  url.searchParams.delete('t');
  url.searchParams.set('_deployment', env.DEPLOYMENT?.id || 'local');
  url.searchParams.sort();
  return new Request(url, { method: 'GET' });
}

function cacheSeconds(response) {
  const policy = response.headers.get('cache-control') || '';
  if (response.status !== 200 || response.headers.has('set-cookie') || /private|no-store|no-cache/i.test(policy)) return 0;
  const seconds = Number(policy.match(/(?:^|,)\s*s-maxage=(\d+)/i)?.[1]);
  return seconds > 0 ? Math.min(300, seconds) : 0;
}

function forClient(response, method) {
  const headers = new Headers(response.headers);
  headers.delete('cache-tag');
  headers.set('cache-control', 'no-store');
  return new Response(method === 'HEAD' ? null : response.body, { status: response.status, headers });
}

export function createDashboardWorker({ handlers = routes, cache } = {}) {
  return {
    scheduled(_event, env, context) {
      const run = refreshLpSnapshot(env).then(state => console.log('LP checkpoint',state))
        .catch(() => { throw Error('LP history refresh failed.'); });
      context.waitUntil(run);
      return run;
    },
    async fetch(request, env, context) {
      const url = new URL(request.url);
      if (url.pathname === '/lpbook.json') {
        if (!['GET','HEAD'].includes(request.method)) return error(405,'Read-only endpoint.');
        return lpSnapshot(env, request);
      }
      if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
      if (retiredRoutes.has(url.pathname)) return error(410, 'This agent has been retired.');
      if (url.pathname === '/api/agent-investor') return privateService(request, env);
      const headers = new Headers(request.headers);
      // These are platform-owned values in the original Node deployment.
      headers.set('host', url.host);
      headers.set('x-forwarded-host', url.host);
      headers.set('x-forwarded-proto', url.protocol.slice(0, -1));
      const forwarded = new Request(request, { headers });
      const handler = handlers.get(url.pathname);
      if (!handler) return error(404, 'API route not found.');
      if (!['GET', 'HEAD'].includes(request.method)) return error(405, 'Read-only endpoint.', { allow: 'GET, HEAD' });
      const key = cacheRequest(request, env);
      const shared = cache || globalThis.caches?.default;
      const hit = await shared?.match(key).catch(() => null);
      if (hit) return forClient(hit, request.method);
      // Cloudflare associates active I/O with its originating invocation. A
      // second visitor must not await a Response owned by a cancelled request.
      // Pool history may also read one static log checkpoint and perform
      // a cache lookup and write. Leave space for the normal GET cache.
      const poolHistory=url.pathname==='/api/uni'&&!url.searchParams.has('view');
      const vaultHistory=url.pathname==='/api/vkat'&&url.searchParams.get('view')==='compounding';
      const lpStoreRead = env.INVESTOR_SERVICE?.fetch && (['/api/lp','/api/lpbook','/api/vault'].includes(url.pathname)
        || url.pathname==='/api/uni' && url.searchParams.get('view')==='strategy');
      const limit = poolHistory||vaultHistory ? 44 : url.pathname==='/api/lp' ? 45 : 46;
      const response = await withPublicReadContext(env,async () => {
        try {
          const response = await invokeNodeHandler(handler,
            new Request(forwarded, { method: 'GET' }), { privateResponse: false,
              snapshotFetch: snapshotReader(request, env) });
          response.headers.set('x-dashboard-upstream-requests',String(publicReadStats().used));
          const seconds = cacheSeconds(response);
          if (seconds) response.headers.set('x-dashboard-complete', '1');
          if (seconds && shared) {
            const stored = new Response(response.clone().body, { status: response.status, headers: response.headers });
            stored.headers.set('cache-control', 'public, max-age=' + seconds);
            const save = shared.put(key, stored).catch(() => {});
            if (context?.waitUntil) context.waitUntil(save); else await save;
          }
          return response;
        } catch {
          return error(502, 'The live reading could not be refreshed.');
        }
      },{limit:limit - (lpStoreRead ? 1 : 0)});
      return forClient(response, request.method);
    },
  };
}

export default createDashboardWorker();
