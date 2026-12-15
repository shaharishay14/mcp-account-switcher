# MCP Account Switcher (gateway)

## Goal
Build one MCP server, the **gateway**, that sits between my agent and the real MCP servers (Gmail, Calendar, Drive, and so on). The agent connects to the gateway once. The gateway holds **many accounts per tool** and routes each call to the right one, so I never disconnect, reconnect or refresh to switch.

```
Agent ──► Gateway ──► gmail  (work)
                 ├──► gmail  (personal)
                 └──► drive  (work)
```

## Decisions already made
- Language: TypeScript, using the official `@modelcontextprotocol/sdk`.
- The gateway runs over stdio (for local agents) and streamable HTTP (for remote ones).
- Switching works two ways:
  1. **Active account** per tool, changed with `accounts_switch`. This is the "context switcher".
  2. **Per-call override**: every proxied tool gets an optional `account` argument.
- Tool names are namespaced as `<tool>__<original_name>`, e.g. `gmail__search_threads`.
- The gateway returns the account it used in every result, so it is always clear which one acted.

## Config (`gateway.config.yaml`)
```yaml
upstreams:
  gmail:
    url: https://example/mcp        # or command: for stdio servers
    auth: oauth                     # oauth | header | none
    accounts: [work, personal]
    default: work
    write_tools_require_account: true
```

## Milestones (stop after each one for review; one branch and one PR per milestone)

### M0: Scaffold
Repo setup, TypeScript, lint, tests, README. A "hello" gateway exposing one tool.
**Done when:** an MCP client can connect and call it.

### M1: Account store
Implement `accounts.ts`:
- `accounts[tool][name] -> credentials`
- `active[tool]`
- `switchAccount(tool, name)`
- `getCredentials(tool, override?)`
- Unit tests.

**Done when:** switching and override tests pass.

### M2: Meta tools
Add `accounts_list`, `accounts_current` and `accounts_switch(tool, name)`.
**Done when:** an agent can list accounts and switch with no restart.

### M3: Proxy one upstream
- Lazily open one upstream client per (tool, account).
- Fetch the upstream tool list and re-export it namespaced, with the optional `account` argument added.
- Forward calls with the right credentials.
- Include the account used in the result.

**Done when:** two mock upstream servers with different accounts get routed correctly (an automated test).

### M4: Login flow (OAuth)
- CLI: `gateway login <tool> <account>`.
- Opens the browser and runs PKCE with a localhost callback.
- Uses dynamic client registration where the upstream supports it.
- Stores the refresh token and refreshes silently.
- Also `gateway logout` and `gateway accounts`.

**Done when:** two real accounts can be added for one real upstream.

### M5: Safe storage and guardrails
- Tokens go in the OS keychain (libsecret on Linux, Keychain on Mac), with an encrypted-file fallback. Never plaintext.
- `write_tools_require_account: true` means send, delete and update tools **fail unless `account` is given explicitly**. This prevents acting from the wrong account.
- Redact tokens from logs.

**Done when:** a write call without `account` is rejected with a clear message.

### M6: Polish and integrate
- Send `tools/list_changed` on switch if needed.
- Active account per **session**, so parallel agents don't overwrite each other.
- Setup snippets for Claude Code and the wraithd agent.
- README with a quickstart.

