# UNI liquidity guide — review and release

The original page and previous data/display repairs were explicitly approved for
push. The owner also explicitly requested **push** for the 15 November single-sided
estimate follow-up after local implementation and validation.

## Base and BNB rolling history, December 2026

A day spans roughly 432,000 Base blocks or 192,000 BNB Chain blocks.
Each network has its own rolling 24-hour history. After a restart, the
guide reads only the blocks after the last verified interval when available.

- If the hourly pool or wallet schedule runs late, the existing dashboard
  schedule also checks both readings. A failed check, incomplete coverage
  or a source time at least 45 minutes old makes the corresponding update
  due. Only direct scheduled dashboard runs can request the backup.
  Each writer checks the latest main branch again after waiting in its
  normal queue. Manual runs and code releases always refresh.
- The scheduled job writes compact, public Swap and SetFeeProtocol events
  to `uni-base-logs.json` and `uni-bnb-logs.json`. Each entry records
  a contiguous block interval, including empty blocks, and its pinned chain
  head. The file is a generated cache. No LP Book, wallet or strategy data
  goes into it. The service rechecks the saved block hash, trims expired
  events and recomputes fees and volume with the current quote.
- A regional Worker cache keeps newer progress for up to a day. Its private
  cache key is separate from public API responses. The history route allows
  44 external requests, leaving room for both caches and the asset read.
  Only a complete verified day can replace published totals.
- The Worker can cover up to 48,000 BNB blocks in a single pool query.
  Base uses individual reads for up to 5,000 new blocks and batches
  for larger gaps. Requests can shrink below 1,000
  blocks when necessary. Each interval advances only after both event
  streams have been checked. HTTP 429 cools down all log formats for that
  provider. Range and quota failures keep completed intervals for the
  next attempt. Scheduled retries target only interrupted networks.
- Price polling stays at ten seconds. Complete history refreshes every five
  minutes. When a provider limits history, the guide retries automatically
  even with a prior reading on screen. A fee or volume period older than ten
  minutes prevents the all-live indicator. Recorded values retain the
  original timestamps and the existing eight-hour expiry.
- `node scripts/test-uni-bnb-checkpoint.mjs` covers interrupted scans,
  roll-forward, stale heads, provider cooldowns, cold starts and Worker
  allowances. A simulated 192,000-block day took four log queries with a
  provider accepting 48,000-block ranges. A subsequent 670-block advance
  took one. Provider availability and smaller allowed ranges affect live cost.

## Input alignment follow-up — push requested, 15 November 2026

- [x] Reproduce a **15 px** vertical input offset at 600 px in the tiger theme,
  caused by different label wrapping in the same calculator row.
- [x] Use explicit label spans and flexible label space above each input, with
  a minimum input height of 44 px. Preserve the mobile amount/full-width row and
  paired price row, and the desktop three-column layout.
- [x] Keep all three deposit modes, entered values, price rounding, fees and P&L
  calculations unchanged. Publish the page module with cache version **175**.
- [x] **5,184** actual browser assertions pass across all pools/modes, both
  themes/languages and eight widths; maximum input row offset is **0 px**.
- [x] `npm run check` passes all **82** suites and final syntax/copy checks pass.
- [x] Prepare and rebase the validated release for the owner's requested push.
  See `docs/LANGUAGE.md` for shared mobile work.

## LIVE badge follow-up — publication approved, 15 November 2026

The owner confirmed that the page says **LIVE in gray**. This is a visual defect:
UNI's one-minute live refresh is already running. The stamp used plain text while
the shared green status styling requires `.st` and `.dot` children.

- [x] Use the shared green LIVE label and pulsing dot, with the oldest displayed
  quote's actual MYT clock time beneath it; do not stamp quotes with browser time.
- [x] Keep recorded, incomplete and expired readings amber under the existing
  freshness rules. An unavailable observation has no activity dot or clock value.
- [x] Honor reduced motion; bump the page module and service worker to cache 172.
- [x] **640** browser assertions pass across both themes at 320/360/960/1366 px,
  with normal/reduced motion: actual computed text/dot colors, source-time retention,
  outage, expiry, partial/empty data, recovery and small-screen fit.
- [x] `npm run check` passes all **81** suites; final UNI JavaScript syntax,
  clean diff formatting, unchanged implementation plan and identical Portfolio
  copies also pass. Evidence: `/workspace/tiger-agent-validation/uni-live-diagnosis/`.
