// Closed list of investment operations, no legacy sessions or data imports.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { createInvestorStore } from './_agent-store.mjs';
import { getAgentOrigin, httpError, json, publicError, readJson, requireSameOrigin, safeEqual } from './_agent-http.mjs';
import { AUTO_SCHEMA, automaticInputs, saveAutomaticControls } from './_agent-auto-state.mjs';
import { loadAgentContext } from './_agent-context.mjs';
import { riskReview } from './_agent-opportunities.mjs';
import { verifiedCloses } from './_agent-lp-replay.mjs';
import { chatAction, connectionRecord, verifyChatOnce } from './_investor-chat.mjs';
import { checkDialogue, replayRecord, replayUntil } from './_investor-replay.mjs';
import { positionSignals } from './_investor-facts.mjs';
import { INBOX, inboxView, updateInbox } from './_investor-alerts.mjs';
import { debtObservations } from './_investor-learning.mjs';
import { connected } from './_agent-openai.mjs';
import { analystAction, runAnalyst } from './_agent-analyst.mjs';

export const INVESTOR_PATH = '/api/agent-investor';
const SESSION_TTL = 7 * 86400;
const cookie = (res, token) => res.setHeader('set-cookie',
  'tiger_investor=' + token + '; HttpOnly; Secure; SameSite=Strict; Path=/api; Max-Age=' + (token ? SESSION_TTL : 0));
const sessionId = (key, token) => 'session:' + createHmac('sha256', key).update(token).digest('hex');
const ownerKey = env => typeof env.INVESTOR_ACCESS_KEY === 'string' &&
  env.INVESTOR_ACCESS_KEY.length >= 24 && env.INVESTOR_ACCESS_KEY.length <= 512 &&
  !safeEqual(env.INVESTOR_ACCESS_KEY, env.INVESTOR_OPENAI_KEY);

// Use the website's data handlers directly. The only reverse calls allowed
// across the binding are fixed internal GETs. Never forward a user request,
// cookies, authorization, or a call to the investor endpoint itself.
import { dataPaths } from './_investor-reads.mjs';
export function investorFetch(env, external = fetch) {
  if (!env.INVESTOR_DATA?.fetch) return external;
  return (url, init = {}) => {
    const target = new URL(url);
    if (target.origin !== env.INVESTOR_ORIGIN) return external(url, init);
    if (!dataPaths.has(target.pathname) || target.username || target.password || (init.method || 'GET') !== 'GET')
      throw Error('Invalid dashboard read.');
    const request = new Request(target, {signal:init.signal, redirect:'manual'});
    return typeof env.INVESTOR_DATA.readDashboard === 'function'
      ? env.INVESTOR_DATA.readDashboard(request)
      : env.INVESTOR_DATA.fetch(request);
  };
}