### M7: Remote connector mode (works in Claude Duet and claude.ai)
Goal: anyone can add their own gateway as a custom connector by URL, for free, and each person sees only their own accounts. Builds on M6's HTTP mode. Split into small PRs, stop after each:
- **M7a, the gateway's own login:** the gateway is an OAuth authorization server (discovery, dynamic client registration, PKCE), so Claude Duet/claude.ai can connect to it as a custom connector. Each signed-in user gets their own account store.
- **M7b, server-side token storage:** upstream tokens stored encrypted per user on the server (the keychain isn't there). The key comes from a server secret and is never committed.
- **M7c, a small web page to add accounts:** log in to each upstream account (e.g. Supabase org 1, 2, 3) from the browser instead of the CLI, and see or remove them.
- **M7d, self-host and deploy:** a guide to run it on your own machine behind a free Cloudflare Tunnel, plus a one-click deploy to a free tier (Cloudflare Workers if practical, otherwise the simplest free host), so each person runs their own copy.
  - Done as: a Dockerfile (state in a `/data` volume), Docker Compose with a named Cloudflare Tunnel (the free path), and a Render blueprint for one-click deploy. Cloudflare Workers wasn't practical: the gateway is a long-running Node server with a local encrypted file store and stdio upstreams. Render's free tier has no persistent disk and sleeps, so the blueprint uses a small paid instance with a disk.

### M8: Easy for anyone (open-source tool people can actually set up)
Goal: a stranger goes from "found the repo" to "Claude uses my accounts" in about 10 minutes, without writing YAML or copying secrets by hand. Still self-hosted and open source: no shared service holding other people's tokens. One small PR each, stop after each:

- **M8a, accounts and tools from the browser (done):** the config moves into the encrypted store, edited from the web page. Add a tool, add an account name, log it in, rename, remove, set the default. No restart; the gateway reloads the upstream. `gateway.config.yaml` still works as an optional starting point (imported once).
  *For a new user:* no YAML to write, and adding a new account no longer means editing a file and restarting.
- **M8b, presets for known tools (done):** pick from a list (Supabase, Gmail, Google Drive, GitHub, Notion, Linear...) instead of typing URLs. A preset fills in the URL and auth type, and marks write tools.
  *For a new user:* "Add Supabase" is one click.
- **M8c, OAuth with your own client ID (done):** upstreams that don't offer dynamic client registration (Gmail's official MCP) take a client ID and secret, extra scopes and offline access. The preset shows a short step-by-step for creating them in Google Cloud. Stored encrypted.
  *For a new user:* Gmail and Drive work, not only servers like Supabase.
