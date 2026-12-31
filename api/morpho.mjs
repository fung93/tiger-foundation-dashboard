/* The lending page's live read. Historical observations remain immutable in
   morpho-history.json; the browser requests that separately. */
import { readMorpho } from '../morpho-core.mjs';
import {publicReadFetch,safeRpcMessage} from './_read-context.mjs';

export default async function handler(req, res) {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('cache-control', 's-maxage=10, stale-while-revalidate=5');
  res.setHeader('content-type', 'application/json; charset=utf-8');
  const view = req.query?.view ?? new URL(req.url || '/','https://local.invalid').searchParams.get('view');
  try { res.status(200).end(JSON.stringify(await readMorpho({includeEth:view==='positions',fetcher:publicReadFetch,errorMessage:safeRpcMessage}))); }
  catch (e) { res.status(502).end(JSON.stringify({ error: String(e?.message || e) })); }
}