// Only these fields go to the calculators, never legacy provider credentials.
function analysisEnv(env) {
  return { AGENT_ORIGIN: env.INVESTOR_ORIGIN, AGENT_ANALYST_ENABLED: 'true', INVESTOR_LEARNING: true,
    OPENAI_API_KEY: env.INVESTOR_OPENAI_KEY };
}
function readiness(env) {
  let origin = false;
  try {
    const site = getAgentOrigin(analysisEnv(env));
    origin = site.startsWith('https://') ||
      (env.INVESTOR_LOCAL === true && ['127.0.0.1','localhost'].includes(new URL(site).hostname));
  } catch {}
  const storage = typeof env.INVESTOR_DB?.prepare === 'function' && typeof env.INVESTOR_DB?.batch === 'function';
  const monitor = typeof env.INVESTOR_REVIEWS?.create === 'function';
  return { origin, storage, monitor, owner: ownerKey(env), analyst: true, openaiKey: connected(analysisEnv(env)) };
}
// The release flag initializes only new state. A pause in D1 survives every
// future deploy. Neither an old access key nor an old model key is accepted.
async function initialize(env, store) {
  const db = env.INVESTOR_DB;
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS investor_state (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL, expires_at INTEGER)').bind(),
    db.prepare('CREATE INDEX IF NOT EXISTS investor_expiry ON investor_state(expires_at) WHERE expires_at IS NOT NULL').bind(),
  ]);
  await store.set('automation:controls', { schemaVersion: AUTO_SCHEMA, enabled: env.INVESTOR_START_ON_DEPLOY === 'true', revision: 1 }, { nx: true });
}
export function investorHandler(env, { clock = Date.now, fetcher = investorFetch(env), loadContext = loadAgentContext } = {}) {
  return async (req, res) => {
    try {
      const available = readiness(env), configured = available.origin && available.storage && available.owner;
      const publicState = { configured, authenticated: false, readiness: available };
      if (req.method === 'GET') {
        // Expiring readiness flags only. A configured key is not proof of a reply.
        // Never read the private report, cookies or a wallet on this path.
        available.chat = true;
        available.groundedChat = true;
        available.focusedChat = true;
        available.singleSidedLP = true;
        available.lpRangeComparisons = true;
        available.lpRangeChoice = true;
        available.defiDecisions = true;
        available.automaticLearning = true;
        available.notifications = true;
        available.openaiVerified = null;
        available.recentTick = null;
        if (available.storage) {
          try {
            const store = createInvestorStore(env.INVESTOR_DB, { now: clock });
            const keys = ['service:tick','service:inputs'];
            if (available.openaiKey && available.owner) keys.push(connectionRecord(analysisEnv(env)), replayRecord(analysisEnv(env)));
            const [tick, inputs, connection, check] = await store.getMany(keys);
            available.recentTick = tick === true;
            available.reviewInputs = typeof inputs === 'boolean' ? inputs : null;
            if (connection) available.openaiVerified = connection === 'verified';
            if (check) {
              // Strict boolean allowlist. No questions, answers or balances.
              available.lpCheckComplete = check.complete === true;
              for (const field of ['original','priced','verified','correct','natural','relevant','reviewed','restored','allReplies','someReplies']) {
                if (typeof check[field] === 'boolean') available['lpCheck'+field[0].toUpperCase()+field.slice(1)] = check[field];
              }
            }
          } catch { /* Initial startup can precede table creation. */ }
        }
        return json(res, 200, publicState);
      }
      if (req.method !== 'POST') return json(res, 405, { error: 'Use GET or POST.' });
      if (!configured) return json(res, 503, { ...publicState, error: 'Complete the private investment service setup.' });
      requireSameOrigin(req, analysisEnv(env));
      const body = await readJson(req, 8192);
      const store = createInvestorStore(env.INVESTOR_DB, { now: clock });
      const token = req.headers?.cookie?.match(/(?:^|;\s*)tiger_investor=([0-9a-f]{64})(?:;|$)/)?.[1];
      const key = token && sessionId(env.INVESTOR_ACCESS_KEY, token);
      if (body.action === 'logout') {
        cookie(res, '');
        if (key) await store.del(key);
        return json(res, 200, publicState);
      }
      if (body.action === 'login') {
        await initialize(env, store);
        const ip = String(req.socket?.remoteAddress || 'unknown').slice(0, 100);
        if (await store.increment('login:' + createHash('sha256').update(ip).digest('hex'), 900) > 8)
          throw httpError(429, 'Too many attempts. Wait 15 minutes before signing in.');
        if (!safeEqual(body.accessKey, env.INVESTOR_ACCESS_KEY)) throw httpError(401, 'Check your investment access key.');
        const next = randomBytes(32).toString('hex');
        await store.set(sessionId(env.INVESTOR_ACCESS_KEY, next), true, { ttlSeconds: SESSION_TTL });
        cookie(res, next);
        return json(res, 200, { authenticated: true });
      }
      if (!key || !await store.get(key)) {
        if (['status','badge'].includes(body.action)) return json(res, 200, publicState);
        throw httpError(401, 'Sign in to your investment agent.');
      }
      if (['conversation','ask','forget','clearChat'].includes(body.action)) {
        const conversation = await chatAction(body, { store, clock, fetcher, loadContext, session: key,
          env: analysisEnv(env), accessKey: env.INVESTOR_ACCESS_KEY });
        return json(res, 200, { conversation });
      }
      if (body.action === 'badge') {
        const { unread } = inboxView(await store.get(INBOX));
        return json(res, 200, { authenticated: true, unread });
      }
      if (body.action === 'markRead') {
        const owner = await store.lock('owner', 10);
        if (!owner) throw httpError(409, 'A risk check is finishing. Try again shortly.');
        try {
          const inbox = await store.get(INBOX);
          if (!inbox || !Number.isSafeInteger(body.through) || body.through < 1 || body.through > inbox.seq)
            throw httpError(400, 'Choose an existing notification.');
          inbox.read = Math.max(inbox.read, body.through);
          await owner.commit([{key:INBOX,value:inbox}]);
          return json(res, 200, {inbox:inboxView(inbox)});
        } finally { await owner.release(); }
      }
      if (body.action === 'tracking')
        await saveAutomaticControls(store, { enabled: body.enabled, expectedRevision: body.revision }, { now: clock() });
      if (body.action === 'status' || body.action === 'tracking') {
        const { controls, raw } = await automaticInputs(store, ['watch:last',INBOX]);
        return json(res, 200, { authenticated: true, watch: { controls, monitor: available.monitor, inbox: inboxView(raw[INBOX]), reading: raw['watch:last'] ?? null } });
      }
      if (body.action === 'analystStatus' || body.action === 'analystReview') {
        const controls = await store.get('automation:controls');
        if (!controls || (body.action === 'analystReview' && !controls.enabled))
          throw httpError(409, 'Start monitoring before requesting a review.');
        const result = await analystAction(body, { env: analysisEnv(env), store, clock, fetcher, loadContext,
          revision: controls.revision });
        return json(res, 200, result);
      }
      return json(res, 400, { error: 'Unknown investment request.' });
    } catch (error) {
      const safe = publicError(error);
      return json(res, safe.status, { error: safe.message });
    }
  };
}

