# Security

## Report a problem

Please report security problems privately with GitHub's **Report a vulnerability** button (Security tab > Advisories), not in a public issue.

## What the gateway protects

The gateway holds logins (OAuth tokens) for your MCP servers, so it is built so those never leave your control:

- **No shared service.** Everyone runs their own gateway. This project never receives your tokens.
- **Local mode:** tokens are in the OS keychain. With no keychain, set `GATEWAY_PASSPHRASE` and they go in an AES-256-GCM encrypted file; with neither, the gateway refuses to save them rather than write plain text.
- **Remote mode** (a server for Claude Duet and claude.ai): everything saved is encrypted with AES-256-GCM using a key from `GATEWAY_SECRET`, or a key made on first start in `remote/secret.key` (mode 600). That covers upstream logins (one file per user), the tool list, your own OAuth client secrets, and connected apps (whose tokens are kept only as hashes). The owner password is kept as a salted scrypt hash.
- **First run:** the owner password can only be set with a one-time code printed in the server log, so whoever finds the page first can't claim it.
- **Pages:** sign-in is rate limited (10 tries per 15 minutes per address), the session cookie is http-only and SameSite=Lax, every button carries a CSRF value, posts from other origins are refused, and the Content Security Policy allows no outside scripts or framing.
- **OAuth:** the gateway is its own OAuth server with PKCE, short-lived access tokens, refresh and revoke. Upstream logins use PKCE too.
- **Write guard:** tools that change data run only when the call names the account, so a wrong active account can't send, delete or change data.
- **Logs:** token and secret values are scrubbed from log lines and error messages.

## Shared gateways (multi-user mode)

With `GATEWAY_MULTI_USER=1`, several people sign in to one gateway with their own name and password. What is kept apart, and what isn't:

- **Kept apart:** each person's tools, OAuth client secrets and upstream logins are in their own folder, encrypted with their own key (HKDF-SHA256 of `GATEWAY_SECRET` and their user id). A file copied into another person's folder fails to open. Every tool call uses only the tools and logins of the person the token belongs to; naming someone else's tool or account gets "unknown".
- **Sign-in:** names and passwords (salted scrypt), the same answer and the same work for a wrong name and a wrong password, rate limits per address and per name. Nobody can sign up: only the owner adds people, with a one-time invite code (stored as a hash, 24 hours, one use).
- **People section:** only the owner can add, re-invite or remove people (anyone else gets 403). Removing a person revokes their tokens at once, closes their sessions and deletes their folder.
- **What the server owner can read:** the keys come from `GATEWAY_SECRET`, not from anyone's password, so the gateway can use a person's logins after a restart without them signing in again. That means **whoever runs the server and holds `GATEWAY_SECRET` can decrypt every person's saved logins**, just as they can their own. The accounts page never shows them, but the server owner is trusted. Only use someone's shared gateway if you trust them with your logins; otherwise run your own.

## What you need to do

- Keep `GATEWAY_SECRET` or `remote/secret.key` safe and backed up. Anyone with it and your data volume can read the saved logins; without it you sign in again.
- Use a long owner password, and put the gateway behind https (a Cloudflare Tunnel does this for free).
- Keep the server and Docker images up to date.

## Limits

- With multi-user mode off: one owner per gateway, and anyone with the owner password can use every account on it.
- With it on: anyone with a person's name and password can use that person's accounts, and the server owner is trusted (see above).
- The gateway trusts the MCP servers you add. Only add servers you trust.