- [x] Receive explicit authorization before committing, pushing or deploying this follow-up,
  together with the English / Chinese language switch.

## Single-sided estimate follow-up — 15 November 2026

- [x] Separate conditional fees/day and APR while active from current-price earnings.
- [x] Show the conditional estimate for both single-sided options, with “While in
  range” beside each value and a separate zero-current-earnings waiting message.
- [x] Use the planned liquidity, original fee observations and observed token
  prices, retaining dilution from the added deposit; do not invent future liquidity.
- [x] Preserve missing/expired evidence as unavailable, and verified no-activity
  evidence as zero. Keep recorded-source dates and the conservative-source label.
- [x] Validate the deterministic calculation, both token orders and tick boundaries.
- [x] Validate the actual UI in both themes at phone/tablet/desktop sizes: **1,768**
  assertions pass, covering conditional values versus the calculator, zero waiting
  rates, missing/expired evidence, zero activity, absent active liquidity, manual
  edits, auto-filled entries, copy-only behavior and no errors/sideways overflow.
- [x] `npm run check` passes all **81** suites, including syntax and byte-identical
  Portfolio copies. Focused UNI suites pass **292 + 45 + 2,264** assertions.
- [x] Receive explicit approval before committing, pushing or deploying this follow-up.
- [ ] Verify the deployed page; production Vercel access remains proxy blocked.

The prior zero was the rate **at the current price**, while a single-sided deposit
waits outside its usable range. It did not answer the planning question. The main
fee/APR values now describe a full day **while in range**. The separate current
rate remains zero while waiting. These are scenarios using today's active pool
liquidity and recorded trading pace, not measured future entry-price liquidity.
APR divides annualized conditional income by the initial committed capital.

## Progress

- [x] Add UNI to all full-page menus; preserve both themes with their switches hidden.
- [x] Match Strategy's pool cards, masthead and content frame.
- [x] Discover Uniswap V3 pools for supported UNI/stablecoin pairs on Base/BNB Chain.
- [x] Verify factory, pool tokens, decimals, fee tier and pinned block identity.
- [x] Expand Step 1 (UNI only / stablecoin only / Balance), then reveal Step 2.
- [x] Add amount, minimum/maximum price, current price and tick-rounded actual range.
- [x] Calculate deposit mix, edge P&L, conditional fees/day and simple APR in code.
- [x] Copy the exact network/pool URL for the user to paste in a browser.
- [x] Retain readings/form inputs after failures; make stale/missing data explicit.
- [x] Repair independent current TVL/history reads, archived-RPC fallback and
  tablet layout after the owner reported missing data on both networks.
- [x] Make Copy pool link copy only; never open a page or tab.
- [x] Add the separate public snapshot and its bounded collection workflow.
- [x] Preserve usable recorded fee/APR estimates instead of hiding them at three
  minutes, and treat successful alternative evidence as available data.
- [x] Prefill single-sided entry at the current price, round outward to a usable
  tick and preserve manual edits while automatically following unedited entry.
- [x] Validate math and the real UI using closed chain responses.
- [x] Run `npm run check`; all portable checks pass.
- [x] Verify live pool inventory, TVL, volume, fee totals and APR against Base and
  BNB RPCs through the independent workflow, then validate the real collected
  observations in the page and deterministic range calculator. Direct workspace
  RPC requests remain blocked; see the successful run and dated results below.
- [ ] Verify external Uniswap pages against the actual discovered pools.
  Closed-browser tests verify network/address routing and clipboard behavior only.
- [x] Receive the owner's explicit instruction to publish this update.
- [ ] Confirm the production deployment after pushing. Vercel access remains
  blocked by this workspace's outbound proxy.

## What the page does

Pool cards show network, fee tier, TVL, 24-hour volume, LP fees and pool fee APR.
The network selector filters Base/BNB/both. The price in the paired stablecoin
appears in Step 2.
Opening a card reveals the deposit options. Choosing one reveals the amount and
range inputs, then the results and Copy pool link button. The button copies the
URL for the user to paste into their browser. It never navigates or opens a tab;
if clipboard permission is denied, a selectable readonly URL is revealed.