- **M8d, first-run setup wizard (done):** on first start the gateway generates `GATEWAY_SECRET` itself (saved in `/data`, shown once with a "save this" note), and the page walks through: set owner password, add first tool, log in, then shows the connector URL with a copy button and how to add it in Claude. Built as: the key goes in `remote/secret.key` (0600) when `GATEWAY_SECRET` is unset; the password is picked with a one-time setup code printed in the log (so nobody who finds the page first can claim it) and saved as a scrypt hash in `owner.enc`; the copy button waits for M8e (the page's CSP allows no scripts yet), so the address is in a read-only box.
  *For a new user:* one value to choose (the password) instead of four in `.env`.
- **M8e, friendlier UI (done):** one clean, styled page (mobile friendly, light/dark), status per account (logged in / expired / error), and a "test" button that calls the upstream's tool list.
  *For a new user:* they can see at a glance what works.
- **M8f, one-command install (done):** `curl ... | sh` (script readable in the repo) that checks Docker, writes `docker-compose.yml`, starts it, and offers two ways to get https: a Cloudflare quick tunnel for a trial, or a named tunnel with three plain steps and screenshots. Fixes the "missing file becomes a folder" Docker trap (no bind-mounted config file anymore). Drop the paid-only Render button from the main path; keep it as an optional extra. Built as `scripts/install.sh` run from a clone (a `curl | sh` line can point at it once the repo is public). It asks for the address (Enter = local try on 127.0.0.1) and an optional tunnel token, writes `.env` with no password or key (first-run setup does those), and prints the setup code. Changed from the plan: the config file mount stays, and the script makes an empty `gateway.config.yaml` so Docker never creates a folder there; dropping the mount would have made an existing server (one that hasn't saved `config.enc` yet) start with no tools. No quick-tunnel mode in the script, since its address changes on every restart.
  *For a new user:* one command, then the browser does the rest.
- **Look and motion for M8e, M8g and M8h (Shahar's direction, Dec 14):** white background with a faint dot grid, a bold black wordmark top left, a very large heavy sans-serif headline with a soft brown-peach to pink-purple gradient on key words, rounded pill inputs with a pastel gradient border and a black round button, and a quiet row of grey client names (Claude Code, Claude Duet, Cursor, VS Code). Our own name and wording, nothing copied from the reference. Motion stays restrained: fade up from 12px (8px on phones) with `cubic-bezier(0.22, 1, 0.36, 1)`, hero 0.8s on load, each later section 1s with a 0.1s delay when 15% of it is visible, once only; 2 to 4 step cards 0.1s apart; buttons scale 1.01 on hover and 0.99 on press; no blur, bounce or sideways travel; `prefers-reduced-motion` turns it all off. Plain CSS and a few lines of JS, no framework. The same look goes into the README images and the demo video.
- **UI restyle, Notion-like (Shahar's direction, Dec 15):** replaces the dot grid and gradient look on the landing page and the accounts page. Black on white (accounts page also dark), one bold sans with tight letter-spacing, soft gray fills, black and gray pill buttons. Real tool logos (Simple Icons paths, `src/logos.ts`). Landing: the logos orbit the gateway card on two rings turning opposite ways, with a pause button; still under reduced motion. Accounts page: one connections table grouped by tool, one colored chip per account (green Connected, amber Not logged in, red Expired/Error, gray set in config), a summary row of chips, one visible button only when something needs doing, everything else in a ··· menu; "Add a tool" is a drawer of logo chips. Our own mark and wording, nothing copied from Notion. Preview the page with `npx tsx scripts/ui-demo.ts`.
- **M8g, landing page (done, not published):** one short page (served by the gateway repo's GitHub Pages): the problem in one line, the demo GIF, 3-step setup, and an "Add as a Claude connector" guide. Your portfolio card links here instead of to the repo.
  *For a new user:* they see what it does before reading any code.
- **M8h, README, demo and going public (done except the GIF and going public, which wait for you):** short README with a ~30-second GIF switching between 3 Supabase orgs without reconnecting, an architecture diagram, the one-command install, how it keeps tokens safe, and limits. Plus screenshots, CONTRIBUTING, LICENSE (MIT), issue templates, a security note. Then, with your yes, make the repo public and list it in MCP server directories.
  *For a new user:* they understand it in a minute and trust it enough to try.

### Job-application angle (from the job-hunter channel)
What M8 should make easy to show a hiring manager, and where each lands:
- **Security story** (FDE interviews ask about this): OAuth with PKCE and dynamic client registration, per-user encrypted tokens, writes only with an explicit account, CSRF and rate limits on the page. A "Security" section in the README (M8h).
- **Infrastructure story** (closes the DevOps gap): Docker, CI, running 24/7 on AWS Lightsail behind a Cloudflare Tunnel. Optional Terraform for the Lightsail box in M8f's docs.
- **Numbers, one for the CV:** test count (116 today), the latency each call adds (a small benchmark script, added in M8e, results in the README), and the number of supported presets (M8b).
- **Demo:** the 3-org GIF and the architecture diagram (M8h), reused on the landing page (M8g).
- **Exposure, after the repo is public and only with your yes:** a deep-dive blog post and an X thread on the personal site, MCP directory listings, and GitHub stars as a sign people use it.

## Testing
- Two fake upstream MCP servers in the test suite, each returning a different identity.
- Tests for routing, override, switch, a missing account, token refresh and the write guard.
- One manual end-to-end check with real accounts at M4.

## Out of scope for now
A shared hosted service that holds other people's tokens (each person self-hosts instead), a desktop app, multiple owners per gateway, and syncing credentials between machines.

## Rules for the agent
- Work milestone by milestone, in order, on a branch, and open a PR per milestone.
- Keep each piece small and explain it simply in the PR description: the code first, then a plain walkthrough of what happens.
- If a design choice isn't covered here, pick the simplest option, note it in the PR, and keep going. Only stop for real credentials.
- Never commit secrets.
