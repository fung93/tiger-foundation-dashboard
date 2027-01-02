> **Historical setup only.** The owner has retired the public dashboard. Keep workers.dev routes and previews disabled. Follow the [local dashboard instructions](../LOCAL.md) for current setup.

> **Historical agent instructions.** Follow [Fresh investment agent](INVESTOR.md) for the current dashboard. The old login, gateway, Workers AI chat and Telegram integration have been retired.

# Cloudflare dashboard migration

The website moves to a separate Workers Free application named
`tiger-foundation-web`. Its private relay uses the existing agent Worker and
D1 database. Static assets use Cloudflare's direct asset routing. API requests
use the existing financial handlers and reuse responses when those handlers
allow public caching. Reading times and coverage travel with each response.

## Progress

- [x] Inspect the existing Vercel APIs, authentication and Cloudflare agent.
- [x] Add public asset staging with an explicit dependency graph.
- [x] Add the website Worker and immutable UNI snapshot adapter.
- [x] Keep private agent traffic out of the public cache.
- [x] Validate asset boundaries, concurrent reads, expiry and failures.
- [x] Compile the native Cloudflare bundle and run its UNI readers/private relay.
- [x] Finish the browser checks on the staged website.
- [x] Measure representative financial calculations and outbound request counts.
- [x] Run the project checks.
- [x] Obtain explicit publication authorization from the owner on 4 December 2026.
- [ ] Obtain real Cloudflare account access for deployment verification.
- [ ] Publish and verify source clocks, live balances, authentication and usage.

## Local preparation

Run `npm run build:cloudflare`. This stages the public website under
`cloudflare/web/public`. It reads the existing financial snapshots without
running a collector or changing the ledgers.

Use the website configuration at `cloudflare/web/wrangler.jsonc`. The agent's
configuration remains at `cloudflare/wrangler.jsonc`.

Preview with `npx wrangler@4.171.0 dev --config cloudflare/web/wrangler.jsonc`
after building. The website's ordinary API paths run the financial readers.

## Publish through Cloudflare's GitHub integration

Complete these steps after publication has been explicitly authorized.

1. Sign in to the Cloudflare account containing the existing agent Worker.
2. Open Workers & Pages and create a Worker connected to the GitHub repository
   `fung93/tiger-foundation-dashboard`.
3. Name it `tiger-foundation-web` and select the `main` production branch.
4. Use the repository root as the build directory. Set the build command to
   `npm run build:cloudflare`.
5. Set the deploy command to
   `npx wrangler@4.171.0 deploy --config cloudflare/web/wrangler.jsonc`.
6. Keep the Workers Free plan. The configuration binds the generated public
   directory and the existing agent service.
7. Deploy and record the assigned `workers.dev` website URL. Check the
   Portfolio, LP Book, Lending, Strategy, vKAT, UNI Hub and LP Guide pages.
8. Enable automatic production builds from the same GitHub branch so scheduled
   snapshot commits reach the new site.

The native asset router serves `/` through `/index.html` while preserving the
existing `.html` page paths. Source API files, deployment configuration,
instructions and environment files are excluded from the uploaded assets.

## Account configuration

The website needs the existing `AGENT_GATEWAY_SECRET` as a Cloudflare secret.
Its service binding reaches the existing agent Worker. Keep secret values in
Cloudflare's secret settings. In the new website Worker, open Settings,
Variables and Secrets, and add that name as a Secret. Its value must match the
existing agent Worker's gateway secret. It is never needed in chat or frontend
code.

Cloudflare does not reveal saved secret values. If the original value is no
longer available, generate a new random secret of at least 32 characters and
save that same new value in both Workers' secret settings.

After the website URL has been assigned, set the existing agent Worker's
`AGENT_ORIGIN` to that URL and synchronize the same value in its Wrangler
configuration. This preserves same-origin authentication on the new domain.
Sign in again on the new website. Browser cookies belong to their original
domain.

The website checks the public LP Book every five minutes, offset from the private monitor. After the first successful run, a verified reading younger than 15 minutes skips chain reads. If the repository collector falls behind, the website replays on-chain events and ranges and checks current blocks, rewards and open positions. All three chains must pass before publishing. The private service binding stores one public checkpoint and separate recovery progress in the `lp_checkpoint` table in existing D1. No credentials or new public database binding are required.

Both `/lpbook.json` and the dashboard APIs use the verified copy. The `x-lp-snapshot` response header identifies `cloudflare` or `repository`. A storage outage falls back to the original repository ledger with its original timestamp. GitHub Actions still preserves long-term history and also refreshes the ledger on collector releases. The 90-minute health gate applies to either source.
The private agent now runs the five-minute risk schedule, adaptive portfolio observations and [investment analyst](INVESTMENT-ANALYST.md). The owner can pause tracking from Agent. The legacy review runner remains disabled.

## Local evidence and Free-plan verification

- `npm run check` passed all 102 test suites and the project's syntax/HTML
  checks. `npm run build:cloudflare` staged 91 public assets plus routing/header
  metadata. `git diff --check` passed. Both portfolio HTML copies remain equal.