All three options accept any valid price range. They set the starting budget
and default prices. UNI starts with the minimum at the current price, stablecoin
starts with the maximum there, and Balance starts with a range around it.
The default budget is worth $1,000.

For a range below the current price, the deposit requires stablecoin. For a
range above it, the deposit requires UNI. Inside the range it takes both.
The calculator shows the required amounts and flags any assumed swap from a
single starting asset at the displayed price. It excludes swap costs and
slippage. The daily fees and APR assume time in range. A waiting position
earns zero until the price enters its range.

The automatic entry follows refreshed prices until the user edits it; a manual
entry and deposit amount remain unchanged during polling. The displayed usable
range shows the actual prices supported by Uniswap's tick spacing.

Edge P&L marks the position at each tick-rounded boundary against its starting
value, excluding fees and transaction costs. Below the lower edge the position is
all UNI and losses can continue. A single-sided edge is not falsely forced to be
a profit or loss when its actual P&L differs from that label.

## Sources and scope

- Uniswap SDK deployment addresses at commit
  `8ae0425c57e1699b0ae48ebb3077a2f526ae3818`:
  <https://github.com/Uniswap/sdks/blob/8ae0425c57e1699b0ae48ebb3077a2f526ae3818/sdks/sdk-core/src/addresses.ts>.
- Base UNI, USDC, DAI and USDbC identities from Uniswap's token list at
  `0ae664438dd43d428c5cbef2726af1ba6378a17c`:
  <https://github.com/Uniswap/default-token-list/blob/0ae664438dd43d428c5cbef2726af1ba6378a17c/src/tokens/base.json>.
- BNB Binance-Peg UNI, USDT, USDC and DAI, plus Base bridged USDT, from Trust
  Wallet's contract-specific asset records at
  `50d6fd574843da19cdd5fded102b5d6b951c72d2`:
  <https://github.com/trustwallet/assets/tree/50d6fd574843da19cdd5fded102b5d6b951c72d2/blockchains>.
  On-chain token decimals and pool identities must still match before showing data.
- Free RPC endpoints only; no keys, subscriptions, wallet connection or signatures.
- Swap and protocol-change events use the official Uniswap V3 ABI:
  <https://github.com/Uniswap/v3-core/blob/main/contracts/interfaces/pool/IUniswapV3PoolEvents.sol>.
  Protocol-change values are ordered old0, old1, new0, new1.
- V3 fee tiers checked: 0.01%, 0.02%, 0.03%, 0.04%, 0.05%, 0.3% and 1%.
  Undeployed/dust pools are excluded only after successful reads. The allowlist
  covers USDC/USDT/DAI on BNB and USDC/USDT/DAI/USDbC on Base. Other stablecoins,
  V2, V4 and other exchanges are outside this page's current discovery scope.

## Fee calculations and limits

1. Discover pool addresses through `getPool`, then verify each pool's factory,
   tokens, decimals and fee. All pool and balance calls use the same block.
2. Current reads, archives and swap logs have independent request/time budgets. Verify current
   balances and the pinned block before starting history. An optional global-fee
   method failure or an exhausted history budget cannot discard current TVL.
   Incomplete HTTP-200 Multicall results try alternate verified RPCs. Archive and
   log readers run concurrently so archive failures cannot starve fee totals.
3. Locate a block at/before the actual 24-hour boundary using chain timestamps,
   not an assumed block interval. Compare raw uint256 fee-growth counters at the
   two blocks and normalize to one day. A missing archive call is not zero;
   a pool with no code at that earlier block is independently verified as new.
4. Complete Swap and SetFeeProtocol logs give volume and estimated aggregate LP
   fees, independently of archive support. Reconstruct the initial fee split
   backwards from current state, then apply changes in event order. Inputs count once.
   Fee totals can differ by tiny per-step rounding units. Volume marks use the
   current UNI quote. APR accounts for the actual interval and current TVL.
5. Personal liquidity comes from deposit value and tick-rounded range. Conditional
   in-range income uses actual recent per-liquidity fee growth, scaled for dilution
   from adding the new liquidity to today's active liquidity. APR is fees/day × 365
   divided by the initial deposit value. Both single-sided modes show this active
   scenario even while waiting outside the range; their separate current rate is 0.
   Future entry-price liquidity and trading can differ from the scenario inputs.
   If archive growth is unavailable, a labeled conservative fallback sums only
   integer-rounded fees from swaps whose entry/exit ticks remain within one
   usable-tick interval. Their active liquidity cannot change within that swap.
   The unknown first trade and all boundary crossings are excluded, with coverage
   recorded explicitly. No comparable trades is unavailable, not a zero estimate.