// Independent risk checks never use OpenAI. Only a separately dispatched,
// current Workflow or an authenticated owner can initiate a paid review.
export async function scheduledCheck(env, { clock = Date.now, fetcher = investorFetch(env), loadContext = loadAgentContext } = {}) {
  const ready = readiness(env);
  const firstStart = env.INVESTOR_START_ON_DEPLOY === 'true';
  if (!ready.origin || !ready.storage || (!ready.owner && !firstStart)) return 'setup';
  const db = env.INVESTOR_DB;
  const store = createInvestorStore(db, { now: clock });
  if (!await db.prepare("SELECT 1 AS ready FROM sqlite_master WHERE type='table' AND name='investor_state'").bind().first()) {
    if (!firstStart) return 'inactive';
    await initialize(env, store);
  }
  let initial = await automaticInputs(store);
  if (firstStart && !initial.raw['automation:controls']) {
    await initialize(env, store);
    initial = await automaticInputs(store);
  }
  if (!initial.raw['automation:controls']?.enabled) return 'inactive';
  const revision = initial.controls.revision, bucket = Math.floor(clock() / 300000);
  if (await store.increment('watch:tick:' + bucket, 900) > 1) return 'duplicate';
  let risk, snapshot;
  try {
    snapshot = await loadContext({ origin: env.INVESTOR_ORIGIN, tracking: true, review: true, fetcher, now: clock, timeoutMs: 12000 });
    risk = riskReview(snapshot, initial.policy, initial.settings, clock());
  } catch {
    risk = { gate: 'incomplete', gaps: ['LP Book', 'Morpho'], loans: [] };
  }
  const owner = await store.lock('owner', 12);
  if (!owner) return 'busy';
  try {
    const check = await automaticInputs(store, ['watch:last','watch:yield',INBOX,'watch:debt']);
    if (check.controls.revision !== revision || !check.controls.enabled) return 'inactive';
    if (check.raw['watch:last']?.bucket >= bucket) return 'superseded';
    const prior = check.raw['watch:yield'];
    const signals = snapshot?.tracking?.enumerationComplete && !risk.gaps.includes('LP position') && !risk.gaps.includes('LP Book') ? positionSignals(snapshot, prior?.revision === revision ? prior.baseline : null, clock()) : null;
    const reading = { bucket, revision, at: clock(), risk, alerts: signals?.alerts || [] };
    // Keep just a dated, private summary of confirmed closes. It can explain
    // past performance during an outage, never validate a current quote.
    const previous = check.raw['watch:last'];
    if (previous?.revision === revision && previous.closed) reading.closed = previous.closed;
    if (snapshot?.tracking?.enumerationComplete && !risk.gaps.some(name=>name.startsWith('LP'))) {
      const rows = verifiedCloses(snapshot.tracking.closed, reading.at);
      if (rows.length) reading.closed = { at: reading.at, count: rows.length,
        beat: rows.filter(row=>row.edge>0).length, edge: rows.reduce((total,row)=>total+row.edge,0) };
      else delete reading.closed;
    }
    const debt = debtObservations(check.raw['watch:debt'], snapshot?.lending, revision, reading.at);
    await owner.commit([
      { key: INBOX, value: updateInbox(check.raw[INBOX], reading) },
      { key: 'watch:debt', value: debt },
      ...(signals ? [{ key: 'watch:yield', value: { revision, baseline: signals.baseline } }] : []),
      { key: 'watch:last', value: reading },
      { key: 'service:tick', value: true, ttlSeconds: 660 },
      // Readiness only. Never expose the report, positions or any risk level.
      { key: 'service:inputs', value: risk.gaps.length === 0, ttlSeconds: 660 },
    ]);
  } finally { await owner.release(); }
  if (!ready.monitor || !ready.owner) return 'risk_only';
  const id = 'investor-' + bucket + '-' + revision;
  await env.INVESTOR_REVIEWS.create({ id, params: { revision, bucket } });
  return 'queued';
}

