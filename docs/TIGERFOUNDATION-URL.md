> **Historical setup only.** The owner has retired the public dashboard. Keep workers.dev routes and previews disabled. Follow the [local dashboard instructions](../LOCAL.md) for current setup.

# Free tigerfoundation address

Requested address: **https://tigerfoundation.evalissol.workers.dev**.

This uses a Workers Free website called `tigerfoundation` in the existing
`evalissol.workers.dev` account. No domain purchase is needed. The new website
reuses the same application, public financial snapshots and existing private
agent service. The current `tiger-foundation-web` deployment is retained during
setup; its configuration and automatic builds stay unchanged.

## Progress

- [x] Confirm the requested name and inspect hosting/authentication configuration.
- [x] Prepare a separate website configuration with the requested Worker name.
- [x] Keep the existing website, private Worker, D1 and paused agent settings.
- [x] Add a choice of old/new public address to read-only production verification.
- [x] Complete local checks and the new configuration's deployment dry-run.
- [x] Obtain the owner's explicit **push** authorization and publish this setup.
- [ ] Create/connect the new Worker in the real Cloudflare account.
- [ ] Verify the new public pages, live readings and scheduled snapshot deployment.
- [ ] Configure/verify private agent login on the new origin if required.

## Create the new website after the setup is pushed

1. Open Cloudflare → **Workers & Pages** → **Create application** → create a
   Worker connected to GitHub. Select `fung93/tiger-foundation-dashboard`.
2. Set the Worker name to **tigerfoundation** and production branch to **main**.
   Use the repository root as the build/root directory.
3. Set **Build command** to `npm run build:cloudflare`.
4. Set **Deploy command** to
   `npx wrangler@4.171.0 deploy --config cloudflare/web/wrangler.tigerfoundation.jsonc`.
   The new configuration must be used; the original one deploys the old name.
5. Keep the **Workers Free** plan and automatic production builds enabled.
   Deploy, then check **Settings → Domains & Routes** for
   `tigerfoundation.evalissol.workers.dev` with its workers.dev route enabled.
6. Open the new address and check Portfolio, LP Book, Lending and UNI Hub.
   The deployment must serve the website assets as well as the Worker APIs.
7. In GitHub → **Actions** → **Verify Cloudflare live refresh** → **Run workflow**,
   choose `https://tigerfoundation.evalissol.workers.dev`. Both API and browser
   checks use that selected address. Push-triggered checks retain the old
   website until the new address is verified and the default is changed.

The existing public collectors continue to commit to `main`. Connecting the
new website's automatic builds ensures those same snapshots reach the new URL.
Do not delete the working website while the new one is being verified.

If the existing website has optional `BASE_RPC_URL`, `BNB_RPC_URL` or
`ROBINHOOD_RPC_URL` bindings, configure the matching server-only bindings on the
new website from your private records. A new Worker does not inherit another
Worker's variables or secrets. The included public RPC fallbacks remain usable
when these optional bindings are absent.

## Private agent connection and sign-in

Public financial pages work independently of private agent credentials. For
private chat, add **AGENT_GATEWAY_SECRET** as a **Secret** on the new website
Worker, matching the existing private Worker `tiger-foundation-dashboard`.
The service binding and its private backend URL are already in the new config.
Never put the secret into chat, git, frontend files or an ordinary variable.

Cloudflare does not reveal an existing saved secret. Use the original value
from your private records. If it is unavailable, rotate it consistently on the
private Worker and both website Workers so the current relay is preserved.

After the new public website is verified and the owner is ready to switch,
set the private Worker's **AGENT_ORIGIN** to
`https://tigerfoundation.evalissol.workers.dev` and synchronize that origin in
`cloudflare/wrangler.jsonc` in the same cutover. Do not change this origin early:
the existing same-origin authentication only accepts its configured website.
Sign in again on the new address; cookies belong to their original host. The
existing D1 owner, journal and Telegram pairing remain on the same private
service. Telegram's webhook continues to use that private Worker's existing
address. Background agent tasks remain paused.

## Local and account limits

This workspace has no configured Cloudflare deployment credentials or gateway
secret. It can prepare/build/dry-run the new configuration, but cannot establish
name availability, create the account resource, copy saved secrets or verify
the new host until the account step is completed. The owner explicitly
requested **Push** after local review, authorizing publication of the prepared
repository setup. No Cloudflare deployment, secret rotation or agent-origin
change has been performed for this request.

Local validation passed all **111 project suites**, including **37** public
verification-target/metadata assertions, **66** website/asset/authentication
assertions and **28** private gateway assertions. The website build staged
**91** application assets, and Wrangler's dry-run accepted the new named
configuration and existing service binding (about 600 KiB uncompressed).
Workflow YAML, `git diff --check` and identical Portfolio copies also passed.
Wrangler's read-only account check confirmed this execution profile is not
authenticated. Live availability and the account setup remain unverified.
