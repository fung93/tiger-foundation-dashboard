# Investment analyst

Open [Agent](https://tiger-foundation-web.evalissol.workers.dev/agent.html) and sign in. **Insights → Review now** requests a fresh review. Read the main result for the most important risk or a simulated range. **Why this result?** explains the comparison and your LP history. Prices expire within 90 seconds. Request a new review for current estimates.

## Chat and your data

- **Chat** sends your own words to OpenAI together with your saved notes and recent conversation. It keeps as many complete exchanges as fit in the request. You can ask a follow-up, challenge an assumption or change the subject.
- Every question includes available portfolio, LP and loan readings. OpenAI can request one additional read of the relevant dashboard sections. The private service validates the request, runs the dashboard calculations and returns dated figures for the model to explain. General investment questions can be answered directly. If OpenAI fails, Chat shows an error and keeps your draft. Insights and Risk still show the available calculations.
- For current events, the private model can choose a public subject and focus from a fixed list. The isolated web search receives only those labels. The final answer combines the dashboard with cited evidence from a completed search. Check the links and source dates. If citations are missing or the allowance is low, Chat can still use dashboard data.
- The private Worker keeps up to 12 recent exchanges in D1. It sends OpenAI requests with storage disabled. Provider processing and retention policies still apply. Never enter credentials. Chat remembers explicit goals, risk preferences, preferred ranges, decisions and outcomes automatically. You can forget them in Insights. They inform personal chat. Saved notes do not change automatic risk thresholds or train a model.
- Personal answers can draw on the main account, Tiger Vault, wallet snapshots, Morpho, LP Book, LP Guide, UNI Hub, Katana Strategy, avKAT and the earnings calendar. A saved balance has its own date. Stress scenarios hold balances fixed and reprice covered positions. Missing assets make the result partial. Fee collections are reported separately so the same money is counted only once. Vault-wide compounding differs from individual gains.
- **Risk** flags loans, positions outside their range, positions within 100 price ticks of an edge (about 1%) and drops of at least 20% in measured APR compared with an earlier observation of the same position. That comparison needs at least one hour, resets about daily and restarts when liquidity changes. The tab indicator also highlights a single pool with at least half of open LP principal. Alerts appear inside the agent.

## Connect OpenAI

[Set up the fresh investment agent](INVESTOR.md) and sign in. The first scheduled run starts monitoring. A saved pause persists. The two new secrets live on the private Worker. The website uses a service binding.

The analyst works in calculator mode without the secret. With fresh inputs, select **Review now** and look for **OpenAI reviewed** with a new timestamp. Check project usage separately in the OpenAI console. The public deployment probe checks the private service version and configuration only. A green probe cannot confirm a paid response.

The scheduled and manual LP selector sends anonymous comparisons to OpenAI. It uses GPT-4.1 mini with structured output and storage disabled. Input includes rounded risk measures, counts of past outcomes and anonymous pool scenarios. Addresses, balances, chat text, transaction hashes and credentials stay out of the prompt. The model can select a supplied study or wait and flag a trade-off. The dashboard supplies every number in the review cards. No trade, signing or repayment tools are available.

## Timing and cost

- The risk monitor is scheduled every five minutes. Source availability and scheduling may delay a reading.
- The analyst checks four-hour windows, a daily review at or after 09:00 MYT and a Monday assessment. A scheduled review can cover both a time window and the daily assessment. Four full manual reviews are available per Malaysian day. Later checks still show calculated comparisons and skip new studies and OpenAI charges. The limit of two checks per minute applies throughout the day.
- The private D1 counter reserves $0.02 per OpenAI request, including failures. A direct chat reply or an LP review uses one request. An additional dashboard lookup and reply use two ($0.04). One public search adds $0.06 for $0.10 total. The shared allowance resets each Malaysian calendar month. Reviews are limited to 12,000 encoded request bytes and 250 output tokens. Each chat request is limited to 34,000 encoded bytes and 1,200 output tokens. The $10 reserve is an application allowance. Actual charges depend on [OpenAI pricing](https://openai.com/api/pricing/) and can differ from the reserve. It cannot cap spending by other applications or prevent account-level auto-recharge.
- **Pause monitoring** stops new checks and reviews. The owner can still request an AI answer in Chat. Removing `INVESTOR_OPENAI_KEY` keeps calculations available without OpenAI spending.

## How to read the evidence

Each comparison tests a hypothetical $1,000 balanced deposit at three widths, ±5%, ±10% and ±20%, snapped to usable ticks. The screen ranks half of conditional seven-day income plus the worse of two principal differences from holding the same tokens after a 15% rise or fall. These are stress assumptions, with no assigned probabilities. Base and BNB Chain use LP Guide fee growth and qualifying historical observations. Katana separates fee pools from staking rewards, excludes fees routed to the DAO and stops rewards at campaign expiry. Entry, exit, slippage, borrowing and gas costs can reverse the result. The deposit size is a comparison unit. It says nothing about available capital.

A loan crossing a limit now or under a 15% adverse move in its collateral-to-debt ratio takes priority. The avKAT/KAT shock is in KAT per avKAT. A change in KAT's dollar value alone does not translate into that shock. Missing LP or loan readings suppress new suggestions. Incomplete pools are excluded. The initial alert thresholds are 1.20 health and 70% LTV, capped by each loan’s liquidation threshold.

A private journal retains the opening quote, units, reviewer, ranges and assumptions. At 1, 7, 14 and 30 days, the first matching observation within six hours supplies the principal mark against holding. Unobserved deadlines are missed. The income scenario holds the opening earning rate fixed, requires at least 80% interval coverage and counts only intervals up to six hours with both endpoints in range. This cannot capture every intraday exit. A campaign end caps income. After three seven-day observations from distinct opening dates with average containment below 80%, the next study considers a wider band where available. The dashboard separates model-reviewed and calculator-only results.

The closed-position replay looks at up to 100 recent closes. It compares the recorded LP outcome to the same token deposits held through closing. A separate experimental rule chooses the LP only when the same pool has at least three earlier closing dates and a positive combined difference. Otherwise, after the three-date minimum, it chooses holding. Only closes before each opening can inform that test. Results use the ledger as currently reconciled. Historical USD differences across trades are descriptive and can include overlapping capital. They are neither annualized portfolio returns nor evidence that the model would have made the same decisions.

## Offline checks

Run `node scripts/test-investor-chat.mjs` for privacy, calculations, live-source failures, search isolation and the shared allowance, `node scripts/test-investor.mjs` for fresh sign-in, isolated storage and scheduling, `node scripts/test-analyst-replay.mjs` for the closed ledger, `node scripts/test-analyst-paths.mjs` for historical pool paths and `node scripts/test-analyst.mjs` for D1, privacy, risk, budget and simulated OpenAI checks. These commands use no API credit.
