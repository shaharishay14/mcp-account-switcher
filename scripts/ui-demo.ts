// Serves the accounts page with made-up tools and accounts, for screenshots and design work.
// No real logins: the accounts below are marked logged in with fake tokens. Run: npx tsx scripts/ui-demo.ts
import express from "express";
import { accountsPage } from "../src/accountsPage.js";
import { parseConfig } from "../src/config.js";
import { LiveConfig } from "../src/liveConfig.js";
import { MemoryTokenStore } from "../src/tokenStore.js";

const port = Number(process.env.PORT ?? 4545);
const live = new LiveConfig(
  parseConfig(`
upstreams:
  supabase:
    url: https://mcp.supabase.com/mcp
    auth: oauth
    accounts: [personal, acme, client]
  gmail:
    url: https://gmailmcp.googleapis.com/mcp/v1
    auth: oauth
    accounts: [work, personal]
  notion:
    url: https://mcp.notion.com/mcp
    auth: oauth
    accounts: [team]
  internal:
    url: https://tools.example.com/mcp
    auth: header
    accounts:
      - name: ops
        headers: { Authorization: "Bearer x" }
`),
);
const tokens = new MemoryTokenStore();
const fake = { tokens: { access_token: "demo", token_type: "bearer" } };
for (const [tool, account] of [["supabase", "personal"], ["supabase", "acme"], ["gmail", "work"], ["gmail", "personal"], ["notion", "team"]]) {
  tokens.set(tool, account, fake);
}

// Like remote mode: a renamed account keeps its login.
live.onChange((change) => {
  if (change.kind !== "account-renamed") return;
  const saved = tokens.get(change.tool, change.from);
  if (saved) {
    tokens.set(change.tool, change.to, saved);
    tokens.delete(change.tool, change.from);
  }
});

const app = express();
app.use(
  "/accounts",
  accountsPage({
    config: live.config,
    live,
    publicUrl: new URL(`http://localhost:${port}`),
    mcpUrl: `http://localhost:${port}/mcp`,
    checkPassword: (p) => p === "demo-password",
    user: "owner",
    tokensFor: () => tokens,
    testAccount: async (_user, tool, account) => {
      if (tool === "gmail" && account === "personal") throw new Error("401 Unauthorized");
      return { tools: tool === "supabase" ? 29 : 12, ms: 180 };
    },
  }),
);
app.listen(port, () => console.log(`http://localhost:${port}/accounts (password: demo-password)`));
