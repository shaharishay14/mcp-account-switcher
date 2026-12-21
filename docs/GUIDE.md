# Guide

The full how-to for MCP Account Switcher. For the short version, see the [README](../README.md).

## Quickstart (on your own computer, no Docker)

1. **Build** (Node 20 or newer):
   ```bash
   git clone https://github.com/shaharishay14/mcp-account-switcher && cd mcp-account-switcher
   npm ci && npm run build
   ```
2. **Configure.** Create `gateway.config.yaml` (git-ignored) with your servers and accounts:
   ```yaml
   upstreams:
     supabase:
       url: https://mcp.supabase.com/mcp
       auth: oauth
       accounts: [personal, acme]
       default: personal
   ```
3. **Log in** each account once. Your browser opens; pick the org (or account) that goes with the name:
   ```bash
   node dist/index.js login supabase personal
   node dist/index.js login supabase acme
   node dist/index.js accounts
   ```
4. **Connect your agent** (Claude Code here; wraithd and others below):
   ```bash
   claude mcp add --scope user account-switcher -- node "$PWD/dist/index.js" --config "$PWD/gateway.config.yaml"
   ```
5. **Use it.** Every upstream tool appears as `<tool>__<name>`, for example `supabase__list_projects`, with an optional `account` argument:
   - "List my Supabase projects" uses the active account.
   - "List the Supabase projects in acme" passes `account: "acme"`.
   - "Switch Supabase to acme" calls `accounts_switch`; later calls use it.
   - Tools that change data (`execute_sql`, `apply_migration`...) always need `account`. See [Write guard](#write-guard).

   Every result ends with a line like `(supabase account: acme)`, so you always see who acted.

## Connect an agent

### Claude Code

Each Claude Code session starts its own gateway, so each session has its own active accounts.

```bash
# every project (user scope)
claude mcp add --scope user account-switcher -- node /path/to/mcp-account-switcher/dist/index.js --config /path/to/gateway.config.yaml
```

Or for one project, add `.mcp.json` in the project folder (it holds paths only, no secrets):

```json
{
  "mcpServers": {
    "account-switcher": {
      "command": "node",
      "args": ["/path/to/mcp-account-switcher/dist/index.js", "--config", "/path/to/gateway.config.yaml"]
    }
  }
}
```

Restart Claude Code, run `/mcp` to see it connected, and ask Claude to call `accounts_list`.

### wraithd

```bash
wraithd mcp add switcher -- node /path/to/mcp-account-switcher/dist/index.js --config /path/to/gateway.config.yaml
wraithd mcp tools switcher
```

The gateway needs no `--env`: it reads tokens from its own keychain entries. It passes each upstream tool's hints through (`readOnlyHint`, `destructiveHint`), so wraithd's tiers still work: `list_projects` runs freely, `delete_branch` always asks.

wraithd's daemon keeps one connection open for all its runs, so they share one active account. For runs that may overlap, have them pass `account` on every call rather than relying on `accounts_switch`.

### Many agents, one gateway (HTTP mode)

Run one gateway and point every agent at it. Each connection (MCP session) gets **its own active accounts**, so one agent's `accounts_switch` never changes another agent's calls. Upstream connections and token refreshes are shared.

```bash
node dist/index.js serve --http 33419 --config gateway.config.yaml
```

```bash
claude mcp add --scope user --transport http account-switcher http://127.0.0.1:33419/mcp
wraithd mcp add switcher --url http://127.0.0.1:33419/mcp
```

It listens only on `127.0.0.1` and rejects requests whose `Host` isn't `127.0.0.1` or `localhost`, so web pages can't reach it. Set `GATEWAY_HTTP_TOKEN` to also require `Authorization: Bearer <token>` (in Claude Code: `--header "Authorization: Bearer <token>"`; in wraithd: `--header Authorization`).

When should you use which? stdio is the simplest: nothing to keep running. HTTP mode is better when several agents use the same accounts at once, because they share one connection per account instead of each refreshing tokens on its own.

### Claude Duet and claude.ai (remote mode)

Remote mode makes the gateway a **custom connector**: you add one URL in Claude Duet or claude.ai, sign in with your own password, and Claude gets all your accounts through it. It is free: you run it yourself, and nobody else holds your tokens.

```bash
export GATEWAY_PUBLIC_URL=https://your-gateway.example.com   # the https address apps will use
node dist/index.js serve --remote 33420 --config gateway.config.yaml
```

On the first start the gateway sets itself up:

- It makes the encryption key for what it saves, in `$GATEWAY_HOME/remote/secret.key` (readable only by you), and says so once. Back that file up. To use your own key instead, set `GATEWAY_SECRET` (32+ characters, for example `openssl rand -base64 32`).
- It prints a line starting with **First run** with a one-time setup code. Open `https://your-gateway.example.com/accounts`, type the code, and pick your owner password (12+ characters). That signs you in. The password is saved only as a salted hash, so the setup code is not needed again. To set the password from the environment instead, set `GATEWAY_OWNER_PASSWORD`.
- The page then shows a short **Getting started** list (add a tool, log in an account) and a **Connect your apps** box with your connector address and how to add it to Claude Duet, claude.ai and Claude Code.

The gateway still listens only on `127.0.0.1`. To give it a public https address for a quick try, run a free Cloudflare quick tunnel (no account needed) and use the address it prints as `GATEWAY_PUBLIC_URL`:

```bash
cloudflared tunnel --url http://127.0.0.1:33420
```

Log your upstream accounts in from the browser: open `https://your-gateway.example.com/accounts`, sign in with the owner password, and press **Log in** next to each account (for example your three Supabase organizations). Each one opens that service's own login page; pick the right account there and approve. You come back to the list, now showing **Logged in**. **Log out** forgets a login.

You can also change what the gateway holds right on that page, with no config file and no restart:

- **Add a tool**: pick a known server from the list (Supabase, Notion, Linear, Sentry, Atlassian, Shopify, Gmail, Google Drive, Google Calendar, GitHub) and name its first account. Each comes with its vendor's official URL (Shopify: a server the gateway runs, see [Shopify](#shopify)) and its write tools marked. For any other server, give its name, URL (https), whether it needs a login, and its first account name.
- **Add account**: another account under a tool, for example one more Supabase organization. Then press **Log in** next to it.
- **Rename**: give an account a new name from its ··· menu. Its saved login, its default mark and any chat that had it active move to the new name; agents use the new name in the `account` argument from then on.
- **Make default**: which account a new chat starts with for that tool.
- **Delete** an account or **Remove** a tool: this also forgets its saved logins.

**Gmail, Google Drive, Google Calendar and GitHub** don't let apps register themselves, so you bring your own OAuth client. Pick the tool, fill in **Client ID** and **Client secret**, and follow the steps shown under the form (for Google: enable the tool's MCP API, set up the consent screen, create a *Web application* client, and add the redirect URI the page shows, `https://your-gateway.example.com/accounts/callback`). The gateway asks Google for offline access, so the login keeps working. The secret is saved encrypted in `clients.enc` and never shown again. In a config file it looks like this (the secret comes from an environment variable):

