# Fresh investment agent

Use these steps **after both Cloudflare deployments succeed**. Previous chat, Telegram and gateway setup instructions are historical.

1. In **Cloudflare → Workers & Pages**, check production deployments of `tiger-foundation-dashboard` and `tiger-foundation-web`. The private Worker now accepts only the website’s service binding. Its public address is disabled. The website uses `INVESTOR_SERVICE`. It never needs a secret.
2. On **tiger-foundation-dashboard → Settings → Variables and Secrets**, add two encrypted secrets. Generate a new 40-character password for `INVESTOR_ACCESS_KEY` and save it in a password manager. Use a new [OpenAI project key](https://platform.openai.com/api-keys) with Responses API write access for `INVESTOR_OPENAI_KEY`. Allow GPT-4.1 mini. Save and deploy both. Keep the keys separate and out of chat, GitHub and screenshots.
3. Open [Investment agent](https://tiger-foundation-web.evalissol.workers.dev/agent.html). Sign in with the new investment password. Risk checks start on deployment. Adding both secrets enables scheduled OpenAI reviews and can spend API credit. If you previously paused monitoring, choose **Start monitoring** to resume. In **Insights**, choose **Risk first → Review now**. A fresh **OpenAI reviewed** result and [project usage](https://platform.openai.com/usage) confirm the connection. **Calculated** means only the local calculation was available for that review. Missing readings can prevent a model call.
4. Check the timestamp in **Risk** after 5–10 minutes. The five-minute risk check makes no model calls. Eligible investment reviews run roughly every four hours with daily and Monday reviews. **Pause monitoring** stops future reviews. Signing out only ends the browser session.
5. Verify the old agent routes return HTTP 410 through the website. In Cloudflare confirm the old `tiger-portfolio-review` workflow has no running or queued jobs. Stop remaining old jobs. Keep the new `tiger-investment-reviews` workflow and one five-minute Cron trigger. Revoke the old dedicated bot token in BotFather and any dedicated old OpenAI key with the provider. Avoid revoking credentials used by other services. Remove retired secrets after validating the replacement. Keep the private D1 database.

The chat release includes one connection check at the first enabled scheduled review with both secrets. It reserves $0.02 and asks GPT-4.1 mini to repeat a random code. It sends no holdings, notes or conversation. The public status exposes only the verification flag for the tested key for 24 hours. A browser refresh cannot run this check. A new answer in Chat remains the way to test after changing keys.

## Asking your first question

1. Open **Chat**, type your investment question in your own words and press **Send**. OpenAI can read relevant dashboard records when needed. You can ask follow-up questions in the same conversation.
2. Look for **OpenAI answer** with a new timestamp. When the agent consults your records, open **Dashboard readings** to check its figures and dates. Connection errors leave your question in the text box for you to retry.
3. Use **Public research** for news or recent market events. Ask a public question without personal details. Check the linked sources. The dashboard keeps your investment records, notes and previous messages out of that search.
4. Chat automatically remembers explicit goals, risk and range preferences, decisions and outcomes from your own words. Review up to 12 statements in **Insights → Remembered from chat**. **Forget** removes a statement from memory and excludes its source turn from future prompts. **Clear chat** clears the 12 recent exchanges and leaves memories and paper studies in place. Public research is excluded from memory.

Never enter passwords, wallet recovery phrases, keys or private identifiers into chat. **Pause monitoring** pauses scheduled work. Sending an AI question still uses the shared allowance.

## What the agent learns

- **Insights → Results and weekly review** compares closed positions with holding the same deposits. Book profit excludes unverified expenses. Identified single-position transaction gas stays in native units. Time in range is an average of recorded percentages. The agent uses private records and current calculations for future answers. It does not retrain the underlying model or change risk limits.
- The agent reads LP deposits, withdrawals, opens, closes and verified UNI receipts. A different range opened on the same pool within an hour of closing is a possible reset. A recent chat about the same asset cannot establish intent. Loan share changes and total avKAT balance changes are observations between readings. They can miss changes that reverse between readings.
- Standard simulated ranges selected in Insights and eligible Chat replies are tracked at 1, 7, 14 and 30 days while monitoring is on. Chat adds up to two distinct pool studies each Malaysian day. A single LP close counts once. APR error requires an earlier fee study with the same pool and ticks in the previous 24 hours, at least an hour with no capital adjustment, and comparable income. Older outcomes without a matching study cannot establish forecast accuracy.
- After each Malaysian week the agent compares activity and performance with the prior week. Lessons about range coverage, holding and APR use up to 30 closes with at least three separate closing dates. Weekly evidence and preference categories can guide later comparisons. Ageing quotes remain visible as historical results. **Review now** rechecks the sources and explains any gaps.

## Risk notifications

Open the bell beside **Agent** or inside the agent. The monitor checks every five minutes when enabled. It records loan limit breaches including a 15% collateral stress test, LP range exits or prices within about 1% of an edge, APR declines of at least 20% against a comparable baseline, 50% or more LP concentration, and missing readings. The newest 60 alerts stay in the private inbox. **Mark all as read** only acknowledges alerts already displayed. A signed-in dashboard refreshes the badge every minute while visible. Alerts are available on return when the browser was closed. Phone push, email and Telegram are off.

## What starts fresh

There is no migration. The new service creates a separate `investor_state` table inside the existing D1 container on the first scheduled run or sign-in. Previous sessions, owner key, chats, limits, Telegram, pending messages, studies and learned preferences are disconnected. Original records are archived. The financial dashboard and the new agent read the same wallet and LP Book records. The agent cannot sign, trade, repay or modify those ledgers.

Each scheduled or manual review reserves $0.02. Chat reserves $0.02 for a direct answer or $0.04 for a reply that requires a dashboard lookup. A public research question reserves $0.06. These share a $10 application allowance per Malaysian month. Failed submissions count towards the allowance. You can request up to four manual reviews per Malaysian day. The application counter cannot cap account billing or include previous agent usage. Configure project alerts independently.

See [Investment analyst](INVESTMENT-ANALYST.md) for calculation assumptions. Historical performance belongs to actual positions. Simulated outcomes need new observations at 1, 7, 14 and 30 days.
