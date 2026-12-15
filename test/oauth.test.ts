import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { formatAccounts, parseArgs } from "../src/cli.js";
import { buildAccountStore, parseConfig, type GatewayConfig } from "../src/config.js";
import { login, logout } from "../src/login.js";
import { MemoryTokenStore } from "../src/tokenStore.js";
import { connectAgent } from "./fixtures/helpers.js";
import { startOAuthServer } from "./fixtures/oauthServer.js";

let oauth: Awaited<ReturnType<typeof startOAuthServer>>;
let config: GatewayConfig;
let tokens: MemoryTokenStore;

/** Stands in for the browser: follow the login URL and its redirect back to us. */
const browser = async (url: URL) => {
  await fetch(url, { redirect: "follow" });
};

/** Log one account in, choosing which "Google account" gets clicked. */
async function loginAs(account: string, user: string) {
  oauth.state.nextUser = user;
  await login(config, "gmail", account, { store: tokens, port: 0, openBrowser: browser });
}

beforeAll(async () => {
  oauth = await startOAuthServer();
  config = parseConfig(`
upstreams:
  gmail:
    url: ${oauth.url}
    auth: oauth
    accounts: [work, personal]
  local:
    url: https://example.com/mcp
    accounts: [me]
`);
});

afterAll(async () => {
  await oauth.close();
});

beforeEach(() => {
  tokens = new MemoryTokenStore();
});