```yaml
upstreams:
  gmail:
    url: https://gmailmcp.googleapis.com/mcp/v1
    auth: oauth
    accounts: [work, personal]
    oauth:
      client_id: 1234-abc.apps.googleusercontent.com
      client_secret: ${GMAIL_CLIENT_SECRET}
      scopes:
        - https://www.googleapis.com/auth/gmail.readonly
        - https://www.googleapis.com/auth/gmail.compose
        - https://www.googleapis.com/auth/gmail.modify
      params: { access_type: offline, prompt: consent }
```

For `mcp-gateway login` on your own computer, the Google client also needs the redirect URI `http://127.0.0.1:33418/callback`.

Connected apps see the change on their next call, and the gateway tells them the tool list changed. The changes are saved encrypted in `config.enc`. Your config file is read only the first time remote mode starts; after that the saved copy wins, so later edits to the file are ignored. Tools that run a command on the server, and accounts that use headers or environment variables, still come from the config file, because a web form shouldn't run commands or hold secrets. The upstream's login page sends you back to `https://your-gateway.example.com/accounts/callback`.

Then in Claude Duet or claude.ai add a custom connector with the URL `https://your-gateway.example.com/mcp`. A sign-in page from your gateway opens; type the owner password and press **Allow**.

What it does: the gateway is its own OAuth server (discovery, dynamic client registration, PKCE, refresh, revoke), and `/mcp` answers only requests with a token it issued. The sign-in form allows 10 tries per 15 minutes per address. The accounts page has its own sign-in with the same password, kept in an http-only cookie for 12 hours, and every button carries a secret value tied to that sign-in, so another website can't press it for you (CSRF). For now it has one owner per gateway.

