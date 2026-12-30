// Only the private Worker holds a database binding. This service operation has
// one fixed key, no customer-selected URL, SQL, table, or agent data.
import { savedBookValid } from '../api/_live-cache.mjs';

export const LP_STORE = 'https://checkpoint.internal/lp-book';
export const chains = ['katana', 'robinhood', 'base'];
export function covered(book) {
  const run = book?.runs?.at(-1);
  return Number.isSafeInteger(run?.ts) && run.ts > 0 && run.ts * 1000 <= Date.now() + 60000
    && !Object.keys(run.errors || {}).length
    && chains.every(key => run.behind?.[key] === 0 && Number.isSafeInteger(book.last_block?.[key]));
}

export async function lpStore(request, db) {
  const fail = status => new Response(null, {status});
  if (request.url !== LP_STORE || !db) return fail(403);
  const resume = request.headers.get('x-lp-job') === '1';
  try {
    if (request.method === 'GET') {
      // First installation is automatic. Public lookups never create tables.
      if (resume) await db.prepare(`CREATE TABLE IF NOT EXISTS lp_checkpoint (
        id INTEGER PRIMARY KEY CHECK (id=1), revision INTEGER NOT NULL, source_ts INTEGER NOT NULL,
        seed TEXT NOT NULL, published_seed TEXT, published TEXT, progress TEXT)`).bind().run();
      const record = await db.prepare(resume
        ? 'SELECT revision,source_ts,seed,published_seed,published,progress FROM lp_checkpoint WHERE id=1'
        : 'SELECT published_seed,published FROM lp_checkpoint WHERE id=1').bind().first();
      return Response.json(record || {revision:0});
    }
    if (!resume || request.method !== 'PUT') return fail(405);
    const {revision,sourceTs,seed,book,publish,windows} = await request.json();
    if (!Number.isSafeInteger(revision) || revision < 0 || !Number.isSafeInteger(sourceTs)
      || !/^[a-f0-9]{64}$/.test(seed) || !savedBookValid(book,9)
      || !chains.every(key => Number.isSafeInteger(book.last_block[key]))
      || (publish && (!covered(book) || book.runs.at(-1).ts <= sourceTs
        || book.fee_series?.at(-1)?.ts !== book.runs.at(-1).ts))) return fail(422);
    const data = JSON.stringify(publish ? book : {book,windows});
    if (new TextEncoder().encode(data).length > 950000) return fail(413);
    // A partial pass is resumable but never visible to a reader. A racing
    // invocation or an old deployment cannot roll back a newer writer.
    const result = await db.prepare(`INSERT INTO lp_checkpoint(id,revision,source_ts,seed,published_seed,published,progress)
      VALUES (1,1,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET revision=revision+1,
      source_ts=excluded.source_ts,seed=excluded.seed,progress=excluded.progress,
      published_seed=COALESCE(excluded.published_seed,lp_checkpoint.published_seed),
      published=COALESCE(excluded.published,lp_checkpoint.published)
      WHERE revision=? AND source_ts<=excluded.source_ts`)
      .bind(sourceTs,seed,publish ? seed : null,publish ? data : null,publish ? null : data,revision).run();
    return fail(result.meta.changes ? 204 : 409);
  } catch { return fail(503); }
}