- Browser checks passed 196 assertions across all 11 dashboard routes at mobile
  and desktop widths in both themes. The native Worker supplied assets, UNI
  readings and the private relay. Other live providers were intentionally
  unavailable, exercising the existing saved-reading fallback. UNI Guide
  produced numeric fee/APR estimates from RPC fixtures and UNI Hub retained
  Base as its initial trade-history network.
- The website/cache/asset suite passed 48 assertions. UNI API isolation passed
  35 assertions and source-clock/history merging passed 51 assertions. Financial
  performance and formatting checks passed 816 assertions. No real provider or
  Cloudflare credential was used by these checks.
- The website bundle uses approximately 574 KiB before compression and
  152 KiB compressed, below the Free bundle limit.
- Native `workerd` checks serve the staged pages and snapshots, reject private
  file paths, run the real UNI current/history handlers with closed RPC
  fixtures, reuse current readings and relay private status requests.
- The UNI fee-history reader runs separately for Base and BNB. Each tested
  request uses 34 outbound fixture calls. The current market pass uses 16
  across both networks, including wallet proof.
- Reusing number formatters reduced a repeated LP-history rendering sample
  from roughly 9–11 ms to roughly 5–7 ms of local Node CPU. First-call samples
  remained higher. These measurements exclude RPC handling and are diagnostic
  measurements, not proof of production CPU compliance.
- The financial snapshot files are copied byte-for-byte. All calculations
  continue to use deterministic code.

The public API cache reuses eligible readings for 1–300 seconds according to
the handler's existing policy. Private responses and responses marked
`no-store` bypass it. Cache entries are separated by query, host and deployment.
The source timestamps stay intact. UNI's three-second current-reading policy
remains three seconds.

Cloudflare Free allows 100,000 dynamic requests per account per day, 10 ms of
CPU per request and 50 outbound subrequests per invocation. Direct static
asset requests are free and unlimited. The native tests establish transport
compatibility and the tested request counts. Live CPU percentiles and all
real RPC paths must be checked in the Cloudflare account before calling the
cutover verified.

After deployment, inspect Workers Metrics and Logs for CPU/resource errors,
failed subrequests and request volume. Verify source blocks and reading times
on each financial page, followed by owner login and Telegram setup. Preserve
the existing agent pause unless the owner explicitly resumes scheduled work.

Real Free-plan CPU, subrequest usage and live RPC availability remain
deployment verification requirements.

## Changed files

- Website deployment and transport live in `cloudflare/web/worker.mjs`,
  `cloudflare/web/wrangler.jsonc`, `cloudflare/web/snapshot-files.mjs` and
  `cloudflare/http.mjs`. The agent Worker reuses the extracted private adapter.
- Asset staging uses `scripts/build-cloudflare.mjs`, the new package command
  and `.gitignore`. The generated public directory stays out of git.
- Bounded UNI history reads change `api/uni.mjs`, `api/_uni-reader.mjs`,
  `uni-core.mjs` and `uni.js`. `uni.html` and `sw.js` carry version 205.
- `api/_core.mjs` reuses number formatters. The existing agent Wrangler config
  records the pause. Project checks and the corresponding regression suites
  cover the source changes. `AGENTS.md` records the migration handover.

No financial JSON ledger or portfolio HTML file was changed.

## 4 December live-refresh repair

The owner confirmed that the website opens, then reported that live readings
do not refresh. Snapshot-dependent APIs previously fetched their JSON through
the website's public hostname. Inside Workers this introduces unnecessary
public routing and can hit same-Worker fetch restrictions. They now read
known public JSON files directly through the deployed `ASSETS` binding.
The callback belongs to the incoming request and strips private headers.
Ordinary Node readers keep their existing fetch behavior.

This covers LP Book, the widget, vault, Fables, strategy ranges, KAT trades,
vKAT vote/revenue history and UNI trade/strategy history. Lending and UNI
quotes still use their read-only RPCs directly. No financial ledger or
calculation changed. The service-worker shell advances to version 206.

- [x] Route API snapshot reads through the asset binding.
- [x] Verify no public self-fetch, cross-origin source or private-header leak.
- [x] Verify missing-asset failures and immediate recovery.
- [x] Compile the native Worker bundle.
- [x] Finish the native/browser and complete project checks.
- [x] Push the repair and observe the Cloudflare build.
- [ ] Run the deployed API probe and resolve or record real runtime failures.

The new `Verify Cloudflare live refresh` GitHub workflow waits for the source
shell version and probes public financial APIs from a runner with outbound
access. It logs status codes, reading times and categorized failures only.
It has read-only repository permissions, no schedule and no private agent
requests. This workspace's proxy still prevents direct `workers.dev` reads.

Local evidence for the repair includes 103 passing project test suites,
60 website/asset assertions, 16 live-probe metadata assertions and 196 browser
assertions across the 11 routes in both themes at mobile/desktop widths. Native
`workerd` returned all four lending markets from ABI-shaped RPC fixtures and
ran the real scoped LP/UNI strategy handlers while public self-fetches were
explicitly forbidden. The Wrangler dry-run passed. These fixture results do
not establish live provider availability or Free-plan CPU compliance.