What it saves, all encrypted (AES-256-GCM) with a key made from `GATEWAY_SECRET` (or `secret.key`), in `$GATEWAY_HOME/remote` (default `~/.mcp-account-switcher/remote`):

- `secret.key`: only when you didn't set `GATEWAY_SECRET`. This is the key itself, so keep the folder private and back it up.
- `owner.enc`: the owner password you picked on the page, as a salted scrypt hash.
- `config.enc`: your tools and accounts, as changed on the page.
- `clients.enc`: the secrets of your own OAuth clients (Gmail, GitHub...).
- `auth.enc`: the apps that connected and their tokens, kept only as hashes. A restart keeps the connector signed in.
- `users/<id>/tokens.enc`: each user's upstream logins, one file per user. Add them on the accounts page, or with `login <tool> <account> --remote` on the gateway's machine (and see them with `accounts --remote`, remove with `logout ... --remote`). These are separate from the logins in your keychain.

A `GATEWAY_SECRET` you set is never written to disk. If you lose or change the key, the gateway can't open the files: delete the `remote` folder, sign the connector in again and log the accounts in again.

### Put your gateway online (free)

The quick tunnel above gets a new random address every time it starts, and the connector stops working when the address changes. For a gateway you keep, give it a fixed address with a **named Cloudflare Tunnel**. Both Cloudflare's account and the tunnel are free; you need a domain that uses Cloudflare for DNS.

