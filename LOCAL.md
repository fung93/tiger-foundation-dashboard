# Open Tiger Foundation on your own computer

1. Install Node.js 24 LTS from [nodejs.org](https://nodejs.org/) if needed.
2. On Windows, extract the whole folder and double-click **Start Dashboard.cmd**. On macOS or Linux, open a terminal in this folder and run `npm run dev`.
3. Open [the dashboard](http://127.0.0.1:4200/) on that same computer. Leave the terminal running. Press Ctrl+C in the terminal to stop.

The local server listens only on this computer. Its pages and APIs can still contact external market and blockchain services for live readings. Saved history starts with the files in this folder. GitHub stays public with its existing update jobs. Pull updates to pick up new saved readings.

## Optional local agent

The private cloud database, access key, chat history and OpenAI key stay in Cloudflare. The local agent uses its own database at `.tiger-foundation/investment.sqlite` in your home folder. It starts with monitoring paused. Local automatic checks use no OpenAI credit.

To enable it on Windows, search for **Edit environment variables for your account** in the Start menu. Under **User variables**, choose **New** for each setting.

- Set `TIGER_LOCAL_ACCESS_KEY` to a unique random passphrase between 24 and 512 characters. Use this one to sign in on the local Agent page.
- For OpenAI chat, set `TIGER_LOCAL_OPENAI_KEY` to an OpenAI API key. Keep it out of the browser, the project folder and Git. When enabled, chat sends your question and relevant dashboard information to OpenAI.

Close and reopen the launcher after saving. Manual OpenAI requests use the local agent's own $10 monthly limit. This counter is separate from the private cloud database. Paid cloud reviews are paused. The only exception is finishing the one previously requested LP conversation check.

## Website pause

Cloudflare's HTTP entry point denies dashboard requests even if someone later enables a public URL. If reached, the service worker only removes the old offline app. The internal monitoring service uses a private binding for reads. Both workers.dev routes and deployment preview URLs are disabled.

The conversation check runs inside the private Cloudflare workflow **tiger-investment-reviews**. Its **Assess LP conversation quality** step records pass/fail flags only. OpenAI grades the wording, and the dashboard checks the prices and deposit math independently. A restored reply uses a recalculation for a question that already reserved credit. The wallet, answers and access keys are excluded from that step's output.

A website pause cannot recall downloaded files, browser copies that stay offline or old public GitHub commits. Check repository visibility separately. Do not forward the local port or publish a preview.
