<p align="center"><img src="docs/assets/banner.svg" alt="account switcher: Every account, one connector." width="100%"></p>

<p align="center"><b>A free, open-source MCP gateway.</b> Keep many accounts per tool (Supabase orgs, Notion workspaces, Gmail inboxes) behind one connector, and switch with a word instead of disconnecting and reconnecting.</p>

<p align="center"><a href="https://mcp-account-switcher.vercel.app"><b>Website</b></a> · <a href="#quick-start">Quick start</a></p>

<p align="center">Works with Claude Code · Claude Duet · claude.ai · Cursor · VS Code, and any MCP client.</p>

<p align="center"><img src="docs/assets/promo.gif" alt="Promo: one connector, every account" width="100%"></p>

---


## Why

MCP connectors hold one login each. If you work in three Supabase organizations, or a work and a personal Gmail, you either add the same server three times (and the agent guesses which one to use) or you disconnect and reconnect every time you switch.

Account Switcher sits between your agent and the real MCP servers. It holds every account, and each call goes to the account you chose:

- "List my Supabase projects" uses the active account.
- "List the projects in acme" uses that one account for that one call.
- "Switch Supabase to acme" changes the active account for the rest of the chat.

Every result ends with `(supabase account: acme)`, so you always see who acted.

## How it works

```mermaid
flowchart LR
  A[Your agent<br/>Claude, Cursor...] -->|one MCP connection| G((Account<br/>Switcher))
  G -->|personal's token| S1[Supabase<br/>org: personal]
  G -->|acme's token| S2[Supabase<br/>org: acme]
  G -->|work token| M1[Gmail<br/>work]
  G -->|personal token| M2[Gmail<br/>personal]
```

- Upstream tools appear as `<tool>__<name>` (for example `supabase__list_projects`), each with an optional `account` argument.
- Three meta tools: `accounts_list`, `accounts_current`, `accounts_switch`. Each chat has its own active accounts.
- Tools that send, delete or change data refuse to run unless the call names the account ([write guard](docs/GUIDE.md#write-guard)).
- For Claude Duet and claude.ai, the gateway is its own OAuth server, so you add it as a custom connector and sign in with your own password.

## Quick start

You need Docker.

1. **Install**
   ```bash
   git clone https://github.com/shaharishay14/mcp-account-switcher && cd mcp-account-switcher
   ./scripts/install.sh
   ```
   Press Enter at the address question to run it on this computer. It prints your accounts page and a setup code.
2. **Add accounts.** Open the page, enter the setup code, pick a password, add a tool (Supabase, Notion, Gmail...) and log in each account.
3. **Connect.** Copy the connector address from the page into your client, for example:
   ```bash
   claude mcp add --transport http account-switcher <address>
   ```

That's it. Ask "list my Supabase projects", or "switch Supabase to acme".

More ways to run it, all in the [Guide](docs/GUIDE.md):

- [Without Docker](docs/GUIDE.md#quickstart-on-your-own-computer-no-docker), with Node and the OS keychain.
- [Online for free](docs/GUIDE.md#put-your-gateway-online-free) behind a Cloudflare Tunnel, for Claude Duet and claude.ai.

## Sharing one gateway

A few people can share one server, one tunnel and one connector address. Each person signs in with their own name and password and sees only their own tools, accounts and logins.

```bash
# .env
GATEWAY_MULTI_USER=1
```

Restart, sign in to `/accounts` as `owner` with your owner password, and use **People** to add someone. They get a one-time invite code (24 hours), open `/accounts`, choose **I have an invite** and pick a password. Steps and details: [Guide](docs/GUIDE.md#sharing-one-gateway).

Whoever runs the server and holds `GATEWAY_SECRET` can technically read everyone's saved logins, so only share a gateway with people who trust you. See [SECURITY.md](SECURITY.md).

## Your tokens stay yours

- **Self-hosted.** There is no shared service. You run the gateway, so nobody else holds your logins.
- **On your computer**, tokens live in the OS keychain (macOS Keychain, Windows Credential Manager, libsecret), never in a plain file or in git.
- **On a server**, everything is in files encrypted with AES-256-GCM: logins per user, your tools, your own OAuth client secrets, and the owner password (as a salted scrypt hash). On a shared gateway every person's files have their own key.
- **Locked down pages.** Sign-in is rate limited, every button carries a CSRF value, posts from other sites are refused, and the page's Content Security Policy allows no outside scripts.
- Secrets are scrubbed from logs and error messages.

Details and how to report a problem: [SECURITY.md](SECURITY.md).

## Speed

About **0.7 ms** added per call (median), measured with `npm run bench`: a fake MCP server and the gateway on one machine, 300 calls each.

| | Median | p95 |
| --- | --- | --- |
| Straight to the server | 1.63 ms | 2.22 ms |
| Through the gateway | 2.35 ms | 4.17 ms |

## Built with

TypeScript (strict), the official MCP SDK, Express, zod and Vitest (184 tests), with ESLint and GitHub Actions running lint, types, tests, a Docker build and a Docker smoke test on every PR. It runs 24/7 on AWS Lightsail behind a Cloudflare Tunnel.

## Limits

- People on a shared gateway have to trust whoever runs it (see above). Otherwise each person runs their own.
- Servers that don't let apps register themselves (Gmail, Drive, Calendar, GitHub) need your own OAuth client; the page shows the steps.
- Servers that only speak the older SSE transport aren't supported.
- Some vendors only allow approved clients (Vercel, for example), so they can't be added.

## More

- [Guide](docs/GUIDE.md): every option, remote mode, HTTP mode, config files, secrets, the write guard, development.
- [Contributing](CONTRIBUTING.md)
- [Security](SECURITY.md)
- [License: MIT](LICENSE)