1. **Make the tunnel.** In the Cloudflare dashboard open **Zero Trust > Networks > Tunnels**, press **Create a tunnel**, pick **Cloudflared**, and name it. Copy the token from the install command it shows (the long value after `--token`).
2. **Give it an address.** On the tunnel's **Public Hostname** tab add a hostname such as `gateway.yourdomain.com`, with service type `HTTP` and URL `gateway:33420` (the gateway's name inside Docker Compose).
3. **Run the installer** in the repo folder (needs Docker Desktop or any Docker) and give it `https://gateway.yourdomain.com` and the token from step 1:
   ```bash
   ./scripts/install.sh
   ```
   By hand instead: `cp .env.example .env`, set `GATEWAY_PUBLIC_URL` and `CLOUDFLARE_TUNNEL_TOKEN`, run `echo 'upstreams: {}' > gateway.config.yaml`, then `docker compose up -d --build`. `GATEWAY_OWNER_PASSWORD` and `GATEWAY_SECRET` are optional now (see [remote mode](#claude-duet-and-claudeai-remote-mode)).
4. **Check it.** `curl http://127.0.0.1:33420/healthz` prints `ok`, and `docker compose logs -f gateway` shows what it does, including the **First run** line with the setup code. It restarts by itself after a reboot as long as Docker runs.
5. **Set it up** at `https://gateway.yourdomain.com/accounts` (setup code, owner password, tools, accounts), then [add it to Claude Duet](#add-it-to-claude-duet-as-a-custom-connector).

What runs: two containers. `gateway` is this project's image (`Dockerfile`): remote mode, listening on `0.0.0.0` inside its container only, as an unprivileged user. `tunnel` is Cloudflare's `cloudflared`, which opens an outgoing connection to Cloudflare, so you open no ports on your router. The encrypted store lives in the `gateway-data` volume and survives restarts and rebuilds. Don't remove that volume unless you mean to sign in and log every account in again.

No Docker? Run `node dist/index.js serve --remote` with the same variables (as in [remote mode](#claude-duet-and-claudeai-remote-mode)), point the tunnel's hostname at `http://127.0.0.1:33420` instead, and run `cloudflared tunnel run --token <token>` (or `cloudflared service install <token>` to keep it running).

The machine has to be on for the connector to work. A spare computer or a free-tier cloud VM works as well as your laptop.

### Deploy for others (one click)

Anyone can run their own copy: fork the repo and either use the Compose setup above, or deploy to Render with its blueprint (`render.yaml`):

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/shaharishay14/mcp-account-switcher)

Render builds the Dockerfile, makes `GATEWAY_SECRET` for you, and asks for `GATEWAY_OWNER_PASSWORD`, `GATEWAY_PUBLIC_URL` (your `https://<name>.onrender.com` address, which you see after the first deploy; set it then and redeploy) and `GATEWAY_CONFIG_YAML` (the text of your `gateway.config.yaml`). The button needs a public repository (or your own fork).

Render's **free** instances have no persistent disk and go to sleep when idle, so every restart would forget your sign-in and logins. The blueprint therefore uses Render's smallest paid instance with a 1 GB disk; check Render's prices before deploying. The free way is the Compose setup on a machine you already have. Each person's gateway holds only their own tokens: there is no shared service.

Settings for any host that runs containers:

| Variable | What |
| --- | --- |
| `GATEWAY_PUBLIC_URL` | Your https address, no path |
| `GATEWAY_OWNER_PASSWORD` | Optional. Sign-in password, 12+ characters. Without it, pick one on `/accounts` with the setup code from the log |
| `GATEWAY_SECRET` | Optional. Key for the encrypted store, 32+ characters. Without it, one is made in `$GATEWAY_HOME/remote/secret.key`. Losing the key means signing in again |
| `GATEWAY_CONFIG` or `GATEWAY_CONFIG_YAML` | Path to a mounted config file, or the YAML text itself |
| `GATEWAY_HOME` | Where the store goes. `/data` in the image; put a persistent volume there |
| `GATEWAY_LISTEN_HOST` | `0.0.0.0` in the image (default `127.0.0.1` outside it) |
| `GATEWAY_TRUST_PROXY` | How many proxies sit in front, for the sign-in rate limit. Default `1` when not on `127.0.0.1` |
| `PORT` | Port to listen on. `33420` in the image; hosts like Render set their own |

The image answers `GET /healthz` with `ok` for health checks.

### Add it to Claude Duet as a custom connector

1. Where you add connectors (in Claude Duet, **Settings > Plugins** or **Connections**; on claude.ai, **Settings > Connectors**), choose to add a **custom connector** and paste `https://gateway.yourdomain.com/mcp`, your address with `/mcp` on the end.
2. A sign-in page from **your** gateway opens. Type your owner password and press **Allow**.
3. If you haven't yet, log each upstream account in at `https://gateway.yourdomain.com/accounts`.
4. Ask Claude to call `accounts_list`. You should see every account, and tools like `supabase__list_projects` with an `account` argument.

## Sharing one gateway

Off by default. With it on, a few people share one server, one tunnel and one connector address, and each sees only their own tools, accounts and logins.

**Turn it on** (on the server, in the gateway's `.env`):

```bash
GATEWAY_MULTI_USER=1
# GATEWAY_MAX_USERS=20   optional cap
```

Then restart: `docker compose up -d` (or restart `serve --remote`). Nothing moves on disk and there's no migration: your tools, logins and connected apps stay as they are.

**What changes for you, the owner:**

1. The sign-in pages (the accounts page, and the one Claude opens when it connects) now ask for a **name and password**. Your name is `owner`, with your owner password.
2. On `/accounts` you get a **People** section below your connections.

**Add a person:**

1. In **People**, type a name (like `alex`) and press **Add person**.
2. Copy the invite code it shows. It works once, for 24 hours, and is shown only now. Send it to them however you like.
3. They open `https://gateway.yourdomain.com/accounts`, choose **I have an invite**, type their name, the code and a password (12+ characters), and they're in.
4. They add their own tools and log in their own accounts on the same page, then add `https://gateway.yourdomain.com/mcp` as a custom connector and sign in with their name and password.

**Forgot password:** in **People**, open the person's `···` menu and choose **New invite**. Their old password stops working and they set a new one with the new code.

**Remove a person:** `···` then **Remove**. Their app connections stop at once, their open sessions close, and their folder (tools, client secrets, logins) is deleted.

**What each person gets:** their own tools list, their own OAuth client secrets and their own logins, in their own encrypted folder (`remote/users/<id>/`). New people start with no tools; the tools in `gateway.config.yaml` belong to the owner. Two people can both have a tool called `notes` with different accounts; neither can see, switch to or call the other's.

**Turning it off again** (`GATEWAY_MULTI_USER=0`): back to password-only sign-in for you. Other people's tokens are refused, but their data stays, so turning it on again brings them back.

**Who can read what:** each person's files are encrypted with their own key, made from `GATEWAY_SECRET` and their user id. The page never shows you anyone else's tools or logins. But whoever runs the server and holds `GATEWAY_SECRET` could decrypt them, so only share a gateway with people who trust you with their logins. More in [SECURITY.md](../SECURITY.md).

## Speed

The gateway adds well under a millisecond or two to a tool call. Measured with `npm run bench` (a fake MCP server and the gateway, both on one machine, 300 calls each, Node 22, Linux cloud VM):

| | Median | p95 |
| --- | --- | --- |
| Straight to the server | 1.63 ms | 2.22 ms |
| Through the gateway | 2.35 ms | 4.17 ms |

So about 0.7 ms per call. The network time to the real server (Supabase, Notion...) is the same either way. Run it on your machine for your own numbers.

On the accounts page, **Test** next to an account connects as it and shows how many tools the server has and how long that took, or a clear note when the login has expired.

## Configure upstreams

Start from `gateway.config.example.yaml`. The gateway reads `--config <path>`, else `$GATEWAY_CONFIG`, else `./gateway.config.yaml`. Secrets stay out of the file: write `${ENV_VAR}` and set the variable.

- `url` (HTTP server) or `command` + `args` (local stdio server; the gateway starts one process per account)
- `auth`: `oauth` (log in with `login`), `header` (per-account headers), `env` (per-account env vars) or `none`
- `accounts`: names, or `{ name, headers }` / `{ name, env }`
- `default`: the account that starts active (else the first)
- `write_tools_require_account`, `write_tools`, `read_tools`: see [Write guard](#write-guard)

## Log in OAuth accounts

```bash
node dist/index.js login <tool> <account>
node dist/index.js accounts                 # who is logged in
node dist/index.js logout <tool> <account>  # forget one account
```

The login listens on `http://127.0.0.1:33418/callback` for the browser to come back (change it with `--port`). It uses PKCE and registers itself with the server automatically, so you don't create an OAuth app by hand. Expired tokens refresh by themselves; if a refresh is refused, the tool result tells you which `login` command to run again.

### Shopify

Shopify's hosted MCP server (`setup.shopify.com/mcp`) only lets in apps Shopify has approved, so it refuses the gateway with "does not support dynamic client registration". Instead, the gateway runs the open-source [Shopify Admin MCP server](https://github.com/GeLi2001/shopify-mcp) (`shopify-mcp`, pinned to one version) once per store, with keys from a Shopify app you make yourself. It swaps the keys for a fresh 24-hour Admin API token by itself.

One account is one store. Several Shopify logins, each with several stores, is just several accounts (for example `acme-main`, `acme-outlet`, `client-shop`).

**1. In Shopify, once per organization** (each Shopify login that owns stores):

1. Open the [Dev Dashboard](https://dev.shopify.com/dashboard/), signed in to the organization that owns the stores, and create an app.
2. In the app's version, pick the Admin API scopes the agent may use (for example `read_products`, `write_products`, `read_orders`, `read_customers`) and release it.
3. Install the app on every store of that organization you want in the gateway.
4. In the app's **Settings**, copy the **client ID** and **client secret**.

These keys only work for stores in the same organization as the app. For a client's store in their own organization, have them make an app there and share its keys, or give you an Admin API access token.

**2. On the accounts page:**

1. **Add a tool**, pick **Shopify**, name the first account (like `acme-main`), and fill in the store address (`acme-main.myshopify.com`, or just `acme-main`), the client ID and the client secret. Press **Add**.
2. For each other store, open the `···` menu next to the **shopify** tool and fill in **New store account**. For a store of the same app, the client ID is enough: the saved secret is reused.
3. Press **Test** next to an account. "Working: N tools" means the keys and the store match.

The keys are saved in the gateway's encrypted config (`config.enc`) and never shown again. The first call to a store downloads `shopify-mcp` with `npx`, so it takes a few seconds once.

Or in `gateway.config.yaml`:

```yaml
upstreams:
  shopify:
    command: npx
    args: ["-y", "shopify-mcp@1.0.8"]
    auth: env
    accounts:
      - name: acme-main
        env:
          MYSHOPIFY_DOMAIN: acme-main.myshopify.com
          SHOPIFY_CLIENT_ID: ${ACME_SHOPIFY_CLIENT_ID}
          SHOPIFY_CLIENT_SECRET: ${ACME_SHOPIFY_CLIENT_SECRET}
      - name: client-shop
        env:
          MYSHOPIFY_DOMAIN: client-shop.myshopify.com
          SHOPIFY_ACCESS_TOKEN: ${CLIENT_SHOP_TOKEN}
    write_tools: [manage-product-variants, manage-product-options]
```

Every Shopify write tool (create, update, delete, and the two `manage-` tools) needs an explicit `account`, so a product never lands in the wrong store.

If you added Shopify before this change, it points at `setup.shopify.com/mcp` and can't log in: remove that **shopify** tool on the accounts page and add it again as above.

## Secrets

Never commit tokens. `gateway.config.yaml` is in `.gitignore`, and tokens never touch the repo or the config.

OAuth tokens live in your **OS keychain** (Keychain on Mac, Credential Manager on Windows, Secret Service on Linux), one entry per account under `mcp-account-switcher`. Logins saved by M4 in the plaintext `tokens.json` are moved into the keychain the first time you run any command, and the file is deleted.

No keychain (a server or container)? Set `GATEWAY_PASSPHRASE` and tokens go into an encrypted file (`~/.mcp-account-switcher/tokens.enc`, AES-256-GCM). Set `GATEWAY_TOKEN_STORE=file` to use the file even when a keychain exists. With neither, `login` stops and tells you what to set. There is no plaintext fallback.

Error messages and logs have tokens, header values and secret-looking strings replaced with `[redacted]`.

## Write guard

Tools that change data (send, delete, update, execute...) **need an explicit `account`**. Without it the call is refused and nothing reaches the upstream:

```
supabase__execute_sql changes data, so it needs an explicit account. Call it again with "account" set to one of: personal, acme. (The active account is "personal", but write tools never use it by default.)
```

The gateway decides what counts as a write from your config first, then the server's own hints (`readOnlyHint`, `destructiveHint`), then words in the tool name. Fix a wrong guess per upstream:

```yaml
upstreams:
  supabase:
    write_tools: [some_tool]   # always needs account
    read_tools: [other_tool]   # never needs account
    write_tools_require_account: true   # default; false turns the guard off
```

## Develop

```bash
npm install
npm run check     # lint + typecheck + tests
npm run build     # compile to dist/
npm run dev       # run the gateway on stdio from source
npx @modelcontextprotocol/inspector node dist/index.js   # poke it by hand
```

See [PLAN.md](PLAN.md) for the build plan.

| Milestone | What | State |
| --- | --- | --- |
| M0 | Scaffold + `hello` tool | ✅ |
| M1 | Account store | ✅ |
| M2 | `accounts_list` / `accounts_current` / `accounts_switch` | ✅ |
| M3 | Proxy one upstream | ✅ |
| M4 | OAuth login CLI | ✅ |
| M5 | Keychain storage + write guard | ✅ |
| M6 | Per-session accounts, HTTP mode, setup snippets | ✅ |
| M7 | Remote connector mode: own OAuth, encrypted storage, accounts page, self-hosting | ✅ |
