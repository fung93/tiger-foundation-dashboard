// Both scheduled collectors must sample the same tokens, open positions and P&L.
import { positionFees, feeTotals, bookPnl } from './_core.mjs';
const round = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v * 1e8) / 1e8]));

export function appendLpSample(book, live, merkl, sampleTs, fees = positionFees(book, live.rows)) {
  const pnl = bookPnl(book, live.rows);
  /* each open position's own fees too, so its live APR can be measured over the last day */
  const pos = Object.fromEntries(Object.entries(fees).map(([k, t]) => [k, round(t)]));
  /* each open position's own PnL too, so the live page's Net line can follow exactly the
     positions open at the time it is drawn */
  const pp = {};
  for (const P of Object.values(book.positions)) {
    const row = live.rows[P.key];
    if (P.status === 'open' && row && typeof row.liquidity_usd === 'number') pp[P.key] = Math.round((row.liquidity_usd + P.out_usd - P.cost_usd) * 100) / 100;
  }
  book.fee_series.push({ ts: sampleTs, tokens: round(feeTotals(book, live.rows)), ...(pnl === null ? {} : { pnl_usd: pnl }), pos, pp,
    ...(merkl.reward_attribution_version ? { reward_attribution_version: merkl.reward_attribution_version } : {}),
    ...(merkl.reward_rollover_basis ? { reward_rollover_basis: merkl.reward_rollover_basis } : {}) });
}
