# LP Guide fee forecasts

## December 2026 update

The pool header retains the recorded pool-wide rate. The calculator shows
the full in-range fee rate and a separate next-day projection. Current fees
are zero while a position waits for entry. The price refresh still runs
every ten seconds, independently of five-minute history reads.

### How the projection works

- The UNI snapshot job appends pinned pool observations to
  `uni-pool-history.json`. Each row holds the source time, block, tick,
  active liquidity and, when verified at the same block, the two daily
  native fee-growth rates. The archive retains 31 days per pool with a
  1,024-row cap. It uses existing RPC results. The initial archive comes
  from 150 revisions of `uni-pools.json`. A full checkout can reproduce
  it with `node scripts/uni-pool-history.mjs --bootstrap`.
- The calculator uses the exact chain, pool, tier, ordered tokens and
  decimals. It selects one daily fee window nearest each 24-hour boundary
  within eight hours and values both tokens at the quote. With full data
  the 24-hour, 7-day and 30-day means carry 50%, 30% and 20% weight.
  The longer windows require at least 3 and 15 days respectively.
  Missing days reduce weights before normalization. The lower of this
  blend and the existing verified LP calibration applies. Older strong
  fees cannot raise the current rate. Swap-derived lower bounds retain
  their existing active rate.
- Fee growth per liquidity already reflects competition. For an added
  position of size P, the model averages L/(L+P) across observed active
  liquidity L at ticks inside the selected range, giving each sampled day
  equal weight. With at least three such observations, blend that result
  equally with today's dilution, capped at today's factor. This samples
  the liquidity visited by price. Unvisited ticks and intraday changes
  between snapshots remain unknown.
- Replay 24-hour tick changes from today's tick. Interpolate between
  observations, reject gaps longer than 12 hours and require complete
  paths from at least three distinct daily buckets. Give each bucket
  equal weight. Average time in range determines expected earnings.
  The separate probability measures paths that stayed inside for the
  whole day or entered a waiting range. It can miss brief crossings.
  An archive over a day old disables this adjustment.
- Cross daily time fractions with historical daily fee rates relative to
  their median. The low and high scenarios use the 20th and 80th percentiles,
  bounded around the expected rate. They assume independent fee and timing
  variation. They are illustrative scenarios with no guaranteed coverage.
  Every APR equals daily fees times 365 divided by initial capital.

### Comparing saved forecasts

The browser retains up to 100 forecasts after user edits or a pool link
copy. They stay in local storage on that site. The Clear button deletes
them. They cannot train the rate model or change LP Book. Each LP uses
the most recent unused forecast from before its mint within 24 hours,
with identical pool identity and ticks, and capital within 1%. Exclude
top-ups. Use the last complete LP Book fee observation 18–24 hours after
entry when available and settled, reconciled fee tokens at close. Scale
the expected daily amount to the measured time. Use quote-time prices for
both sides of the comparison. No wallet transactions are performed.

### Historical replay

Run `node scripts/audit-uni-forecast.mjs --detail` from a full checkout.
The following results use ledger revision `44354c9`. Reconstruct each
quote using its actual capital and ticks, with pool and LP Book commits
available before opening. These were reconstructed estimates. Browser
forecasts were unavailable for these earlier deposits. Two top-ups, three
entries without a sufficiently recent quote and one open LP were excluded.
All 30 closed LPs used Base UNI/USDC at 0.30%. Two earned 73% of the fees.

| Test | LPs | Actual | Previous estimate | Updated estimate | Previous error | Updated error |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Recorded active time supplied after closing | 30 | $38.57 | $42.18 | $41.69 | 19.98% | 19.20% |
| First day or earlier close | 29 | $12.53 | $22.57 | $9.72 | 99.72% | 66.60% |
| Extrapolated across actual holding periods | 30 | $38.57 | $56.35 | $34.41 | 52.47% | 33.43% |

Error is the sum of absolute individual dollar misses divided by total
actual fees. Only the first row isolates the conditional earning rate.
The other rows compare a full-time extrapolation of the previous rate
with the new range-aware projection. The first-day result was closer
for 22 of 29 positions. One multi-day position lacked an 18–24 hour mark.

The ten positions after the prior estimator release earned only $1.09.
Their first-day error remained 196.60%, down from 445.77%. One recorded
just one second in range. Sparse price observations, short holding times
and abrupt market changes limit precision. This retrospective evidence
does not validate BNB earnings or establish a future accuracy level.

## Original November 2026 estimate