describe("mcp-gateway login", () => {
  it("logs in two accounts for one upstream with PKCE and dynamic registration", async () => {
    await loginAs("work", "alice@work.com");
    await loginAs("personal", "alice@gmail.com");

    expect(tokens.get("gmail", "work")?.tokens?.access_token).toMatch(/^at-/);
    expect(tokens.get("gmail", "personal")?.tokens?.refresh_token).toMatch(/^rt-/);
    expect(tokens.get("gmail", "work")?.client?.client_id).toMatch(/^client-/);
    expect(tokens.get("gmail", "work")?.codeVerifier).toBeUndefined(); // cleaned up after login
    expect(oauth.state.pkceMethods.slice(-2)).toEqual(["S256", "S256"]);
  });

  it("routes each account to its own login through the gateway", async () => {
    await loginAs("work", "alice@work.com");
    await loginAs("personal", "alice@gmail.com");
    const agent = await connectAgent({ config, store: buildAccountStore(config), tokens });

    expect((await agent.call("gmail__whoami")).texts).toEqual(["alice@work.com", "(gmail account: work)"]);
    expect((await agent.call("gmail__whoami", { account: "personal" })).texts[0]).toBe("alice@gmail.com");
    await agent.close();
  });

  it("refreshes an expired token silently and saves the new one", async () => {
    await loginAs("work", "alice@work.com");
    const before = tokens.get("gmail", "work")?.tokens?.access_token;
    const refreshes = oauth.state.refreshes;
    oauth.expireAccessTokens();

    const agent = await connectAgent({ config, store: buildAccountStore(config), tokens });
    expect((await agent.call("gmail__whoami")).texts[0]).toBe("alice@work.com");
    expect(oauth.state.refreshes).toBe(refreshes + 1);
    expect(tokens.get("gmail", "work")?.tokens?.access_token).not.toBe(before);
    await agent.close();
  });

  it("refreshes mid-session too, on an already open connection", async () => {
    await loginAs("work", "alice@work.com");
    const agent = await connectAgent({ config, store: buildAccountStore(config), tokens });
    expect((await agent.call("gmail__whoami")).texts[0]).toBe("alice@work.com");

    oauth.expireAccessTokens();
    expect((await agent.call("gmail__echo", { text: "still here" })).texts[0]).toBe(
      "alice@work.com: still here",
    );
    await agent.close();
  });

  it("says to log in again when the refresh token is revoked too", async () => {
    await loginAs("work", "alice@work.com");
    oauth.revokeEverything();
    const agent = await connectAgent({ config, store: buildAccountStore(config), tokens });
    const result = await agent.call("gmail__whoami");
    expect(result.isError).toBe(true);
    expect(result.texts.join(" ")).toContain("mcp-gateway login gmail work");
    await agent.close();
  });

  it("tells you to log in an account that never logged in", async () => {
    await loginAs("work", "alice@work.com");
    const agent = await connectAgent({ config, store: buildAccountStore(config), tokens });
    const result = await agent.call("gmail__whoami", { account: "personal" });
    expect(result.isError).toBe(true);
    expect(result.texts.join(" ")).toContain(
      'Account "personal" for "gmail" is not logged in yet. Run: mcp-gateway login gmail personal',
    );
    await agent.close();
  });

  it("rejects a callback whose state doesn't match", async () => {
    const forged = async (url: URL) => {
      const back = new URL(url.searchParams.get("redirect_uri") as string);
      back.searchParams.set("code", "stolen-code");
      back.searchParams.set("state", "wrong");
      await fetch(back);
    };
    await expect(
      login(config, "gmail", "work", { store: tokens, port: 0, openBrowser: forged }),
    ).rejects.toThrow("the state value didn't match");
    expect(tokens.get("gmail", "work")?.tokens).toBeUndefined();
  });

  it("only logs in OAuth upstreams and listed accounts", async () => {
    const opts = { store: tokens, port: 0, openBrowser: browser };
    await expect(login(config, "local", "me", opts)).rejects.toThrow(/isn't an OAuth HTTP upstream/);
    await expect(login(config, "gmail", "school", opts)).rejects.toThrow(/isn't listed/);
    await expect(login(config, "slack", "me", opts)).rejects.toThrow(/No upstream "slack"/);
  });
});

describe("logout and accounts", () => {
  it("logout forgets the tokens", async () => {
    await loginAs("work", "alice@work.com");
    expect(logout(tokens, "gmail", "work")).toBe(true);
    expect(tokens.get("gmail", "work")).toBeUndefined();
    expect(logout(tokens, "gmail", "work")).toBe(false);
  });

  it("accounts shows who is logged in", async () => {
    await loginAs("work", "alice@work.com");
    expect(formatAccounts(config, tokens)).toBe(
      ["gmail/work (active): logged in", "gmail/personal: not logged in", "local/me (active): none"].join("\n"),
    );
  });
});

describe("parseArgs", () => {
  it("defaults to serve and reads flags", () => {
    expect(parseArgs([])).toEqual({ command: "serve", positional: [], flags: {} });
    expect(parseArgs(["login", "gmail", "work", "--port", "9000"])).toEqual({
      command: "login",
      positional: ["gmail", "work"],
      flags: { port: "9000" },
    });
  });
});

describe("login with your own OAuth client (no dynamic registration, like Google)", () => {
  it("uses the client, asks for the scopes and offline access, and saves the client for later refreshes", async () => {
    const google = await startOAuthServer({ staticClient: { id: "my-client.apps", secret: "shh-secret" } });
    try {
      const own = parseConfig(`
upstreams:
  gmail:
    url: ${google.url}
    auth: oauth
    accounts: [work]
    oauth:
      client_id: my-client.apps
      client_secret: \${GMAIL_CLIENT_SECRET}
      scopes: [gmail.readonly, gmail.compose]
      params: { access_type: offline, prompt: consent }
`);
      process.env.GMAIL_CLIENT_SECRET = "shh-secret";
      google.state.nextUser = "dev@work.com";
      await login(own, "gmail", "work", { store: tokens, port: 0, openBrowser: browser });

      expect(google.state.registrations).toBe(0);
      expect(google.state.lastAuthorize).toMatchObject({
        client_id: "my-client.apps",
        scope: "gmail.readonly gmail.compose",
        access_type: "offline",
        prompt: "consent",
      });
      expect(google.state.tokenSecrets).toEqual(["shh-secret"]);
      expect(tokens.get("gmail", "work")?.client).toMatchObject({ client_id: "my-client.apps", client_secret: "shh-secret" });

      // A saved secret (the accounts page's encrypted file) wins over the config.
      await login(own, "gmail", "work", { store: tokens, port: 0, openBrowser: browser, clientSecret: "shh-secret" });
      expect(google.state.codeExchanges).toBe(2);
    } finally {
      delete process.env.GMAIL_CLIENT_SECRET;
      await google.close();
    }
  });
});