Repair commit `d11ccb3` successfully built in the real Cloudflare account as
website version `f9d6b8ec-a150-49e2-81ae-8ffc3de539a5`. The first live probe did
not pass. Its result was not recoverable through this workspace's blocked log
download transport. The probe now publishes sanitized results as GitHub check
annotations and continues checking API responses even when the shell gate
fails. Live-refresh success remains unverified until those readings pass.

### Live evidence and RPC recovery

The v206 probe reached the deployed website and verified successful Lending,
UNI quote/market, vKAT holdings/revenue and KAT trade responses. It identified
Robinhood rate limits, partial Base history and LP timeouts. The data checkpoint
was also over 12 hours old. The existing updater completed successfully as run
`47289088673`, producing data commit `3c50972` with source time 07:26 UTC on
4 December. It used the existing collectors and accounting rules.

The follow-up transport repair uses chain-verified fallback pools for
Robinhood and Base, remembers successful peers and avoids repeated requests
to rate-limited sources during their cooldown. Robinhood peers were checked
against the [chain-4663 registry](https://github.com/ethereum-lists/chains/blob/master/_data/chains/eip155-4663.json)
and must still return chain ID 4663 before serving any reading. Additional
keyless Base/BNB peers likewise verify the configured chain ID. UNI foreground
cash-history reads prefer healthy sources, bound each request's wait and avoid
duplicate fallback URLs. New trade checks start with 5,000-block windows and
retain verified progress. Archive collectors retain their original scan sizes.

The health probe now counts distinct Strategy token pairs, since a pair can
have multiple funded fee tiers. It reports partial fee-reading counts separately.
No portfolio ledger, earning formula, wallet permissions or agent schedule was
changed by the transport repair. The shell version is 207.

- [x] Reproduce remaining live source failures through public API probes.
- [x] Update the old data checkpoint through the existing workflow.
- [x] Add and fault-test chain-verified RPC failover.
- [x] Verify complete transfer prefixes and unchanged maker-fill costs.
- [x] Complete project/native checks for v207.
- [x] Publish v207 and repeat the live API checks.

V207 local evidence includes 104 passing project suites, 14 RPC pool fault
assertions, 406 Base portfolio/accounting assertions, 139 Portfolio Robinhood
assertions, 65 trade-feed assertions and 71 recorded maker-fill/batch assertions.
The native Worker/browser check passed 196 assertions again, and the Wrangler
dry-run passed. The two Portfolio HTML copies remain byte-identical.

### Remaining historical-log failures and v208

The real v207 check restored Fables and the widget and verified six Strategy
pairs with zero partial fee readings. It still found denied Base historical
log reads and delayed UNI history. V208 adds further keyless, chain-verified
Base/BNB peers from the network registry. Base uses the same provider list in
both its portfolio and UNI readers.

Inside Cloudflare, LP Book now advances Base/Robinhood through verified
1,000-block windows. It returns the remaining block count while catching up,
and the next poll resumes its checkpoint. Historical Node collectors keep
their existing spans. No failed interval advances a cursor, and the old
whole-chain rollback rule is retained.

The transfer reader also had a quota amplification path: ambiguous error
code -32005 could cause repeated log subdivision before trying another
provider. Quota failures now fail over. Explicit result/range limits still
split into exact, disjoint intervals. Successful foreground archive peers
can be reused within the existing bounded history budget.

- [x] Fault-test small complete windows, rollback and exact continuation.
- [x] Fault-test quota/range distinction and archive failover.
- [x] Run `npm run check` across all 106 suites.
- [x] Finish the v208 native/browser check.
- [x] Publish v208.
- [x] Probe the actual v208 financial APIs and retain the failures below.

V208 passed all 106 project suites, 16 bounded-ledger assertions, 10 quota
classification/failover assertions, 21 probe assertions and 196 native browser
assertions. The final Wrangler dry-run passed and the public snapshot files
remain unedited by the repair.

### Request isolation and free RPC investigation, v209

V208 (`dd6ef46`, Cloudflare website version
`53fc6d1c-9fc0-4592-88a2-c4ecebee4912`) built successfully. Probe run
`47295690125` still failed. It verified Lending, UNI market/current pools, the
LP widget, all six Strategy pairs, vKAT and KAT trades. UNI trade checks hit the
platform's subrequest ceiling. Base historical reads hit access/rate limits;
Robinhood vault/Fables reads timed out. A successful build alone is not a
successful financial refresh.

The original Vercel code/configuration contains public RPCs rather than an
RPC account credential. No project `.env`, `.vercel/project.json` or RPC
environment binding was available in this workspace. The Vercel connector and
CLI are unavailable, and the GitHub integration cannot list repository secrets
(HTTP 403). Private Vercel account settings have **not** been inspected, and no
credential is assumed to exist or to be absent there. No secret values were
requested or printed.

V209 keeps one aggregate limit of 40 external HTTP requests per public Worker
invocation, leaving room below Cloudflare Free's 50-subrequest ceiling for
assets/cache operations. Active RPC queues and identity-check promises belong
to one invocation. Only completed identity facts, peer preferences and cooldowns
are shared. Archive jobs retain their original independent budgets.

UNI Hub now requests trade history separately for the selected Base/BNB scope.
The default Base view does not scan BNB. Scoped client/server merging preserves
the other chain's fills, raw proofs, check dates and original execution costs.
No failed interval advances a cursor. Cached source times are unchanged.

Optional **server-only secrets** `BASE_RPC_URL`, `ROBINHOOD_RPC_URL`,
`BNB_RPC_URL` can prioritize an existing
provider without publishing its URL in browser assets. They are unnecessary
when keyless peers work. HTTPS, identity checks, redirect refusal and error
redaction protect these settings. No paid service is enabled by the code, and
no new RPC account has been created.

The read-only verification workflow also checks additional keyless providers
listed by Chainlist, including OnFinality, 1RPC and Pocket. It checks identity,
current block, contract response and filtered logs, logging only provider names
and outcome metadata. A GitHub-runner success is preliminary; actual Worker
API checks must establish availability from the deployed Cloudflare region.

- [x] Inspect available original Vercel configuration and credential names.
- [x] Fault-test the invocation budget and independent concurrent contexts.
- [x] Verify scoped UNI trade/coverage merges and immutable accounting.
- [x] Complete `npm run check` for v209 (107 suites).
- [x] Complete the native Worker/concurrency checks and Wrangler dry-run.
- [ ] Publish the repair and run real provider/API checks.
- [ ] Resolve or explicitly identify remaining live-account/source blockers.

Current focused evidence: 22 request-context assertions, 18 RPC pool
assertions, 79 trade-feed assertions, 72 transfer-fallback assertions,
60 website assertions and 21 live-probe assertions passed. The UNI Hub
startup/retry test also passed. This does not certify live provider availability.

The native `workerd` concurrency fixture reproduced a timed-out Base wallet
reading while a different LP-history request used the old shared queue. The
request-isolated implementation returns both successfully, including complete
Base wallet valuation. The 196 mobile/desktop browser checks passed. Native
UNI current/market and both scoped fee-history reads passed; each complete
fee-history fixture used 31 HTTP requests. All four lending markets passed.
Wrangler compiled the final Worker bundle successfully. The financial ledgers
were not edited by this code repair. Provider access on the real Worker remains
the next verification gate.

### V209 production findings and v210 source recovery

Commit `4b34f0b` published as website version
`9fb5d0d1-32d3-4de9-998d-b468eb6c8555`. Run `47301446685` verified current
Base portfolio holdings (7 upstream requests), Lending, UNI current/market,
vault, Fables and the LP widget. UNI history no longer hit the platform's
subrequest ceiling, but still reported denied/rate-limited log providers.
Full LP Book history consumed its allowance before current valuation. Strategy
contained all six requested pairs but three fee rows were partial at 40 calls.
These are unresolved findings, not a passing overall refresh check.

The same runner verified chain identity, a fresh block, contract reads and
filtered logs on free Base Pocket, BlockPI and Thirdweb endpoints. V210 adds
those keyless fallback peers. The Robinhood official node passed its filtered
log check; chain-registry Pocket/GlobalStake alternatives are included behind
runtime identity verification. No provider account or key was created.

LP history now has a separate bounded reading phase, reserving capacity for
current LP valuation. Its RPC queues are separate from the valuation queues;
both phases still share the same total counter. Cloudflare full-book history
uses two small windows per chain per pass; UNI-only uses four. Node/archive
readers retain their original limits and whole-chain rollback remains intact.

Public APIs normally allow 40 external HTTP requests. Strategy allows 46;
its one asset read plus cache lookup/write leave the total below Free's 50
subrequests. The runtime ceiling never exceeds 46. No financial formula or
saved ledger was changed. Both Portfolio copies include the same new public
Robinhood fallback list, and the shell is **210**.

Verification results are now batched into one annotation per step. GitHub had
dropped notices after its per-step limit, hiding the later BNB/provider results.
Diagnostics still contain only statuses, source times, categorized errors,
public provider URLs and integer RPC error codes.

- [x] Verify current Base portfolio and recover the remaining source failures.
- [x] Locate and preliminarily test additional free, keyless Base peers.
- [x] Reserve current valuation capacity after failed historical reads.
- [x] Fault-test the real RPC transport across both reading phases.
- [x] Finish v210 project/native/build checks.
- [x] Publish and verify every provider/network result from the real deployment.
- [ ] Resolve or document historical source/coverage blockers without changing accounting.

V210 passed `npm run check` across all 107 suites, including 29 request/phase
budget assertions, 18 RPC pool assertions, 423 Base portfolio/ledger assertions,
139 Portfolio Robinhood assertions, 144 API refresh assertions and 22 probe
assertions. The native Worker returned current UNI quotes/market, both scoped
fee histories (31 HTTP requests each), all four lending markets and the private
relay fixture successfully. The real scoped LP/strategy handlers still expose
partial coverage when fixture heads do not reach their saved checkpoints.
Build and Wrangler dry-run passed. Production validation is still pending.

### V210 verified production and v211 history completion

Commit `4e4de5d` built as website version
`019606f8-06c5-412e-a331-8a3009b6b56b`. The initial push probe reached v209
while the separate website build was still pending. After that build succeeded,
manual run `47336535733` confirmed **v210**. It verified live Base UNI trades,
Base holdings, Lending, vault, widget, Fables, all six Strategy pairs with zero
partial fee rows, vKAT and KAT trades. All of these remained on keyless sources.

Remaining failures were historical: UNI cash history had an access failure;
the small LP windows left 87,171 Base blocks unread after bounded retries;
the full book's two Robinhood windows consumed the historical allowance before
Base; and BNB recent trades still had a 576,393-block backlog.

V211 uses one full-book window per chain, with the existing maximum public
spans (50,000 Base / 100,000 Robinhood). RPC subdivision is limited to six
queries per peer inside the Worker before trying another source. Verified
warm checkpoints shrink their next window after an explicit range/query-budget
failure. Node/archive limits and whole-chain rollback remain unchanged.
UNI cash history uses 5,000-block foreground intervals and retains its 50,000
archive intervals. Providers which deny JSON batches with HTTP 403 get a
bounded single-request check using the same fixed, chain-verified filters.
An actual denied single request still fails; no empty history is invented.

The BNB collector had a separate timeout/progress trap: it requested a large
group of recent windows before saving any prefix, while its transfer reader
still had the short 18-second foreground limit. BNB now verifies and saves one
window before requesting the next, and background jobs receive their existing
longer transfer allowance within the chain deadline. This changes neither
receipt verification nor execution prices, and adds no schedule or paid service.

- [x] Verify the deployed v210 shell and all current-reading endpoints.
- [x] Identify historical starvation, broad cash queries and BNB prefix loss.
- [x] Fault-test streaming BNB prefixes and unchanged small-window accounting.
- [x] Complete v211 project/native/build validation (107 suites).
- [ ] Publish and validate v211 history against the real Cloudflare account.

Focused v211 evidence: 29 request/phase assertions, 84 trade-feed assertions,
82 transfer-fallback assertions, 77 cash-history reader assertions, 144 API
refresh assertions, 18 UNI scope assertions and 24 probe assertions passed.
The probe now identifies valid cash-history backlogs and allows a longer
website-build gate so it cannot mistake a still-pending build for the new code.

The saved UNI strategy already contained 25 LP NFTs. Its final liquidity and
receivable proof previously made one HTTP request for each unburned NFT, even
when an old LP had no remaining liquidity. The reader now combines these with
the pinned token-balance/decimal reads in bounded Multicalls. It still verifies
every NFT's token identity, liquidity and owed amounts, and rolls back a
provisional interval if any proof fails. Closed positions, execution prices and
cash calculations are unchanged. Warm fixture reads use one contract request
for both one and two historical NFTs; identity-failure/rollback checks pass.
The existing dashboard writer also rebases before pushing so concurrent UNI
snapshot commits cannot discard or reject its completed refresh silently.

V211 passed all 107 project suites and the native Worker/concurrency checks;
the final Wrangler dry-run passed. A separate read-only browser verification
job opens Portfolio and UNI Hub from a clean profile to test actual public-page
rendering and cross-origin RPC access. Private agent requests are intercepted
locally, and no conversations, cookies, screenshots or financial values are
recorded. Playwright is temporary CI tooling only, with no production dependency.

### V211 real-browser findings and v212 Portfolio completion

Commit `3a95136` and the subsequent snapshot builds activated shell **211**.
Run `47341341600` verified Base and BNB current trade history, UNI cash history,
current UNI LP accounting, Lending, Fables, all six Strategy fee pairs, vKAT and
KAT trades. The clean-browser check verified UNI Hub as LIVE with capital,
history and LP cards present and no JavaScript errors. Portfolio still had a
Base warning; the Base wallet endpoint failed after two requests before reading
balances, and full LP/vault reads sometimes exhausted the conservative 40-call
allowance. These failures remain explicit rather than a passing overall check.

The corrected BNB writer completed with both recent cursors exactly at their
verified heads and no current-source errors (`8f27de3`). Older archive coverage
remains incomplete and is not relabeled complete. The existing dashboard job
also refreshed its records successfully (`2473edd`, source 13:12 UTC).

V212 reads the Base header as one coherent `latest` block, validates its number
and original timestamp inside provider failover, and pins subsequent balances
and LP values to that block. Missing or stale headers and malformed multicall
envelopes can try another chain-verified source. A legitimate reverted inner
contract call still remains an explicit unavailable reading.

The public HTTP allowance now uses the inspected per-route asset counts:
46 external reads plus up to two source assets/cache lookup/cache write, or
45 for the widget's three source assets. Their total is at most Free's 50
subrequests; the test exercises both exact ceilings. No financial calculation,
ledger or agent policy changes. The shell is **212**.

- [x] Verify UNI Hub LIVE in a clean real browser.
- [x] Confirm both recent UNI trade collectors reached head without errors.
- [x] Fault-test coherent current headers and malformed-contract failover.
- [x] Count all widget/vault asset, cache and external requests within 50.
- [x] Finish v212 project/native/build checks (107 suites).
- [ ] Verify Portfolio and every financial API on the deployed v212 site.

V212 passed all 107 project suites, including 414 Base portfolio/ledger
assertions, 38 request-context/header/failover assertions and 66 website/asset
budget assertions. Native Worker API and simultaneous LP/wallet reads passed;
the Wrangler dry-run passed. Real-browser Portfolio verification remains the
final gate. Both recent UNI collectors and the existing ledger writer already
completed successfully; no new credentials or paid service are needed for them.

### 5 December — Robinhood/Base allowance starvation (v213 repair, included in v214)

V212's real API probe passed every public endpoint, and the clean browser
verified UNI Hub LIVE. Portfolio still retained a Base warning and some browser
timeouts; those results did not establish complete Portfolio recovery. The owner
then reported explicit `Live reading budget reached` errors for Robinhood/Base.

The historical pass shared 22 external calls in a fixed Katana → Robinhood → Base
order. A later chain could repeatedly inherit an exhausted allowance. That error
also shrank its warm scan window by four, down to one block, without ever growing
it back. This could make catch-up slower than the advancing chain head.

V213 rotates first priority across the three chains, including cold starts on
15-second slots. Shared-budget exhaustion retains the existing scan width; only
actual log-range/query-limit failures shrink it. Successful verified prefixes
grow it back toward the configured maximum. Robinhood Fables uses two filtered
queries instead of four while preserving exactly the incoming/outgoing/claim
and staking event sets. Incomplete intervals still roll back the whole chain.
Concurrent results cannot replace a newer coherent book with older cursors.

Cloudflare caches now share completed data, with active reads scoped to their
own invocation. A separate visitor does not inherit a cancelled invocation's
unfinished Response, network work or budget. Node/archive callers keep their
original in-flight coalescing. Source clocks, reward attribution and historical
financial records are unchanged; no private credential or paid service is added.
The aggregate Free ceilings remain 46/45 external calls with asset/cache room.
Agent automation remains paused.

- [x] Reproduce later-chain starvation and scan-window collapse locally.
- [x] Verify fair bounded catch-up and exact archive interval parity.
- [x] Verify window recovery, cold-start priority and concurrent checkpoint order.
- [x] Compare compact Fables queries against all four original filters.
- [x] Fault-test an unfinished invocation followed by an independent refresh.
- [x] Build the 91 public application assets and pass Wrangler's dry-run.
- [x] Complete all project checks and native Worker interruption checks.
- [x] Obtain explicit push authorization for this repair.
- [x] Publish the combined v214 repair (`68fd345`).
- [ ] Verify Robinhood/Base history and Portfolio on the real Cloudflare account.

Focused evidence: fairness/recovery **30**, bounded history/rollback **25**,
Fables filter/accounting parity **14**, invocation cache recovery **8**, website
boundaries/Free budgets **66**, read context/provider failover **38**, API refresh
**144**, UNI-only isolation **18** assertions passed. Tests use read-only synthetic
providers; they do not establish current production RPC availability.

`npm run check` passed all **110 suites**, including original financial,
closed-position, reward-rollover, Base ownership/accounting, authentication and
Lending behavior tests. The native Cloudflare runtime passed **10** additional
interrupted/same-route concurrency checks. The same native interrupted-request
fixture timed out against the original outer/in-flight cache implementations,
reproducing the stalled-refresh failure without any production access.
`npm run build:cloudflare`, Wrangler's website dry-run and `git diff --check`
passed. No collector, ledger writer, AI task, commit, push or deployment ran.
Those v213 checks preceded the owner's explicit **fix and push** request below.

### V214 — recurring Base backlog and hourly LP-only checkpoints

The owner then reported `base is 95,120 blocks behind`. The existing scheduled
workflow succeeded at 19:11 UTC on 4 December and 01:52 UTC on 5 December, with
zero recorded backlog on all three chains. At 07:22 UTC the latter saved LP
checkpoint was about 5.5 hours old. The backlog message alone therefore did not
establish a stopped scheduler: full snapshots intentionally ran six-hourly,
while live catch-up had one bounded window per chain.

Keep the full portfolio's six-hour cadence, but use the existing hourly wake
to update the public LP ledger between full snapshots. This avoids making
cold Workers replay a normal six-hour LP gap. The repository is public, so
standard GitHub-hosted Actions remain free. Existing concurrency/rebase rules
protect other writers. No extra Worker, private agent task, credential or paid
RPC is added. Manual `lp_only=true` exercises exactly the intervening collector
path, which is independent of full portfolio discovery.

A coverage gate runs after committing verified progress. It fails if the
latest saved run is old, malformed, has source errors or any remaining chain
backlog, so a successful process exit cannot conceal a failed LP update.
Logs contain source times, remaining-block counts and classified failures,
never provider credentials or financial values. LP Book/widget retain PARTIAL
during catch-up, with a clear automatic retry status instead of diagnosing a
stopped job. Actual RPC failures and unavailable figures stay explicit.

- [x] Verify historical scheduler results and distinguish them from live backlog.
- [x] Add hourly LP-only persistence and a post-save coverage health gate.
- [x] Test stale/missing/failed coverage and recovery (15 assertions).
- [x] Test LP Book/widget catch-up → LIVE and warning clearance (306 assertions).
- [x] Verify Chinese copy and all shared translation references (74 assertions).
- [x] Finish the v214 full project/build/runtime checks.
- [x] Push the authorized repair and run the LP-only collector immediately.
- [x] Confirm saved cursors, real Cloudflare LP API health and rendered LP pages.

V214 passed all **111 project suites**, native interrupted/concurrent refresh
checks (**10**), the 91-asset website build and Wrangler dry-run. The workflow's
two manual dispatch branches were executed locally with the actual shell step
and both selected the intended full/LP-only path. Both Portfolio copies remain
byte-identical; no existing financial JSON was edited locally. The production
browser probe now checks `/lp.html` as well as Portfolio and UNI Hub, with
coverage/status metadata only and private agent routes intercepted locally.

Production evidence so far:

- Code `68fd345` deployed successfully; the live probe saw shell **214**.
- LP-only workflow `47494379580` succeeded, skipped full discovery, refreshed
  only `lpbook.json`, and published checkpoint `6daa567` at **07:30:40 UTC**
  (**15:30:40 MYT**) with zero backlog and source failures on all three chains.
  Base cursor moved from `66225809` to `66327341` through the verified reader.
- Cloudflare built that new snapshot successfully (website build
  `93de47dc-747d-48b1-9b57-408dca5f71fd`), confirming the writer-to-website path.
- API run `47494368467` verified full LP Book (44 upstream calls), UNI LP-only
  (12), Base wallet/LP valuation (6), vault (41), widget (45) and Fables (3).
  No LP chain backlog or reading-budget failure remained. Lending, both UNI
  current-price views, all six Strategy pairs, vKAT and KAT trades also passed.
- That first wider run still failed UNI trade/cash history: separate old
  checkpoints had Base provider-access, BNB read-budget and cash-backlog
  failures. These are not relabeled as an overall successful verification.
  The existing public UNI collectors are being refreshed before the final pass.

The probe additionally checks the deployed `/lpbook.json` source clock and
complete saved coverage, so a GitHub writer success cannot conceal an old
website snapshot. Its focused checks pass **28** assertions. After rebasing
the new LP data, Base accounting (414), frozen all-time history (107), fee
observations (61) and UNI fee calibration (196) passed unchanged.

Browser job `145595207032` verified **LP Book LIVE**, all **3** positions
rendered, no health warning and no runtime errors. **Portfolio also reached
LIVE**, with no chain warnings or runtime errors. Its initial recoverable RPC
timeouts remain recorded in the sanitized probe metadata. UNI Hub rendered
LIVE prices/LPs but had no capital value while its separate cash history caught
up, so the wider workflow correctly remained failed pending that refresh.

The existing UNI trade collector `47494858548` then reached both Base/BNB recent
heads with zero source errors (`9a47197`). Pool collector `47494860978` and cash
collector `47494969266` also succeeded; cash checkpoint `29cf486` is retained.
Shell **215** identifies the final verification pass after these source updates
and the added deployed-snapshot check; no financial implementation changed.

Final production verification (`47495107280`, shell **215**):

- [x] The deployed `/lpbook.json` is fresh and complete.
- [x] Full LP Book, UNI LP accounting, Base valuation, widget, vault and Fables
  APIs pass without LP backlog, unread positions or reading-budget errors.
  Full LP Book used 40 upstream calls within the unchanged Free allowance.
- [x] Browser job `145596918174` passes all three routes: **LP Book LIVE**
  (3 positions, no warning), **Portfolio LIVE** (no chain warnings) and
  **UNI Hub LIVE** (capital, history and LP cards available, no warning).
  All three rendered without JavaScript errors. Recoverable initial transport
  failures remain in the sanitized metadata and are not described as absent.
- [x] Base UNI trade history and UNI cash history pass after their collectors
  refreshed both recent chains and the cash ledger to their verified heads.
- [ ] Separate optional `chain=bnb` UNI trade-history probe still reaches its
  bounded transfer-reading limit (569 blocks remained in that attempt).
  This keeps the wider API job red; the default Base history and all three
  browser routes pass. No BNB history or financial values were discarded to
  make that check pass. It remains an explicit limitation outside this Base LP
  backlog repair.

The requested Base/Robinhood LP repair is published and verified live. The
collector cadence, source-to-website deployment and UI recovery were checked;
there is no claim that external RPC providers can never fail. Agent tasks,
AI learning, Cron and Telegram automation remain paused.

### V216 — dashboard refresh repairs, tested locally on 20 December 2026

LP Book gives each selected chain a turn before using the remaining history
allowance for up to three additional passes. Each pass uses the original
chain head and a separate copy of the last verified window. Failure discards
that window and reports the remaining blocks. The full and UNI history
limits remain 22 and 28 calls respectively, within the 46-call Worker limit.
The scheduled workflow now checks every 20 minutes and when the main branch
UNI jobs finish. It skips a healthy LP checkpoint younger than 45 minutes
unless the full snapshot is due. GitHub can delay these runs.

UNI Hub rechecks pending executions independently of the transfer cursor.
An upgrade requires the original receipt, block, owner, direction, raw UNI
and stablecoin movements, and verified pool or maker order. The cash reader
can use the same proof with its own receipt. The contract lists come from
[Uniswap SDK Core](https://github.com/Uniswap/sdks/blob/main/sdks/sdk-core/src/addresses.ts),
[Aerodrome](https://github.com/aerodrome-finance/contracts#deployments) and
[Slipstream](https://github.com/aerodrome-finance/slipstream#deployments).
BNB transfer filters cover at most 5,000 blocks each, or 1,000 for the
existing archive peer. An incomplete set leaves its checkpoint retryable.
The three UNI workflows report coverage after saving verified progress.
The older transfer archive has its own progress indicator.

Strategy uses one pinned block for pool values, 24-hour fees and the recent
range calculation. It fetches extra history only for missing earlier blocks.
The optional hedge has an independent request. A failed hedge leaves the fee
calculator usable. The browser probe now checks the Strategy page as well.

Local verification used the actual Worker handler with public Katana data.
At block 51,014,867 the grouped reading matched independent requests for
1,627 swaps across 13 pools, including fees, volume and all five range
periods. Replaying the 01:04:04 UTC LP checkpoint against Robinhood and
Katana caught up 221,956 and 28,659 blocks in 15 calls. This replay excluded
Base. Chromium checks covered English and Chinese at 320 and 1,280 pixels,
including simulated outages and offline recovery.

The checked-in trade history still needs two Base receipt proofs. The
BNB transfer and Base cash checkpoints also require fresh reads from
their providers. The deployment checks expose these gaps. The income
probe reports coverage per source, including missing Vault Bridge and
Sequencer revenue. No ledger values were edited for this repair.

### V220 — UNI Hub cash verification on 23 December 2026

[The initial live check](https://github.com/fung93/tiger-foundation-dashboard/actions/runs/51305986169/attempts/1)
found a Base provider access failure with 39,540 blocks still unchecked.
Quotes, LPs and current trades loaded. On a new tab, capital, value and P&L
remained empty because the last complete cash reading was over three hours
old. [The regular cash collector](https://github.com/fung93/tiger-foundation-dashboard/actions/runs/51306578199)
covered 65,045 blocks with no new movements. [The repeat browser check](https://github.com/fung93/tiger-foundation-dashboard/actions/runs/51305986169/attempts/2)
verified all three totals on v219. This recovery preceded the code repair.

The v220 reader checks up to 120,000 Base blocks for inactivity in pairs of
5,000-block ranges. Each batch must identify the chain and the same head hash.
Any transfer, LP operation or inconclusive result requires the regular receipt
scan. Final checks still cover balances, LP liquidity, receivables and the
block hash. An offline replay between the two recorded checkpoints matched
the collector's result in 14 upstream requests with one simulated denial.

A main-branch pool refresh also wakes the cash collector when the recorded
reading is at least 30 minutes old or incomplete. A partial run preserves
one previous complete ledger separately from the resume point. On reload,
the Hub can use it with fresh prices only after replaying the receipts and
matching wallet UNI and open LPs. The Hub shows the original verification
time in Malaysia and stays PARTIAL until fresh checks succeed. If these
checks fail on first load, the figures remain unavailable.

### V221 — vKAT refresh recovery on 23 December 2026

The v220 browser and the holdings API could both expose a JSON parser error
when a gateway returned an HTML document. Both cases reproduced locally.
The [public check](https://github.com/fung93/tiger-foundation-dashboard/actions/runs/51346144904)
retrieved a fresh holdings response at 21:40 MYT. It could not identify
which gateway served the earlier document.

The holdings reader now uses the three Katana sources already configured
for lending. It checks the network ID and block time, reads the amounts
at a fixed height and confirms the block hash before returning the result.
An unavailable seven-day comparison leaves the current rate visible.
Wallet and collateral balances are both required for the personal total.

The page validates the response and its original block time, preserves a
dated reading during an outage, and retries after 2.5 and 10 seconds before
returning to its minute poll. The release probe checks the four rendered
cards and their live status without logging personal amounts.

A local Chromium test with the Worker handler received a simulated HTML
gateway error, then a second HTML response from the primary chain source.
A real backup supplied block 51,290,921. All four cards recovered in 5.2
seconds and the personal amount matched the response. An independent test
with the first two providers disabled verified the third at block 51,290,829.
