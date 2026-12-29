// Prove retirement at both the UI and public API boundaries.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { invokeNodeHandler } from '../cloudflare/http.mjs';
import worker from '../cloudflare/worker.mjs';

for (const name of ['agent.html','agent.js','agent-analyst.mjs','cloudflare/runtime.mjs','cloudflare/worker.mjs']) {
  const source = readFileSync(new URL('../' + name, import.meta.url),'utf8');
  assert.doesNotMatch(source,/TELEGRAM_BOT_TOKEN|agentTelegram|agentPair|agent-message|telegramConnect|\/api\/agent-telegram|Workers AI|Qwen/i);
}
for (const name of ['agent', 'agent-telegram', 'agent-monitor']) {
  const handler = (await import('../api/' + name + '.mjs')).default;
  for (const method of ['GET','POST']) {
    const req = new Request('https://retired.test/api/' + name,{method});
    for (const res of [await invokeNodeHandler(handler,req), await worker.fetch(req,{})]) {
      assert.equal(res.status,410);
      assert.match(res.headers.get('cache-control'),/no-store/);
      assert.deepEqual(await res.json(),{error:'This agent has been retired.'});
    }
  }
}
console.log('Former chat, Telegram and monitor routes cannot run.');
