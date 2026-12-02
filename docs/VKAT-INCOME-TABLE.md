# vKAT network income table

Requested 2 December 2026, with explicit authorization to push.

- [x] Rename the page title and shared navigation destination to **vKAT**.
  Keep `/vkat.html` and the three live Katana network cards.
- [x] Remove the personal vKAT/avKAT holdings section and its explanation from
  this page. Existing holdings APIs and other portfolio calculations remain.
- [x] Replace the revenue/buyback overview with one income table: Katana Swap,
  Katana Perps, Vault Bridge and Sequencer, with **1D / 7D / 21D / 30D** columns.
  Keep source evidence under a short disclosure. On phones, the table scrolls
  inside its frame with column headers visible.
- [x] Add the 21D period to the existing deterministic completed-UTC-day
  aggregation. Preserve integer USD calculations, immutable historical rows,
  separate buyback accounting and independent source coverage.
- [x] Preserve missing readings as unavailable. Partial sums identify recorded
  day counts/source coverage and use a subtotal label. Retained readings keep
  original reporting dates; old cached views without 21D are ignored.
- [x] Focused checks: revenue **120 assertions**, shared language **73**, and
  unchanged personal holdings API **160** pass.
- [x] `npm run check` passes all **100 suites**. Portfolio copies and
  `git diff --check` pass. No financial JSON is edited.
- [x] **303 browser assertions** pass: both languages/themes, 320/375/1366 px,
  all shared navigation menus, table arithmetic/coverage/zeros, retained source
  dates after failures, recovery and old-cache rejection. The full 1D header
  and amount fit initially at 320 px; the translated hint identifies scrolling.
- [ ] Verify the deployed page; production access has been blocked from this
  workspace in prior checks.

The saved ledger inspected during implementation has Swap/Perps coverage for
20/21 days and 29/30 days. Vault Bridge and Sequencer retained revenue have no
verified rows. This is saved-file evidence, not a new production-account check.

App cache, changed vKAT/revenue assets and Chinese copy use **197**. Unchanged
translation runtime/styles stay **194**, LP cards **196**, UNI Hub script **195**.
No financial JSON, provider configuration, secret or wallet permission changes.

Validation evidence: `/workspace/tiger-agent-validation/vkat-income-table/`.

## Personal avKAT card — 2 December 2026

The owner's next instruction explicitly requests a personal avKAT card and push.

- [x] Add **Your avKAT** beneath the network row. Show the full token quantity
  to two decimal places, with wallet and lending-collateral amounts beneath.
  Reuse `holdings.avkat.amount` and its existing components from the live API.
  This is the gross wallet/collateral holding; debt remains on Lending.
- [x] Require verified, finite, nonnegative amounts. Unknown readings do not
  become zero; a failed refresh keeps the prior reading and original time.
- [x] Keep the network row, income table and page name; leave personal vKAT
  hidden. Add no RPC calls, polling schedules or financial calculations.
- [x] Existing personal holdings **160 assertions** and language **73** pass.
- [x] `npm run check` passes all **100 suites**. **250 browser assertions**
  pass across both languages/themes and 320/375/1366 px, including exact
  totals/components, zero, invalid/missing data, retained source times,
  recovery and unchanged polling. Portfolio copies and `git diff --check` pass.
- [ ] Verify the production deployment from an accessible environment.

Changed vKAT page/script/style, Chinese copy and app shell use **198**. Revenue
assets stay **197**, translation runtime/styles **194**, LP cards **196** and
UNI Hub script **195**. No financial JSON or configuration changes.

Validation evidence: `/workspace/tiger-agent-validation/avkat-holding-card/`.
