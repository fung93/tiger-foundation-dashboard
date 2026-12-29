// Test fixture for the former deployment. No production entry point.
/* Free-plan agent runtime. The dashboard uses a first-party authenticated relay;
   Telegram and Cron call the same private service and D1 state here. */
import { createAgentHandler } from '../../api/agent.mjs';
import { createTelegramHandler } from '../../api/agent-telegram.mjs';
import { createMonitorHandler } from '../../api/agent-monitor.mjs';
import { safeEqual } from '../../api/_agent-http.mjs';
import { dispatchPortfolioReview } from '../../api/_agent-review-dispatch.mjs';
import { dispatchAutomaticObservation } from '../../api/_agent-auto-state.mjs';

import { invokeNodeHandler } from '../../cloudflare/http.mjs';
export { invokeNodeHandler as invokeAgentHandler } from '../../cloudflare/http.mjs';

function reply(status, message) {
  return new Response(JSON.stringify({ error: message }), { status, headers: {
    'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store, max-age=0',
    'x-content-type-options': 'nosniff',
  } });
}

export function createAgentWorker({ agentFactory = createAgentHandler, telegramFactory = createTelegramHandler,
  monitorFactory = createMonitorHandler, reviewRunner = dispatchPortfolioReview, observationRunner = dispatchAutomaticObservation, report = message => console.error(message) } = {}) {
  return {
    async fetch(request, env) {
      try {
        const path = new URL(request.url).pathname;
        let factory, workerOrigin;
        if (path === '/api/agent') {
          if (typeof env.AGENT_GATEWAY_SECRET !== 'string' || env.AGENT_GATEWAY_SECRET.length < 24)
            return reply(503, 'The private agent gateway is not configured.');
          if (!safeEqual(request.headers.get('x-agent-gateway-secret') || '', env.AGENT_GATEWAY_SECRET))
            return reply(401, 'The agent gateway request could not be verified.');
          factory = agentFactory;
          workerOrigin = new URL(request.url).origin;
        } else if (path === '/api/agent-telegram') {
          if (!env.TELEGRAM_BOT_TOKEN || typeof env.TELEGRAM_WEBHOOK_SECRET !== 'string' || env.TELEGRAM_WEBHOOK_SECRET.length < 24)
            return reply(503, 'Telegram is not configured.');
          if (!safeEqual(request.headers.get('x-telegram-bot-api-secret-token') || '', env.TELEGRAM_WEBHOOK_SECRET))
            return reply(401, 'Telegram request could not be verified.');
          factory = telegramFactory;
        } else if (path === '/api/agent-monitor') {
          if (typeof env.CRON_SECRET !== 'string' || env.CRON_SECRET.length < 24) return reply(503, 'Monitoring is not configured.');
          if (!safeEqual(request.headers.get('authorization') || '', 'Bearer ' + env.CRON_SECRET))
            return reply(401, 'Monitoring request could not be verified.');
          factory = monitorFactory;
        }
        else return reply(404, 'Agent route not found.');
        return await invokeNodeHandler(factory({ env, ...(workerOrigin ? { workerOrigin } : {}) }), request);
      } catch (error) {
        return reply(error?.status === 413 ? 413 : error?.status === 408 ? 408 : 503,
          error?.status === 413 ? 'The agent request is too large.' : error?.status === 408
            ? 'The agent request body timed out.' : 'The agent is temporarily unavailable. Please try again later.');
      }
    },
    scheduled(_event, env, context) {
      const run = (async () => {
        if (typeof env.CRON_SECRET !== 'string' || env.CRON_SECRET.length < 24) {
          report('Agent monitoring is not configured.');
          return;
        }
        // Internal invocation uses the same authenticated monitor, without an
        // external self-fetch or a separate paid scheduler/runner.
        const request = new Request('https://agent.internal/api/agent-monitor', { method: 'POST',
          headers: { authorization: 'Bearer ' + env.CRON_SECRET, 'content-type': 'application/json' }, body: '{}' });
        let response;
        try { response = await invokeNodeHandler(monitorFactory({ env }), request); }
        catch { /* Dispatch independent observations even if the monitor throws. */ }
        // Pure dispatch uses no D1 query in this invocation. A bot delivery
        // outage must not stop independently collected portfolio observations.
        try { await observationRunner({env}); }
        catch { report('Automatic observation dispatch needs recovery on the next tick.'); }
        if (!response?.ok) throw Error('Agent monitoring did not complete.');
        // Only queue here. Full analysis runs in separate bounded Workflow
        // invocations, keeping both CPU and D1 calls out of the risk tick.
        try { await reviewRunner({ env, monitoringSucceeded: true }); }
        catch { report('The strategy review did not complete; its durable checkpoint will be checked on the next tick.'); }
      })().catch(() => {
        report('Agent monitoring did not complete; the next scheduled check can retry.');
        throw Error('Agent monitoring did not complete.');
      });
      if (context?.waitUntil) context.waitUntil(run);
      return run;
    },
  };
}