export async function scheduledReview(env, params, { clock = Date.now, fetcher = investorFetch(env), loadContext = loadAgentContext } = {}) {
  const { revision, bucket } = params || {};
  if (!ownerKey(env) || !Number.isSafeInteger(revision) || revision < 1 ||
      !Number.isSafeInteger(bucket) || Math.floor(clock() / 300000) !== bucket) return 'expired';
  const store = createInvestorStore(env.INVESTOR_DB, { now: clock });
  const controls = await store.get('automation:controls');
  if (!controls?.enabled || controls.revision !== revision) return 'inactive';
  if (env.INVESTOR_START_ON_DEPLOY === 'true') {
    // A diagnostic outage must not interrupt the regular review schedule.
    try { await verifyChatOnce({ store, env: analysisEnv(env), fetcher, clock, revision }); } catch {}
  }
  const result = await runAnalyst({ env: analysisEnv(env), store, fetcher, clock, loadContext, revision });
  return result.status;
}

export async function scheduledDialogueCheck(env, params, step, {clock=Date.now,fetcher=investorFetch(env),loadContext=loadAgentContext}={}){
  if(clock()>=replayUntil||env.INVESTOR_ORIGIN!=='https://tiger-foundation-web.evalissol.workers.dev'||
    env.INVESTOR_START_ON_DEPLOY!=='true'||!ownerKey(env)||!connected(analysisEnv(env))||
    !Number.isSafeInteger(params?.revision)||!Number.isSafeInteger(params?.bucket))return;
  return checkDialogue(step,{store:createInvestorStore(env.INVESTOR_DB,{now:clock}),env:analysisEnv(env),
    accessKey:env.INVESTOR_ACCESS_KEY,clock,fetcher,loadContext,revision:params.revision,bucket:params.bucket});
}