6. This is a conditional estimate of future earnings, not a backtest or guarantee.
   It assumes similar trading, liquidity and price remaining inside the range.
   Dollar values assume the paired stablecoin is worth $1. No gas/swap estimate is
   silently deducted or invented. Tiny positive daily fees retain decimal precision.

Readers enforce request budgets, per-call deadlines and chain-ID checks.
The LP Guide confirms the current block hash before history. Each batched
request groups up to eight single-pool filters of at most 5,000 blocks.
The reader checks each response ID, block interval and pinned block hash
before advancing. A failed group retries from its first block. The Worker
allows 44 external calls for each scoped pool history request. A cold Worker
can resume from the deployment or regional cache after checking the former
head hash and dropping expired events. Only a complete day supplies totals.

The page checks prices every 10 seconds and refreshes each network's pool
history separately every five minutes. While a partial day is making progress,
the guide retries after 10 seconds. Stalled reads back off to 20, then 40
seconds and once a minute thereafter. Polling pauses in a hidden tab.
The history API caches complete responses for 30 seconds. LIVE requires
a freshly fetched quote no more than three minutes old, active liquidity,
verified fee evidence and complete trading totals for all displayed pools.
A validated recorded quote and fee window
remain usable for eight hours, with the original reading time and RECORDED label.
They produce dated conditional estimates rather than disappearing after a failed
live refresh. Missing and expired evidence still cannot generate a return. A
successful conservative source does not raise a warning just because an optional
archive method failed. A failed fee method may retain a previously verified period
for up to eight hours, measured from the history's original end time. Its date never
becomes the new price/TVL date. Historical portfolio/trade/LP files are untouched.

The separate `uni-pools.json` snapshot is bundled into the API and also loaded
independently by the browser. `scripts/uni-pools.mjs` validates before reading or
writing and preserves each original observation during outages. Its own workflow
runs on relevant main-branch source pushes, manual dispatch and every hour.
It commits only this public snapshot, pulls before pushing and does not trigger
itself from its data commit. A final availability check fails visibly if a network
was unreadable, after retaining the available figures and sanitized diagnostics.
The initial file contains no invented market readings; its first live values must
come from an actual successful collection. The collector has a larger bounded
history allowance (90 seconds/600 requests per network) than the live API
(24 seconds/140 requests); its independent archive allowance is 30 versus 8
seconds. A successful API cache lives 30 seconds from completion, without
renewing the original observation timestamps.

## Validation

- `node scripts/test-uni.mjs`: **292** assertions covering full encoded contract
  reads, decimals, both token orders, three modes, capital conservation, tick
  rounding, edge P&L, dilution, missing archive state, logs/protocol changes,
  incomplete discovery, capped results, budgets, reorgs, source isolation and the
  actual API's cache, request coalescing, JSON serialization and failure responses.
- `node scripts/test-uni-reliability.mjs`: **45** assertions for independent
  history budgets, TVL retention, archive-free fee totals, conservative sampling,
  RPC subcall fallback, range errors followed by disabled-method peers, explicit
  log windows, original history expiry, snapshot races and durable writes.
- Real UNI page, closed browser sources: **440** assertions in both themes at
  320/360/768/960/1366 px. Checks steps, result values, copy-only action, filtering,
  preserved inputs, stale/recovery, independently failed networks, confirmed empty
  pools versus unavailable sources, clipboard denial without navigation, visible
  collapsed-card TVL/fees, independent field recovery and no page overflow/errors.
- Independent saved snapshot/outage and late-response race: **11** browser checks.
- `scripts/test-uni-readings.mjs`: **2,264** assertions for dated quote/fee expiry,
  successful fallback availability and current-price single-sided inputs across
  both token orders, signed/fractional ticks and supported tick spacings. The
  single-sided follow-up also covers nonzero active estimates versus zero current
  rates, a hand-worked $4/day pool scenario, deposit dilution, APR denominators,
  conservative source identity and unavailable versus genuinely zero activity.
