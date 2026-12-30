import { LP_STORE, lpStore } from './lp-store.mjs';
import { invokeNodeHandler } from './http.mjs';
import { investorHandler, INVESTOR_PATH, scheduledCheck } from '../api/_investor.mjs';

const failure = (status, error) => Response.json({ error }, { status, headers: {
  'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff',
} });

export function createInvestmentWorker(options = {}) {
  return {
    async fetch(request, env) {
      if (request.url === LP_STORE) return lpStore(request, env.INVESTOR_DB);
      const url = new URL(request.url);
      if (url.pathname !== INVESTOR_PATH) return failure(410, 'This agent has been retired.');
      if (url.origin !== env.INVESTOR_ORIGIN) return failure(403, 'Open the agent through your dashboard.');
      try {
        return await invokeNodeHandler(investorHandler(env, options), request);
      } catch (error) {
        return failure([408, 413].includes(error?.status) ? error.status : 503, 'Unable to read this investment request.');
      }
    },
    scheduled(_event, env, context) {
      const pending = scheduledCheck(env, options).catch(() => { throw Error('Investment monitoring failed.'); });
      context.waitUntil(pending);
      return pending;
    },
  };
}

export default createInvestmentWorker();
