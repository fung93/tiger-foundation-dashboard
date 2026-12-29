# LP Guide and earnings calendar

LP Guide and calendar values use USD. Saved estimates stay in this browser.

## LP Guide

Choose a pool, starting asset and price range. The six periods are 1, 3, 6, 12 and 24 hours and 7 days.

- **While in range** assumes a fully active position for the selected duration. The expected amount also accounts for the time in range on sampled paths. APR annualises the daily rate without compounding.
- The guide shifts historical tick movements to today's tick. It interpolates between readings and drops paths with a gap longer than the selected duration bounded to 2–12 hours. Each sampled starting day gets equal weight. At least three such days are required. A sampled path can miss a short excursion.
- The percentage shows how often the price stayed inside, or entered if it began outside. The lower price scenario uses the 20th percentile of the daily groups of ending price moves. It values principal only. Larger losses are possible.
- **Compare with my current LP** uses the selected position's current principal for both ranges. The entered budget still controls the standalone estimate. Both sides use the same horizon and price history. Pool fees are shared with competing liquidity after removing the existing deposit where active.
- Enter expected gas and swap costs including slippage. Extra fees equal move fees less keep fees and both costs. Payback assumes the extra fees arrive steadily. It is undefined when the new range has no gross fee advantage. Price exposure can outweigh any extra fees.
- The open comparison shares one Base LP check per minute. A saved position is labelled with its recording time.

## Earnings calendar

On Portfolio, use the calendar icon on the Average Value Change card. The card itself still cycles through periods. LP Book has a labelled button. Select a day for exact amounts.

| Measure | Calculation |
| --- | --- |
| Total value change | Latest combined balance on that MYT date minus the previous day's balance. It includes deposits, withdrawals and market moves. |
| Wallet change | Daily gain or loss in the combined liquid balances of the main portfolio and Tiger Vault. |
| DeFi position change | Daily gain or loss in the rest of the portfolio, including LPs, net lending, locks and rewards still in positions. |
| LP fees collected | Trading fees collected that day, shown as a positive amount at the time of collection. Katana incentives and returned LP principal are excluded. |

Wallet and DeFi changes add up to the total change. Each compares the last complete reading on that date with the last one on the previous MYT date. A missing day leaves a dash for the comparison.

Collected fees already enter wallet balances. Adding the receipt to the balance change would count the transfer twice. LP Book supplies trading receipts for Katana, Robinhood and Base. The separate claims record supplies Arc and older trades. The same chain and day are never counted from both sources.

The calendar keeps the latest complete snapshot for each Malaysian date in `history.json` under `calendar`. The existing UTC chart stays separate. `scripts/calendar-archive.mjs` reconstructs the additional series from versioned data snapshots. It skips missing and carried-forward vault readings.

## Daily avKAT compounding

The vKAT page shows KAT reinvested in the entire avKAT vault over seven MYT dates. Today is cumulative through the confirmed block displayed below the table. Deposits, withdrawals and vault share transfers do not count.

The USD column uses the KAT/vbUSDC pool price at 23:59:59 MYT for completed days and the latest confirmed reading for today. It treats one vbUSDC as one US dollar. The seven-day total adds the daily valuations before rounding. If a price is missing for a day with rewards, the table keeps the KAT amounts and shows a dash for that day's USD value and the USD total.

**avKAT / KAT change** shows how much the KAT backing one avKAT changed since the previous day's close. Each close uses the vault's `convertToAssets` reading at 23:59:59 MYT. Today uses the latest confirmed block. The percentage uses the preceding close as its base. The seven-day row compares the latest reading with the close before the first date. A dash means a required reading is missing.

**Your avKAT** shows the current gross USD value of the avKAT in your wallets and lending collateral. It uses the current conversion rate to KAT and the KAT price at the same block. The compounding table covers the entire vault.

The [Katana MCP contract reference](https://github.com/katana-network/katana-ai/blob/main/packages/katana-mcp/src/tools/analytics/contract-reference.ts) identifies the vault and compound strategy. The server matches each vault reward event to an equal KAT transfer to escrow and increase in the strategy's lock in the same transaction and block. Two block headers establish the one-second timestamp interval across the week. It sums integer KAT units before rounding for display.

Katana MCP provides [transaction lookups](https://github.com/katana-network/katana-ai/blob/main/packages/katana-mcp/src/tools/analytics/tx-lookup.ts) individually. The server retrieves up to eight uncached calls per refresh, starting with one per day. Only public vault transaction hashes go to MCP. The amount in a successful transaction must match the destination, block and on-chain event. The remaining amounts use the matched vault and strategy logs. The source line includes MCP only when a lookup supplied a verified amount. The public reader has no access to private agent state or account tools.

### Recovery after a Katana provider failure

The dashboard job saves the verified public vault events and prices in
`avkat-events.json`. An LP-only manual run leaves this file alone. A failed
refresh retains the last verified file. The live reader can start with that
file or a newer regional cache entry. It checks the saved block hash and
timestamp before adding new events and dropping days outside the MYT week.

The main RPC supports a full week. Thirdweb allows 1,000 blocks per request
and dRPC allows 100. The reader uses the smaller limits on those providers
and can save a verified part of a long gap for the next refresh. The page
marks an unfinished reading as saved, shows its original time and retries
after 30 seconds. Saved readings expire after 24 hours. Only final daily
closing prices carry forward. Today's quote is read again at the new block.
