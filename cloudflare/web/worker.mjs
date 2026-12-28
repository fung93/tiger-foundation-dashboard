/* Public assets are served directly by Cloudflare. Only API paths invoke this Worker. */
import lpbook from '../../api/lpbook.mjs';
import vault from '../../api/vault.mjs';
import fables from '../../api/fables.mjs';
import morpho from '../../api/morpho.mjs';
import lp from '../../api/lp.mjs';
import strategy from '../../api/strategy.mjs';
import uni from '../../api/uni.mjs';
import katTrades from '../../api/kat-trades.mjs';
import vkat from '../../api/vkat.mjs';
import { forwardAgentRequest } from '../../api/_agent-gateway.mjs';
import { invokeNodeHandler } from '../http.mjs';
import {withPublicReadContext,publicReadStats} from '../../api/_read-context.mjs';

const routes = new Map([
  ['/api/lpbook', lpbook], ['/api/vault', vault], ['/api/fables', fables],
  ['/api/morpho', morpho], ['/api/lp', lp], ['/api/strategy', strategy],
  ['/api/uni', uni], ['/api/kat-trades', katTrades], ['/api/vkat', vkat],
]);
const privateRoutes = new Set(['/api/agent', '/api/agent-telegram', '/api/agent-monitor']);
const snapshotPaths = new Set([
  '/data.json', '/history.json', '/claims.json', '/positions.json', '/lpbook.json',
  '/morpho-history.json', '/strategy-ranges.json', '/kat-trades.json', '/vkat-votes.json',
  '/avkat-events.json', '/katana-revenue.json', '/uni-pools.json', '/uni-bnb-logs.json', '/uni-base-logs.json', '/uni-trades.json', '/uni-strategy.json',
]);

function snapshotReader(request, assets) {
  const origin = new URL(request.url).origin;
  return (input, options = {}) => {
    const url = new URL(input, origin), method = options.method || 'GET';
    if (url.origin !== origin || !snapshotPaths.has(url.pathname) || !['GET', 'HEAD'].includes(method)) {
      throw Error('Invalid dashboard snapshot request.');
    }
    // The asset binding avoids a recursive public fetch of this Worker and
    // cannot forward owner cookies or private gateway headers.
    return assets.fetch(new Request(url, { method, signal: options.signal }));
  };
}

function error(status, message, headers = {}) {
  return Response.json({ error: message }, { status, headers: {
    'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers,
  } });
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
    async fetch(request, env, context) {
      const url = new URL(request.url);
      if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
      const headers = new Headers(request.headers);
      // These are platform-owned values in the original Node deployment.
      headers.set('host', url.host);
      headers.set('x-forwarded-host', url.host);
      headers.set('x-forwarded-proto', url.protocol.slice(0, -1));
      const forwarded = new Request(request, { headers });
      if (privateRoutes.has(url.pathname)) {
        try {
          return await invokeNodeHandler(async (req, res) => {
            const fetcher = async (input, options) => {
              const send = env.AGENT_SERVICE?.fetch
                ? (target, init) => env.AGENT_SERVICE.fetch(target, init) : fetch;
              const response = await send(input, { ...options, redirect: 'manual' });
              if (response.status >= 300 && response.status < 400) throw Error('Agent redirect refused.');
              return response;
            };
            if (!await forwardAgentRequest(req, res, { env, fetcher })) {
              res.status(503).json({ error: 'The private agent connection has not been configured.' });
            }
          }, forwarded);
        } catch (failure) {
          return error(failure?.status || 503, failure?.expose ? failure.message : 'The agent is temporarily unavailable.');
        }
      }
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
      const response = await withPublicReadContext(env,async () => {
        try {
          const response = await invokeNodeHandler(handler,
            new Request(forwarded, { method: 'GET' }), { privateResponse: false,
              snapshotFetch: snapshotReader(request, env.ASSETS) });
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
      },{limit:poolHistory||vaultHistory?44:url.pathname==='/api/lp'?45:46});
      return forClient(response, request.method);
    },
  };
}

export default createDashboardWorker();
