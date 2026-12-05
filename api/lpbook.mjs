/* ============================================================================
   api/lpbook — every card on the LP book page, finished.

   The ledger on disk (lpbook.json) is moved forward by the Action every six
   hours. That is too slow on its own: re-ranging is exactly when the page gets
   looked at. So each request carries the book the rest of the way to the head of
   every chain in memory — the same code the Action runs, so what the page shows
   now is what the ledger will say after the next run — then values it all at
   live prices.
   ========================================================================== */
import { merklLp, advanceBook, bookLiveRows, livePrices, bookView, BOOK_VERSION, V3, FABLES, CFG } from './_core.mjs';
import { createLiveCache, requestOrigin, fetchJSON, lpViewComplete, responseHeaders, savedBookValid } from './_live-cache.mjs';
import { compactLPPositions } from '../portfolio-core.mjs';
import { attributeLPPerformance } from '../agent-performance.mjs';
import { readPositionCostEvidence } from './_agent-cost-reader.mjs';
import {createHash} from 'node:crypto';
import {buildUniLPAccounting} from '../uni-accounting.mjs';
import { readBasePortfolio } from './_base-portfolio.mjs';
import {withReadAllowance} from './_read-context.mjs';

const readLive = createLiveCache({ complete: lpViewComplete });
const readUni = createLiveCache({ttlMs:3000,complete:view=>view?.uni?.complete===true});
const checkpoints = new Map();
const readBase = createLiveCache({ complete: view => view?.complete === true });