The owner asks for a more accurate estimated APR only. Keep the current guide
and inputs; update the estimate itself. No new analytics cards or settings.
After the completed local implementation and tests, the owner explicitly
requested **push**, authorizing publication of this reviewed change.

- [x] Reconcile the baseline audit and inspect the existing live estimator.
- [x] Extract completed, settled same-pool LP earnings from the saved ledger.
- [x] Adjust the existing estimated fees/day and APR together, automatically.
- [x] Replay historical predictions using only ledger commits available before
  each position opened; target/future outcomes never enter its calibration.
- [x] Validate the native-unit model, receipt liquidity and accounting isolation.
- [x] Complete **126 browser assertions** across 320/375/1366 px, both languages
  and themes: automatic history adjustment, no new fields/cards, preserved edits
  and focus, independent live polling, failed-history recovery and zero income
  while a single-sided position is waiting.
- [x] `npm run check` passes all **100 suites**. The final shared-module imports
  also pass model/API/language checks and browser verification. Portfolio copies
  and `git diff --check` pass.

## Method

`uni-fee-model.mjs` extracts realized fee tokens from complete closed positions.
Use a single original deposit, zero remaining liquidity/owed principal, complete
range-time coverage and matching claimed/frozen native fees. Reject top-ups,
unpriced/incomplete records, unknown owners/assets, active positions and short
observations (less than 30 active minutes or a one-hour position lifespan).

Mint token amounts and the original ticks determine original liquidity without
assuming an entry price. Normalize actual fee tokens by liquidity and time in
range. Match the exact chain, pool, fee tier, token addresses and decimals. Price
both the historical and current native fee rates at the current verified quote.

Require at least three qualifying positions and six total active hours within
the last seven days. Take the median rate weighted by active time and recency
(three-day half-life). When the market's one-day fee rate is above this observed
rate, blend half current market and half historical rate. A weaker market rate
is never increased by older strong earnings. There is no fixed percentage APR
haircut or target fitted to a future position's payout.

Apply the existing deposit dilution and capital denominator to this adjusted
unit rate. This keeps fees/day and APR identical in basis for every amount/range.
Single-sided positions still earn zero before entering their usable range; their
while-active estimate uses the same adjustment. Pool-card 24-hour fee totals and
pool-wide APR remain observations, not personal-range forecasts.

Pools without enough verified personal history retain the existing estimate.
Partial swap lower bounds are not discounted again. Unknown/failed history does
not become a zero-yield observation. History expires on its own dates; a failed
refresh retains the last verified history without changing its source time.

The guide reads `/lpbook.json` independently at opening, every five minutes and
on return to the page. This does not wait on an archive scan or block its
10-second current-price refresh. Editing range/amount is preserved. The existing
source note briefly says when verified LP history is used; no new form fields.

## Historical validation

`scripts/fixtures/uni-apr-history.json` contains the twenty original real-range
inputs (nineteen closed, one open), original pre-entry pool readings, and the
exact history available from the latest saved LP Book commit before each entry.
The observed fee outcome is used only to score the prediction. All results use
the audit's same historical token-price basis and realized active seconds.

On all nineteen closed positions, weighted absolute dollar error / actual fees
falls from **76.13% to 33.25%**. Seven entries had enough past history for an
adjustment; five of these earned nonzero fees. On that subset the metric falls
from **86.68% to 33.83%**. Earlier insufficient-history estimates remain unchanged.

For the longest position #6651270, the in-range-adjusted fee projection falls
from **$18.33 to $12.56**, against **$10.25** observed on the common price basis.
Its conditional active APR falls from approximately **893% to 612%**. This is a
chronological historical replay from one Base pool, not a guarantee of future
income or a verified BNB forecast. It is not an independent untouched test set;
current market changes can still defeat a historically informed estimate.

`test-uni-fee-model.mjs` checks the actual receipt liquidity independently,
invalid/future/stale/cross-pool evidence, enough sample exposure, no inflation of
weak live rates, single-sided waiting, and unchanged capital/deposit/edge P&L.
Current result: **190 assertions**. Existing guide tests pass **292 + 2,264**
assertions, alongside the source-timestamp and language checks.

App/guide/core/model/translation references use **194**. Other modules keep their
versions. Existing financial JSON, LP Book v9 and historical claims/P&L remain
unchanged. This implementation adds no API, dependency, credential,
paid service or wallet permission.

Validation logs/screenshots are in
`/workspace/tiger-agent-validation/uni-apr-improvement/`. Publication is authorized;
the real deployment's cache/guide readings still require live verification.
