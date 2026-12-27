# LP Guide and earnings calendar

All amounts use USD. Saved estimates and funding confirmations stay in this browser.

## LP Guide

Choose a pool, starting asset and price range. The six periods are 1, 3, 6, 12 and 24 hours and 7 days.

- **While in range** assumes a fully active position for the selected duration. The expected amount also accounts for the time in range on sampled paths. APR annualises the daily rate without compounding.
- The guide shifts historical tick movements to today's tick. It interpolates between readings and drops paths with a gap longer than the selected duration bounded to 2–12 hours. Each sampled starting day gets equal weight. At least three such days are required. A sampled path can miss a short excursion.
- The percentage shows how often the price stayed inside, or entered if it began outside. The lower price scenario uses the 20th percentile of the daily groups of ending price moves. It values principal only. Larger losses are possible.
- **Compare with my current LP** uses the selected position's current principal for both ranges. The entered budget still controls the standalone estimate. Both sides use the same horizon and price history. Pool fees are shared with competing liquidity after removing the existing deposit where active.
- Enter expected gas and swap costs including slippage. Extra fees equal move fees less keep fees and both costs. Payback assumes the extra fees arrive steadily. It is undefined when the new range has no gross fee advantage. Price exposure can outweigh any extra fees.
- The open comparison shares one Base LP check per minute. A saved position is labelled with its recording time.

## Earnings calendar

Open the calendar from Portfolio or LP Book. The daily breakdown includes the latest open LP mark, realised principal at close, sampled accrued tokens, fees paid, rewards claimed and Morpho interest. Accrual and payment are separate views of fees. Do not sum them. Interest requires unchanged shares between readings. Historical supply shares were unavailable before this feature. Missing values appear as a dash.

Portfolio change includes the vault. To see investment P&L, enter external deposits less withdrawals over the displayed interval, using zero when there were none. Transfers between tracked wallets are internal. The return divides the adjusted change by opening value. Confirmations are tied to the exact two readings. Replacing a reading requires a new confirmation.
