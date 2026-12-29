# Fresh investment agent

Use these steps **after both Cloudflare deployments succeed**. Previous chat, Telegram and gateway setup instructions are historical.

1. In **Cloudflare → Workers & Pages**, check production deployments of `tiger-foundation-dashboard` and `tiger-foundation-web`. The private Worker now accepts only the website’s service binding. Its public address is disabled. The website uses `INVESTOR_SERVICE`. It never needs a secret.
2. On **tiger-foundation-dashboard → Settings → Variables and Secrets**, add two encrypted secrets. Generate a new 40-character password for `INVESTOR_ACCESS_KEY` and save it in a password manager. Use a new [OpenAI project key](https://platform.openai.com/api-keys) with Responses API write access for `INVESTOR_OPENAI_KEY`. Allow GPT-4.1 mini. Save and deploy both. Keep the keys separate and out of chat, GitHub and screenshots.
3. Open [Investment agent](https://tiger-foundation-web.evalissol.workers.dev/agent.html). Sign in with the new investment password. Risk checks start on deployment. Adding both secrets enables scheduled OpenAI reviews and can spend API credit. If you previously paused monitoring, choose **Start monitoring** to resume. Choose **Risk first → Review now**. A fresh **OpenAI reviewed** result and [project usage](https://platform.openai.com/usage) confirm the connection. **Calculated** means only the local calculation was available for that review. Missing readings can prevent a model call.
4. Check the risk timestamp after 5–10 minutes. The five-minute risk check makes no model calls. Eligible investment reviews run roughly every four hours with daily and Monday reviews. **Pause monitoring** stops future reviews. Signing out only ends the browser session.
5. Verify the old agent routes return HTTP 410 through the website. In Cloudflare confirm the old `tiger-portfolio-review` workflow has no running or queued jobs. Stop remaining old jobs. Keep the new `tiger-investment-reviews` workflow and one five-minute Cron trigger. Revoke the old dedicated bot token in BotFather and any dedicated old OpenAI key with the provider. Avoid revoking credentials used by other services. Remove retired secrets after validating the replacement. Keep the private D1 database.

## What starts fresh

There is no migration. The new service creates a separate `investor_state` table inside the existing D1 container on the first scheduled run or sign-in. Previous sessions, owner key, chats, limits, Telegram, pending messages, studies and learned preferences are disconnected. Original records are archived. The financial dashboard and the new agent read the same wallet and LP Book records. The agent cannot sign, trade, repay or modify those ledgers.

Each paid attempt reserves $0.02 against a new $10 application allowance per Malaysian month. At most 500 attempts, including failed requests, and four manual reviews per Malaysian day. The application counter cannot cap account billing or include previous agent usage. Configure project alerts independently.

See [Investment analyst](INVESTMENT-ANALYST.md) for calculation assumptions. Historical performance belongs to actual positions. Simulated outcomes need new observations at 1, 7, 14 and 30 days.
