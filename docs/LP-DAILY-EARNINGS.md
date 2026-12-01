# Average earnings per day on live LP cards

Requested 1 December 2026, with explicit authorization to push.

- [x] Add **Avg. earnings / day** at the bottom of the shared live LP card in
  UNI Hub, LP Book and the widget. Display dollars to two decimal places.
- [x] Compute in deterministic code: the position's own claimed and unclaimed
  fees/rewards at current prices, divided by elapsed 24-hour days since opening.
  Include time out of range. Exclude principal, price P&L, DAO fees and reward
  balances carried over from earlier positions. Top-ups do not reset the age.
- [x] Reuse existing verified fee amounts, pool prices and reward attribution.
  Require complete original tracking and a healthy current reading; missing
  coverage, prices or timestamps produce an unavailable value, never zero.
  Preserve raw precision until display. Add no network requests or schedules.
- [x] Preserve financial ledgers, settled results, existing APR/accounting,
  authentication and Lending's per-visit settings reset.
- [x] LP performance **755 assertions**, shared language **73 assertions** and
  existing token/card **42 assertions** pass. Cases include claim neutrality,
  fractional days/cents, top-ups, owner/DAO fees, KAT carry, zero and failures.
- [x] **86 browser assertions** pass across English/Chinese, both themes and
  320/375/1366 px, including live zero/unavailable/recovery, bottom placement
  and alignment across cards with unequal footer lengths.
- [x] App cache, changed LP assets and Chinese copy use **196**. Unchanged
  translator/CSS stay **194**; UNI Hub script stays **195**. Portfolio copies
  remain byte-identical. No saved financial JSON is edited.
- [x] `npm run check` passes all **100 suites**. After the footer alignment fix,
  browser checks, syntax and all **294** LP Book/widget refresh assertions pass.
  Portfolio copies and `git diff --check` pass.
- [ ] Verify the deployed site; direct production access has been blocked
  from this workspace.

Validation logs and screenshots:
`/workspace/tiger-agent-validation/lp-daily-earnings/`.

No new configuration, dependency, secret, paid service or wallet permission.