async function readBook(origin, {uniOnly=false,snapshotFetch}={}) {
  const source = await fetchJSON(origin + '/lpbook.json', {fetcher:snapshotFetch});
  if (!savedBookValid(source, BOOK_VERSION)) throw new Error('The saved LP book is unavailable or malformed.');
  const identity = JSON.stringify(source);
  const checkpointKey=uniOnly?origin+'|uni':origin;
  if(uniOnly&&CFG.wallets.some(w=>!source.wallets.includes(w.address.toLowerCase())))throw Error('The saved UNI wallet registry needs updating.');
  let checkpoint = checkpoints.get(checkpointKey);
  if (!checkpoint || checkpoint.identity !== identity) {
    const book = { ...source };
    // A committed snapshot starts a new warm-instance provenance boundary.
    delete book.reward_rollover_anchor;
    // Rotate cold starts too: repeated requests routed to fresh isolates must
    // not always put the same chain last. Warm instances continue from here.
    checkpoint = { identity, book, nextChain:snapshotFetch&&!uniOnly?Math.floor(Date.now()/15000)%V3.length:0 };
    checkpoints.set(checkpointKey, checkpoint);
    if (checkpoints.size > 8) checkpoints.delete(checkpoints.keys().next().value);
  }
  const rawMerkl = uniOnly?undefined:await merklLp();
  /* Resume a warm function's validated ledger instead of replaying the same six-hour
     backlog on every page poll. A new committed snapshot replaces the checkpoint whole;
     advanceBook itself rolls back a failed chain while retaining successful chains. */
  const windows=checkpoint.windowBlocks||{base:50000,robinhood:100000},previous=checkpoint.book;
  const chainKeys=V3.map(ch=>ch.key),first=checkpoint.nextChain||0;
  const order=snapshotFetch&&!uniOnly?[...chainKeys.slice(first),...chainKeys.slice(0,first)]:undefined;
  if(order)checkpoint.nextChain=(first+1)%chainKeys.length;
  const { book: now, errors, behind, merkl = rawMerkl,syncingHistory=[] } = await withReadAllowance(uniOnly?28:22,()=>advanceBook(previous,
    { merkl: rawMerkl, maxWindows: snapshotFetch&&!uniOnly?1:4, ranges: 'new', ...(uniOnly?{onlyChains:['base']}:{}),
      ...(order?{chainOrder:order}:{}),
      ...(snapshotFetch?{windowBlocks:windows}:{}) }));
  if(snapshotFetch){
    checkpoint.windowBlocks={...windows};
    for(const chain of ['base','robinhood']){
      if(errors[chain]&&/query limit|block range|log.*limit/i.test(errors[chain]))
        checkpoint.windowBlocks[chain]=Math.max(1,Math.floor(windows[chain]/4));
      else if(!errors[chain]&&behind[chain]>0&&now.last_block[chain]>previous.last_block[chain])
        checkpoint.windowBlocks[chain]=Math.min(V3.find(ch=>ch.key===chain).logSpan,windows[chain]*2);
    }
  }
  // Concurrent requests can finish in either order. Publish only a complete
  // ledger whose chain cursors do not roll back the already verified checkpoint.
  if(Object.entries(checkpoint.book.last_block).every(([key,block])=>(now.last_block[key]??-1)>=block))checkpoint.book=now;
  const reads=uniOnly?{...now,positions:Object.fromEntries(Object.entries(now.positions).filter(([,p])=>p.chain==='base')),tokens:Object.fromEntries(Object.entries(now.tokens).filter(([,t])=>t.chain==='base'))}:now;
  const [live, prices] = await Promise.all([bookLiveRows(reads), livePrices(reads, merkl?.token_price)]);
  const view = bookView(now, {
    rows: live.rows, prices, merkl,
    errors: { ...errors, ...Object.fromEntries(Object.entries(live.errors).map(([k, v]) => [k + ' (live)', v])),
      ...(merkl?.error && !errors.merkl ? { merkl: 'rewards could not be read' } : {}) },
    behind,
  });
  view.generated = new Date().toISOString();
  if(syncingHistory.length)view.health.syncing_history=syncingHistory;
  view.position_data = compactLPPositions(now, live.rows, { generated: view.generated,
    contracts: { ...Object.fromEntries(V3.map(chain => [chain.key, chain.npm])), fables: FABLES.ramp } });
  for (const position of view.position_data) {
    position.performance = (view.position_metrics || []).find(metric => metric.chain === position.chain
      && metric.owner === position.owner && metric.id === String(position.id)) || null;
    const original=now.positions[position.chain+':'+position.id];
    if(original&&position.performance){
      const row=(view.live||[]).find(row=>row.chain===position.chain&&String(row.id).replace(/^#/,'')===String(position.id));
      position.performance.attribution=attributeLPPerformance({position:{...original,contract:position.contract},metric:position.performance,
        comparison:row?.comparison,observedAt:view.generated});
      position.performance.attribution.capitalVersion=createHash('sha256').update(JSON.stringify([original.deposits,original.withdrawals,original.wallet,
        original.transferred,original.at_start])).digest('hex');
    }
  }
  view.uni = buildUniLPAccounting(now,view);
  return view;
}

export default async function handler(req, res) {
  responseHeaders(res);
  try {
    const origin = requestOrigin(req);
    const query=req.query||Object.fromEntries(new URL(req.url||'/','https://dashboard.invalid').searchParams);
    if (query.view === 'base-portfolio') {
      const base = await readBase(origin, () => readBasePortfolio());
      responseHeaders(res, base.complete);
      return res.status(200).end(JSON.stringify(base));
    }
    if(query.scope==='uni'){
      const view=await readUni(origin,()=>readBook(origin,{uniOnly:true,snapshotFetch:req.snapshotFetch}));
      res.setHeader('cache-control',view.uni?.complete?'public, max-age=0, s-maxage=3, must-revalidate':'no-store');
      return res.status(200).end(JSON.stringify(view));
    }
    const view = await readLive(origin, () => readBook(origin,{snapshotFetch:req.snapshotFetch}));
    if(query.view==='cost-evidence'){
      res.setHeader('cache-control','no-store');
      const result=await readPositionCostEvidence({book:checkpoints.get(origin)?.book,chain:query.chain,positionId:query.positionId});
      return res.status(200).end(JSON.stringify(result));
    }
    responseHeaders(res, lpViewComplete(view));
    res.status(200).end(JSON.stringify(view));
  } catch (e) {
    res.status(502).end(JSON.stringify({ error: String((e && e.message) || e) }));
  }
}
