# Investment analyst

Open [Agent](https://tiger-foundation-web.evalissol.workers.dev/agent.html) and sign in. **Review now** requests a fresh review. **Compare pools & track results** separates closed LP Book outcomes from paper studies. Older reports keep their original date. Refresh before using them.

## Connect OpenAI

In Cloudflare Workers & Pages open **tiger-foundation-dashboard → Settings → Variables and Secrets**. Add `OPENAI_API_KEY` as an encrypted **Secret** using a dedicated OpenAI project key with Responses API access. Keep it out of the public website Worker, repository, dashboard form, logs and chat. Ensure the private Worker has deployed the latest main commit with `cloudflare/wrangler.jsonc`. It uses the existing private D1 tables and Workflow. The website uses `cloudflare/web/wrangler.jsonc` and the existing gateway binding.

The analyst works in calculator mode without the secret. With fresh inputs, select **Review now** and look for **OpenAI reviewed** with a new timestamp. Check project usage separately in the OpenAI console. The public deployment probe checks the private service version and configuration only. A green probe cannot confirm a paid response.

The dashboard and Telegram chat continue using Cloudflare Workers AI. Only the dedicated analyst sends requests to OpenAI. It uses GPT-4.1 mini with structured output and storage disabled. Input includes rounded risk measures, counts of past outcomes and anonymous pool scenarios. Addresses, balances, chat text, transaction hashes and credentials stay out of the prompt. The model can select a supplied study or wait and flag a trade-off. The dashboard supplies every displayed number. No trade, signing or repayment tools are available.

## Timing and cost

- The risk monitor is scheduled every five minutes. Full observations adapt to available Workflow and database capacity. Source availability and scheduling may delay a reading.
- The analyst checks four-hour windows, a daily review at the configured Malaysian summary time and a Monday assessment. A scheduled review can cover both a time window and the daily assessment. Manual reviews are limited to four per Malaysian day. Telegram uses the existing linked account, alert and summary preferences. The separate legacy recurring review runner remains off.
- The private D1 counter reserves $0.02 per attempt, including failures. After 500 attempts in a Malaysian calendar month the analyst stops sending OpenAI requests. Input is limited to 12,000 encoded bytes and output to 250 tokens. The $10 reserve is an application allowance. Actual charges depend on [OpenAI pricing](https://openai.com/api/pricing/) and can differ from the reserve. It cannot cap spending by other applications or prevent account-level auto-recharge.
- **Pause tracking** stops new analyst reviews. Removing the Worker secret keeps calculations available without OpenAI spending. Set `AGENT_ANALYST_ENABLED` to `false` to disable this feature.

## How to read the evidence

Each comparison tests a hypothetical $1,000 balanced deposit at three widths, ±5%, ±10% and ±20%, snapped to usable ticks. The screen ranks half of conditional seven-day income plus the worse of two principal differences from holding the same tokens after a 15% rise or fall. These are stress assumptions, with no assigned probabilities. Base and BNB Chain use LP Guide fee growth and qualifying historical observations. Katana separates fee pools from staking rewards, excludes fees routed to the DAO and stops rewards at campaign expiry. Entry, exit, slippage, borrowing and gas costs can reverse the result. The deposit size is a comparison unit. It says nothing about available capital.

A loan crossing a limit now or under a 15% adverse move in its collateral-to-debt ratio takes priority. The avKAT/KAT shock is in KAT per avKAT. A change in KAT's dollar value alone does not translate into that shock. Missing LP or loan readings suppress new suggestions. Incomplete pools are excluded. Policy restrictions and declined positions take precedence.

A private journal retains the opening quote, units, reviewer, ranges and assumptions. At 1, 7, 14 and 30 days, the first matching observation within six hours supplies the principal mark against holding. Unobserved deadlines are missed. The income scenario holds the opening earning rate fixed, requires at least 80% interval coverage and counts only intervals up to six hours with both endpoints in range. This cannot capture every intraday exit. A campaign end caps income. After three seven-day observations from distinct opening dates with average containment below 80%, the next study considers a wider band where available. The dashboard separates model-reviewed and calculator-only results.

The closed-position replay looks at up to 100 recent closes. It compares the recorded LP outcome to the same token deposits held through closing. A separate experimental rule chooses the LP only when the same pool has at least three earlier closing dates and a positive combined difference. Otherwise, after the three-date minimum, it chooses holding. Only closes before each opening can inform that test. Results use the ledger as currently reconciled. Historical USD differences across trades are descriptive and can include overlapping capital. They are neither annualized portfolio returns nor evidence that the model would have made the same decisions.

## Offline checks

Run `node scripts/test-analyst-replay.mjs` for the closed ledger, `node scripts/test-analyst-paths.mjs` for historical pool paths and `node scripts/test-analyst.mjs` for D1, privacy, risk, budget and simulated OpenAI checks. These commands use no API credit.
