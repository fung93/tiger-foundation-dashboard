// The repository holds long-term history. Scheduled reads bridge delays in
// GitHub Actions and share their verified result across cold Worker instances.
import { createHash } from 'node:crypto';
import { advanceBook, bookLiveRows, merklLp, rpc, V3, CFG, BOOK_VERSION } from '../../api/_core.mjs';
import { savedBookValid } from '../../api/_live-cache.mjs';
import { appendLpSample } from '../../api/_lp-sample.mjs';
import { withPublicReadContext } from '../../api/_read-context.mjs';
import { LP_STORE, chains, covered } from '../lp-store.mjs';

const asset = 'https://dashboard.invalid/lpbook.json';
const digest = text => createHash('sha256').update(text).digest('hex');
const runAt = book => book?.runs?.at(-1)?.ts || 0;
const valid = book => savedBookValid(book,BOOK_VERSION) && book.started?.ts && runAt(book)
  && chains.every(key => Number.isSafeInteger(book.last_block[key]));
const compatible = (a,b) => valid(b) && a.started.ts === b.started.ts
  && JSON.stringify(a.wallets) === JSON.stringify(b.wallets);
const caughtUp = (a,b) => chains.every(key => a.last_block[key] >= b.last_block[key]);

async function load(env, job) {
  const reply = await env.INVESTOR_SERVICE.fetch(new Request(LP_STORE, {
    headers: job ? {'x-lp-job':'1'} : {}, signal:AbortSignal.timeout(job ? 10000 : 2200), redirect:'manual'
  }));
  if (!reply.ok) throw Error('LP checkpoint store unavailable');
  return reply.json();
}

function select(source, record, seed, book = record.published && JSON.parse(record.published)) {
  // A complete new repository export takes precedence. Never graft samples
  // onto a different ledger or replace good history with an unfinished export.
  return valid(source) && compatible(source,book) && covered(book)
    && (!covered(source) || (record.published_seed === seed && runAt(book) > runAt(source) && caughtUp(book,source))) ? book : source;
}

export async function lpSnapshot(env, request) {
  const source = await env.ASSETS.fetch(new Request(new URL('/lpbook.json',request.url),{signal:request.signal}));
  if (!source.ok || !env.INVESTOR_SERVICE?.fetch) return source;
  let body = await source.text(), origin = 'repository', automaticAt;
  try {
    const record = await load(env,false);
    if (record.published) {
      const seed = JSON.parse(body), book = JSON.parse(record.published);
      if (compatible(seed,book) && covered(book)) automaticAt = runAt(book);
      if (select(seed,record,digest(body),book) !== seed) { body = record.published; origin = 'cloudflare'; }
    }
  } catch { /* The repository remains readable, with its real date and status. */ }
  return new Response(request.method === 'HEAD' ? null : body,{headers:{
    'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-lp-snapshot':origin,
    ...(automaticAt ? {'x-lp-automatic-at':String(automaticAt)} : {}),
    'x-content-type-options':'nosniff'
  }});
}

async function checkBlocks(book) {
  // A provider can report zero backlog while serving a frozen head.
  await Promise.all(V3.map(async chain => {
    const height = book.last_block[chain.key], tag = '0x' + height.toString(16);
    const block = await rpc(chain.rpc,'eth_getBlockByNumber',[tag,false]);
    const age = Date.now() - Number(block?.timestamp) * 1000;
    if (Number(block?.number) !== height || !Number.isFinite(age) || age < -30000 || age > 180000)
      throw Error('Chain head is stale');
  }));
}

export async function refreshLpSnapshot(env, {
  advance = advanceBook, rewards = merklLp, rows = bookLiveRows, check = checkBlocks
} = {}) {
  const response = await env.ASSETS.fetch(new Request(asset));
  if (!response.ok) throw Error('LP repository snapshot unavailable');
  const raw = await response.text(), seed = digest(raw), source = JSON.parse(raw);
  if (!valid(source) || CFG.wallets.some(w => !source.wallets.includes(w.address.toLowerCase())))
    throw Error('LP registry needs a repository refresh');
  const state = await load(env,true), published = select(source,state,seed), sourceTs = runAt(source);
  if (state.source_ts > sourceTs) return 'superseded';
  // Prime an empty store on its first tick, even after a same-day archive release.
  if (state.published && covered(published) && Date.now()-runAt(published)*1000 < 15*60000) return 'current';
  const pending = state.seed === seed && state.progress && JSON.parse(state.progress);
  const base = state.published_seed === seed ? published : source;
  const resume = pending && compatible(base,pending.book) && caughtUp(pending.book,base);
  const previous = resume ? pending.book : base;
  const windows = resume ? pending.windows : Object.fromEntries(V3.map(c=>[c.key,c.logSpan]));
  return withPublicReadContext(env,async () => {
    const reward = await rewards();
    if (!reward || reward.error) return 'waiting for rewards';
    // Rotate the first chain so even a long outage can be recovered within
    // bounded invocations. advanceBook rolls back each unsuccessful window.
    const i = state.revision % chains.length;
    // The historical curves are read-only during log replay. Avoid cloning
    // them into every per-chain rollback buffer on the Worker.
    const {fee_series,apr_series,...ledger} = previous;
    const {book,errors,behind,merkl} = await advance(ledger,{merkl:reward,ranges:true,
      persistRollovers:true,maxWindows:1,catchupRounds:2,windowBlocks:windows,
      chainOrder:[...chains.slice(i),...chains.slice(0,i)]});
    book.fee_series = fee_series;
    if (apr_series) book.apr_series = apr_series;
    delete book.reward_rollover_anchor;
    if (!compatible(source,book) || !caughtUp(book,previous)) throw Error('Invalid LP replay');
    for (const {key,logSpan} of V3) {
      if (errors[key] && /query limit|block range|log.*limit|exceed.*limit|too many results|response size/i.test(errors[key]))
        windows[key] = Math.max(1,Math.floor(windows[key]/2));
      else if (!errors[key] && behind[key]>0) windows[key] = Math.min(logSpan,windows[key]*2);
    }
    let publish = false;
    if (!Object.keys(errors).length && merkl && !merkl.error && chains.every(k => behind[k]===0)
      && (!covered(published) || chains.every(k=>book.last_block[k]>published.last_block[k]))) {
      try {
        await check(book);
        const live = await rows(book);
        if (!Object.keys(live.errors).length && Object.values(book.positions).every(p=>
          p.status!=='open' || Number.isFinite(live.rows[p.key]?.liquidity_usd))) {
          const ts = Math.floor(Date.now()/1000);
          appendLpSample(book,live,merkl,ts);
          // Keep the seed intact and cap temporary samples if GitHub is offline for days.
          if (book.fee_series.length > source.fee_series.length+192) book.fee_series.splice(source.fee_series.length,1);
          book.runs = book.runs.concat({ts,behind}).slice(-30);
          publish = true;
        }
      } catch { /* Save only the verified cursor progress and retry on the next tick. */ }
    }
    const result = await env.INVESTOR_SERVICE.fetch(new Request(LP_STORE,{method:'PUT',
      headers:{'x-lp-job':'1','content-type':'application/json'},redirect:'manual',
      body:JSON.stringify({revision:state.revision,sourceTs,seed,publish,book,windows})}));
    if (result.status===409) return 'superseded';
    if (!result.ok) throw Error('LP checkpoint could not be saved');
    return publish ? 'published' : 'recovering';
  }, {limit:44});
}