- Estimate-display follow-up: **776** browser assertions across both themes at
  320/360/960/1366 px. These reproduce a failed live refresh with a 15-minute-old
  real snapshot, confirm no false warning or missing estimates, preserve expired/
  missing-data messages and verify automatic entry updates and manual overrides.
- Single-sided conditional estimate follow-up: **1,768** browser assertions in
  both themes at 320/360/960/1366 px. All three actual collected pool observations
  produce conditional single-sided fees and APR from the dated evidence, alongside
  zero current-price earnings. Controlled missing/expired/quiet/liquidity cases
  verify unavailable versus zero behavior. These are closed-source browser checks,
  not new live RPC reads. Evidence, screenshots and logs are saved outside the repo
  at `/workspace/tiger-agent-validation/uni-active-estimate/`.
- Actual collected observations: **168** additional browser assertions across
  both themes at 360/960/1366 px, showing every real TVL/volume/fee/APR field,
  conditional range income and copy-only links without page errors or overflow.
- All nine full pages' navigation: **288** assertions at the same themes/widths;
  six destinations fit on one row without horizontal overflow.
- `npm run check` passes all **81** suites, including syntax and byte-identical
  Portfolio copies. Focused UNI checks also pass after isolating archive/log budgets.
  An existing automation test depended on the wall clock and crossed MYT midnight
  during its simulated updates; its test clock is now anchored at tomorrow noon.
  No production agent behavior was changed.
  The risk-monitor resume and Workflow-recovery tests use the same stable MYT
  daytime convention so legitimate next-day daily/review transitions cannot
  invalidate their same-day recovery scenarios.
- Direct preview RPC access remains blocked. Real market verification instead
  uses the production snapshot workflow, whose successful RPC readings are
  independently validated below. The Vercel page itself is still proxy blocked.
- Local preview: <http://127.0.0.1:4300/uni.html>.
- Closed-fixture screenshots and logs (not live market evidence):
  `/workspace/tiger-agent-validation/uni-guide/`.

Files: `uni.html`, `uni.css`, `uni.js`, `uni-core.mjs`, `api/uni.mjs`,
`api/_uni-config.mjs`, `api/_uni-reader.mjs`, closed fixtures/tests, all full-page
menus, shared small-screen menu styles, cache 168, preview route and Vercel's
60-second UNI function ceiling (including the bundled snapshot). Cache 170 adds
dated estimate availability and current-price entries to the earlier copy-only
behavior and data repair. No production credentials or migrations
are needed. Live source reads from the new workflow and the Vercel deployment are
not implied by the closed tests; confirm them independently after pushing.
Cache 171 adds the local single-sided conditional estimate and waiting-rate display.
It needs no new configuration, credentials or backend deployment.

The first production workflow (`43610259426`, code `7f301e6`, snapshot `9811c57`)
did read both chains and verified current TVL for two Base UNI/USDC fee tiers and
one BNB UNI/USDT tier. Its trading totals were missing, exposing the need for the
smaller single-pool log queries and actionable range-error fallback above. The
workflow's acceptance check now rejects missing fee/volume/APR totals instead of
accepting connectivity alone. Subsequent live results must verify those fields.

The follow-up [run 43610756907](https://github.com/fung93/tiger-foundation-dashboard/actions/runs/43610756907)
**succeeded**, saving snapshot `a1597fe` at **14 November 2026, 23:32:57 MYT**.
All three actual pool readings have TVL, complete-day volume, LP fees and pool APR;
their balanced-range calculations produce finite deterministic income estimates.

| Network / pool | TVL at reading | LP fees in recorded day | Personal estimate source |
|---|---:|---:|---|
| Base UNI/USDC 0.3% · `0x1261d6c23a2d719e2543d2d51aec87656050b70d` | $52,713.14 | $72.88 | Recorded fee growth |
| Base UNI/USDC 1% · `0x35d84ae687f0d3bf8548d5470fd04d2abe74f074` | $35,898.35 | $22.32 | Recorded fee growth |
| BNB UNI/USDT 0.3% · `0xbd045175d2a1451a015079f5f3f59ca5c05524ea` | $144,764.72 | $122.45 | Conservative non-crossing swaps |

BNB's unavailable archive method remains explicit; it no longer blocks its pool
totals or conservatively estimated range income. These are dated validation
observations, not hand-entered dashboard rates or promised returns.
