# Contributing

Thanks for helping. Issues and pull requests are welcome.

## Run it

```bash
npm ci
npm run check      # lint, types and tests, the same as CI
npm run bench      # how much time the gateway adds to a call
```

Node 20 or newer. `npm run dev -- serve --remote` runs from source with `tsx`.

## Pull requests

- Keep each one small and about one thing. Say what changes for a user, then how.
- Add or update tests. CI runs lint, types, tests, a Docker build and a Docker smoke test.
- Never commit secrets, tokens, `.env` or your own `gateway.config.yaml` (all git-ignored).
- New presets need the vendor's official MCP URL and a link to their docs, and should mark the tools that change data.

## Good first issues

- A preset for an MCP server you use.
- Clearer messages when an upstream refuses a login.
- Screenshots of the accounts page for the docs.

Security problems: please don't open an issue; see [SECURITY.md](SECURITY.md).
