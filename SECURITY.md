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

## What you need to do

- Keep `GATEWAY_SECRET` or `remote/secret.key` safe and backed up. Anyone with it and your data volume can read the saved logins; without it you sign in again.
- Use a long owner password, and put the gateway behind https (a Cloudflare Tunnel does this for free).
- Keep the server and Docker images up to date.

## Limits

- One owner per gateway. Anyone with the owner password can use every account on it.
- The gateway trusts the MCP servers you add. Only add servers you trust.
