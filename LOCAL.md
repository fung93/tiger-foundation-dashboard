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

Close and reopen the launcher after saving. Manual OpenAI requests use the local agent's own $10 monthly limit. This counter is separate from the private cloud database. The cloud agent uses its own $10 monthly allowance for signed-in requests and enabled automatic reviews. To avoid a separate spend, leave the optional local OpenAI key unset.

## Keeping the dashboard local

All three Cloudflare Workers have workers.dev and version previews disabled. Both website Workers reject public requests, including direct requests for saved readings. The Cloudflare build stages only the JSON files needed by private services. It stops if a route, preview or static asset setting could make them public again.

Private monitoring still reads through a service binding. GitHub visibility and history updates are independent of the website. Keep the local server on loopback and never forward its port or post credentials to GitHub.

After a deployment, the **Verify public dashboard access is disabled** workflow checks the former sites, including UNI Hub, saved readings and APIs. To check from a browser, use a fresh private window. If a regular tab still shows an old copy, close it and clear site data for that specific workers.dev address. Previously downloaded copies can still open offline.
