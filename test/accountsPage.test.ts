import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseConfig, type GatewayConfig } from "../src/config.js";
import { OWNER } from "../src/authServer.js";
import { serveRemote } from "../src/remote.js";
import { RemoteState } from "../src/remoteState.js";
import { MemoryTokenStore } from "../src/tokenStore.js";
import { startOAuthServer } from "./fixtures/oauthServer.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Connector } from "../src/upstreams.js";

const PASSWORD = "correct horse battery staple";
const SECRET = "a-test-secret-that-is-long-enough-1234";

let oauth: Awaited<ReturnType<typeof startOAuthServer>>;
let config: GatewayConfig;
let remote: Awaited<ReturnType<typeof serveRemote>>;
let tokens: MemoryTokenStore;

beforeAll(async () => {
  oauth = await startOAuthServer();
  config = parseConfig(`
upstreams:
  supabase:
    url: ${oauth.url}
    auth: oauth
    accounts: [personal, acme]
  local:
    url: https://example.com/mcp
    auth: header
    accounts:
      - name: me
        headers: { Authorization: "Bearer x" }
`);
});

afterAll(async () => {
  await oauth.close();
});

afterEach(async () => {
  await remote?.close();
});

async function start(extra: Partial<Parameters<typeof serveRemote>[0]> = {}) {
  tokens = new MemoryTokenStore();
  remote = await serveRemote({ config, ownerPassword: PASSWORD, port: 0, tokens, ...extra });
  return remote;
}

const page = () => `${remote.publicUrl}/accounts`;

/** A tiny browser: keeps the page's cookie and posts forms. */
function browser() {
  let cookie = "";
  const remember = (res: Response) => {
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0] as string;
    return res;
  };
  return {
    get cookie() {
      return cookie;
    },
    get: (url: string) => fetch(url, { headers: cookie ? { cookie } : {}, redirect: "manual" }).then(remember),
    post: (url: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
      fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", ...(cookie ? { cookie } : {}), ...headers },
        body: new URLSearchParams(fields).toString(),
        redirect: "manual",
      }).then(remember),
  };
}

async function signedIn() {
  const b = browser();
  const res = await b.post(`${page()}/signin`, { password: PASSWORD });
  expect(res.status).toBe(303);
  const html = await (await b.get(page())).text();
  const csrf = /name="csrf" value="([^"]+)"/.exec(html)?.[1];
  expect(csrf).toBeTruthy();
  return { b, csrf: csrf!, html };
}

/** Click "Log in", let the upstream's login page send us back, and follow the callback. */
async function addAccount(b: ReturnType<typeof browser>, csrf: string, account: string, user: string, tool = "supabase") {
  oauth.state.nextUser = user;
  const start = await b.post(`${page()}/login`, { csrf, tool, account });
  expect(start.status).toBe(303);
  const loginUrl = start.headers.get("location")!;
  expect(loginUrl.startsWith(oauth.url.replace(/\/mcp$/, ""))).toBe(true);
  const upstream = await fetch(loginUrl, { redirect: "manual" });
  expect(upstream.status).toBe(302);
  const callback = upstream.headers.get("location")!;
  expect(callback.startsWith(`${page()}/callback?`)).toBe(true);
  return b.get(callback);
}

describe("first run", () => {
  it("asks for the setup code and a new password, signs in, and shows how to get started", async () => {
    const home = mkdtempSync(join(tmpdir(), "gw-setup-"));
    const state = new RemoteState(SECRET, join(home, "remote"));
    const only = parseConfig(`upstreams:\n  supabase:\n    url: ${oauth.url}\n    auth: oauth\n    accounts: [personal]\n`);
    await start({ config: only, ownerPassword: undefined, state });
    const code = remote.setupCode!;
    expect(code).toBeTruthy();

    const first = await (await fetch(page())).text();
    expect(first).toContain('name="code"');
    expect(first).not.toContain(code);
    const b = browser();
    // Signing in before a password exists just shows the setup form again.
    expect((await b.post(`${page()}/signin`, { password: PASSWORD })).status).toBe(409);
    const bad = await b.post(`${page()}/setup`, { code: "nope", password: PASSWORD, repeat: PASSWORD });
    expect(bad.status).toBe(400);
    expect(await bad.text()).toContain("setup code");
    expect((await b.post(`${page()}/setup`, { code, password: PASSWORD, repeat: PASSWORD }, { origin: "https://evil.example" })).status).toBe(403);

    const ok = await b.post(`${page()}/setup`, { code, password: PASSWORD, repeat: PASSWORD });
    expect(ok.status).toBe(303);
    const html = await (await b.get(page())).text();
    expect(html).toContain("Getting started");
    expect(html).toContain("Connect your apps");
    expect(html).toContain(`claude mcp add --transport http account-switcher ${remote.url}`);

    // The code works once; the password is saved for the next start.
    expect((await browser().post(`${page()}/setup`, { code, password: PASSWORD, repeat: PASSWORD })).status).toBe(409);
    await remote.close();
    await start({ ownerPassword: undefined, state: new RemoteState(SECRET, join(home, "remote")) });
    expect(remote.setupCode).toBeUndefined();
    expect((await browser().post(`${page()}/signin`, { password: PASSWORD })).status).toBe(303);
  });

  it("hides the checklist once an account is logged in", async () => {
    await start();
    const { b, csrf } = await signedIn();
    await addAccount(b, csrf, "personal", "me@org1");
    const html = await (await b.get(page())).text();
    expect(html).not.toContain("Getting started");
    expect(html).toContain("Connect your apps");
  });
});

describe("styled page and account checks", () => {
  it("allows only its own nonce'd script, for the copy button", async () => {
    await start();
    const { b } = await signedIn();
    const res = await b.get(page());
    const csp = res.headers.get("content-security-policy")!;
    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
    expect(nonce).toBeTruthy();
    const html = await res.text();
    expect(html).toContain(`<script nonce="${nonce}">`);
    expect(html).toContain('data-copy="mcp-url"');
    expect(csp).toContain("default-src 'none'");
  });

  it("tests an account: tool count and time when it works, a clear note when the login is refused", async () => {
    const connector: Connector = async (_tool, account) => {
      if (account === "acme") throw new Error("Unauthorized (401)");
      const server = new McpServer({ name: "fake", version: "0" });
      server.registerTool("list_projects", { description: "x" }, async () => ({ content: [] }));
      server.registerTool("execute_sql", { description: "y" }, async () => ({ content: [] }));
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      await server.connect(serverSide);
      return clientSide;
    };
    await start({ connector });
    const { b, csrf } = await signedIn();
    await addAccount(b, csrf, "personal", "me@org1");
    await addAccount(b, csrf, "acme", "me@org2");
    expect(await (await b.get(page())).text()).toContain(">Test<");

    expect((await b.post(`${page()}/test`, { csrf, tool: "supabase", account: "personal" })).status).toBe(303);
    let html = await (await b.get(page())).text();
    expect(html).toMatch(/Working: 2 tools, \d+ ms/);

    await b.post(`${page()}/test`, { csrf, tool: "supabase", account: "acme" });
    html = await (await b.get(page())).text();
    expect(html).toContain("Login expired or refused. Log in again.");
    expect(html).toMatch(/>2 tools, \d+ ms</); // the first account's result stays, as a note under its chip

    expect((await b.post(`${page()}/test`, { csrf: "wrong", tool: "supabase", account: "personal" })).status).toBe(403);
  });
});

describe("accounts page", () => {
  it("asks for the owner password first", async () => {
    await start();
    const res = await fetch(page());
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('name="password"');
    expect(html).not.toContain("supabase");
    expect(res.headers.get("x-frame-options")).toBe("DENY");

    const wrong = await browser().post(`${page()}/signin`, { password: "nope" });
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get("set-cookie")).toBeNull();
  });

  it("lists configured accounts after sign-in, with an http-only cookie", async () => {
    await start();
    const { b, html } = await signedIn();
    expect(b.cookie).toMatch(/^gw_accounts=/);
    expect(html).toContain("supabase");
    expect(html).toContain("personal");
    expect(html).toContain("Not logged in");
    expect(html).toContain("Set in the config (header)");
    const res = await fetch(`${page()}/signin`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `password=${encodeURIComponent(PASSWORD)}`,
      redirect: "manual",
    });
    const set = res.headers.get("set-cookie")!;
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/SameSite=Lax/i);
    expect(set).toMatch(/Path=\/accounts/i);
  });

  it("adds two accounts with the upstream's OAuth (PKCE) and saves them in the store", async () => {
    await start();
    const { b, csrf } = await signedIn();
    const res = await addAccount(b, csrf, "personal", "me@org1");
    expect(res.status).toBe(303);
    await addAccount(b, csrf, "acme", "me@org2");

    expect(tokens.get("supabase", "personal")?.tokens?.access_token).toMatch(/^at-/);
    expect(tokens.get("supabase", "acme")?.tokens?.access_token).toMatch(/^at-/);
    expect(tokens.get("supabase", "personal")?.codeVerifier).toBeUndefined();
    expect(oauth.state.pkceMethods.slice(-2)).toEqual(["S256", "S256"]);

    const html = await (await b.get(page())).text();
    expect(html).toContain("Logged in supabase/acme.");
    expect(html.match(/>Connected</g)?.length).toBe(2);
    expect(html).toContain("2 connected");
  });

  it("removes an account", async () => {
    await start();
    const { b, csrf } = await signedIn();
    await addAccount(b, csrf, "personal", "me@org1");
    const res = await b.post(`${page()}/remove`, { csrf, tool: "supabase", account: "personal" });
    expect(res.status).toBe(303);
    expect(tokens.get("supabase", "personal")).toBeUndefined();
    expect(await (await b.get(page())).text()).toContain("Logged out supabase/personal.");
  });

  it("signs in from a real browser, which sends Origin as the page's Referrer-Policy allows", async () => {
    await start();
    const b = browser();
    const signInPage = await b.get(page());
    // Browsers send "Origin: null" on a form post from a page served with Referrer-Policy: no-referrer
    // (Fetch spec, "serializing a request origin"). That made every sign-in fail with a 403.
    const policy = signInPage.headers.get("referrer-policy");
    const origin = policy === "no-referrer" ? "null" : new URL(page()).origin;
    const res = await b.post(`${page()}/signin`, { password: PASSWORD }, { Origin: origin });
    expect(res.status).toBe(303);
    expect(await (await b.get(page())).text()).toContain("Log in");
    // Forms posted from the signed-in page carry the real origin too.
    const listPage = await b.get(page());
    expect(listPage.headers.get("referrer-policy")).not.toBe("no-referrer");
  });

  it("refuses a sign-in posted with Origin: null (sandboxed or opaque pages)", async () => {
    await start();
    expect((await browser().post(`${page()}/signin`, { password: PASSWORD }, { Origin: "null" })).status).toBe(403);
  });

  it("refuses posts without the CSRF value or from another site", async () => {
    await start();
    const { b, csrf } = await signedIn();
    expect((await b.post(`${page()}/login`, { tool: "supabase", account: "personal" })).status).toBe(403);
    expect((await b.post(`${page()}/remove`, { csrf: "wrong", tool: "supabase", account: "personal" })).status).toBe(403);
    const cross = await b.post(`${page()}/login`, { csrf, tool: "supabase", account: "personal" }, { Origin: "https://evil.example" });
    expect(cross.status).toBe(403);
    const signin = await browser().post(`${page()}/signin`, { password: PASSWORD }, { Origin: "https://evil.example" });
    expect(signin.status).toBe(403);
    // Not signed in at all: back to the sign-in page, nothing changes.
    const anon = await browser().post(`${page()}/login`, { csrf, tool: "supabase", account: "personal" });
    expect(anon.status).toBe(303);
    expect(anon.headers.get("location")).toBe("/accounts");
  });

  it("only finishes a login in the browser sign-in that started it", async () => {
    await start();
    const { b, csrf } = await signedIn();
    const start1 = await b.post(`${page()}/login`, { csrf, tool: "supabase", account: "personal" });
    const upstream = await fetch(start1.headers.get("location")!, { redirect: "manual" });
    const callback = upstream.headers.get("location")!;

    expect((await fetch(callback, { redirect: "manual" })).status).toBe(401); // no cookie
    const other = (await signedIn()).b;
    expect((await other.get(callback)).status).toBe(303);
    expect(tokens.get("supabase", "personal")?.tokens).toBeUndefined();
    // The other browser didn't use it up: it still works for the one that started it.
    expect((await b.get(callback)).status).toBe(303);
    expect(tokens.get("supabase", "personal")?.tokens?.access_token).toMatch(/^at-/);
  });

  it("refuses accounts that aren't OAuth accounts in the config", async () => {
    await start();
    const { b, csrf } = await signedIn();
    await b.post(`${page()}/login`, { csrf, tool: "supabase", account: "stranger" });
    expect(await (await b.get(page())).text()).toContain("isn&#39;t an OAuth account in the config");
    await b.post(`${page()}/login`, { csrf, tool: "local", account: "me" });
    expect(tokens.list()).toEqual([]);
  });

  it("signs out", async () => {
    await start();
    const { b, csrf } = await signedIn();
    expect((await b.post(`${page()}/signout`, { csrf })).status).toBe(303);
    expect(await (await b.get(page())).text()).toContain('name="password"');
  });

  it("saves logins in the owner's encrypted file in remote mode", async () => {
    const state = new RemoteState(SECRET, mkdtempSync(join(tmpdir(), "gw-page-")));
    await start({ state, tokens: undefined });
    const { b, csrf } = await signedIn();
    await addAccount(b, csrf, "personal", "me@org1");
    expect(state.tokensFor(OWNER).get("supabase", "personal")?.tokens?.access_token).toMatch(/^at-/);
  });

  describe("editing tools and accounts (no config file, no restart)", () => {
    const flash = async (b: ReturnType<typeof browser>) => (await (await b.get(page())).text());

    it("adds a tool from the page and logs its account in", async () => {
      await start();
      const { b, csrf, html } = await signedIn();
      expect(html).toContain("Add a tool");
      const res = await b.post(`${page()}/tools/add`, { csrf, tool: "supa2", url: oauth.url, auth: "oauth", account: "work" });
      expect(res.status).toBe(303);
      expect(await flash(b)).toContain("Added supa2. Press Log in next to its account.");
      expect(remote.live.config.upstreams.supa2?.url).toBe(oauth.url);

      await addAccount(b, csrf, "work", "me@supa2", "supa2");
      expect(tokens.get("supa2", "work")?.tokens?.access_token).toMatch(/^at-/);
    });

    it("adds an account to an existing tool, makes it the default and deletes it with its login", async () => {
      await start();
      const { b, csrf } = await signedIn();
      await b.post(`${page()}/accounts/add`, { csrf, tool: "supabase", account: "client" });
      expect(await flash(b)).toContain("Added supabase/client. Press Log in next to it.");
      await addAccount(b, csrf, "client", "me@org3");
      expect(tokens.get("supabase", "client")?.tokens).toBeTruthy();

      await b.post(`${page()}/accounts/default`, { csrf, tool: "supabase", account: "client" });
      const html = await flash(b);
      expect(html).toContain("supabase now starts with client.");
      expect(html).toContain("client <span class=\"chip tag\">default</span>");

      await b.post(`${page()}/accounts/remove`, { csrf, tool: "supabase", account: "client" });
      expect(await flash(b)).toContain("Deleted supabase/client.");
      expect(tokens.get("supabase", "client")).toBeUndefined();
      expect(remote.live.config.upstreams.supabase?.accounts).toEqual(["personal", "acme"]);
    });

    it("renames an account and moves its saved login and default with it", async () => {
      await start();
      const { b, csrf, html } = await signedIn();
      expect(html).toContain(`action="/accounts/accounts/rename"`);
      expect(html).toContain(`name="name" required maxlength="40" value="acme"`);
      await addAccount(b, csrf, "acme", "me@org2");
      await b.post(`${page()}/accounts/default`, { csrf, tool: "supabase", account: "acme" });

      const res = await b.post(`${page()}/accounts/rename`, { csrf, tool: "supabase", account: "acme", name: "work" });
      expect(res.status).toBe(303);
      const after = await flash(b);
      expect(after).toContain("Renamed supabase/acme to work.");
      expect(after).toContain("work <span class=\"chip tag\">default</span>");
      expect(remote.live.config.upstreams.supabase).toMatchObject({ accounts: ["personal", "work"], default: "work" });
      expect(tokens.get("supabase", "work")?.tokens?.access_token).toMatch(/^at-/);
      expect(tokens.get("supabase", "acme")).toBeUndefined();

      await b.post(`${page()}/accounts/rename`, { csrf, tool: "supabase", account: "work", name: "personal" });
      expect(await flash(b)).toContain("already has an account called &quot;personal&quot;.");
      await b.post(`${page()}/accounts/rename`, { csrf, tool: "supabase", account: "work", name: "bad name" });
      expect(await flash(b)).toContain("isn&#39;t allowed");
      expect((await b.post(`${page()}/accounts/rename`, { csrf: "wrong", tool: "supabase", account: "work", name: "x" })).status).toBe(403);
    });

    it("removes a tool and forgets its logins", async () => {
      await start();
      const { b, csrf } = await signedIn();
      await addAccount(b, csrf, "personal", "me@org1");
      await b.post(`${page()}/tools/remove`, { csrf, tool: "supabase" });
      const html = await flash(b);
      expect(html).toContain("Removed supabase and its saved logins.");
      expect(html).not.toContain(">Remove supabase<");
      expect(remote.live.config.upstreams.supabase).toBeUndefined();
      expect(tokens.get("supabase", "personal")).toBeUndefined();
    });

    it("adds a known tool from the list in one step", async () => {
      await start();
      const { b, csrf, html } = await signedIn();
      expect(html).toContain('name="preset" value="notion"');
      expect(html).toMatch(/value="gmail" data-own>.*Gmail<em>your own OAuth client<\/em>/);
      expect(html).toContain("/accounts/callback</li>"); // the redirect URI to register
      await b.post(`${page()}/tools/preset`, { csrf, preset: "notion", account: "work", tool: "" });
      expect(await flash(b)).toContain("Added Notion as notion. Press Log in next to its account.");
      expect(remote.live.config.upstreams.notion).toMatchObject({ url: "https://mcp.notion.com/mcp", auth: "oauth" });

      await b.post(`${page()}/tools/preset`, { csrf, preset: "supabase", account: "org2", tool: "supa_two" });
      expect(remote.live.config.upstreams.supa_two?.write_tools).toContain("apply_migration");

      await b.post(`${page()}/tools/preset`, { csrf, preset: "gmail", account: "me", tool: "" });
      expect(await flash(b)).toContain("fill in its client ID and secret");
      expect(remote.live.config.upstreams.gmail).toBeUndefined();

      await b.post(`${page()}/tools/preset`, { csrf, preset: "gmail", account: "me", tool: "", client_id: "abc.apps", client_secret: "s3cret" });
      const added = await flash(b);
      expect(added).toContain("Added Gmail as gmail with your OAuth client.");
      expect(added).not.toContain("s3cret");
      expect(remote.live.config.upstreams.gmail?.oauth).toMatchObject({ client_id: "abc.apps", params: { access_type: "offline" } });
      expect(JSON.stringify(remote.live.config)).not.toContain("s3cret"); // the secret is kept apart
      expect(remote.clientSecrets.get("gmail")).toBe("s3cret");
      await b.post(`${page()}/tools/remove`, { csrf, tool: "gmail" });
      expect(remote.clientSecrets.get("gmail")).toBeUndefined();
    });

    it("adds Shopify stores with their own keys, kept out of the page, and passes them to the server it runs", async () => {
      const seen: { tool: string; account: string; command?: string; args: string[]; env: Record<string, string> }[] = [];
      const connector: Connector = async (tool, account, upstream, credentials) => {
        seen.push({ tool, account, command: upstream.command, args: upstream.args, env: credentials.type === "env" ? credentials.env : {} });
        const server = new McpServer({ name: "fake-shopify", version: "0" });
        server.registerTool("get-products", { description: "x" }, async () => ({ content: [] }));
        const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
        await server.connect(serverSide);
        return clientSide;
      };
      await start({ connector });
      const { b, csrf, html } = await signedIn();
      expect(html).toContain("data-store");
      expect(html).toContain("How to make a Shopify app and find its keys");

      await b.post(`${page()}/tools/preset`, { csrf, preset: "shopify", account: "acme-main", tool: "" });
      expect(await flash(b)).toContain("Give the store&#39;s .myshopify.com address");
      expect(remote.live.config.upstreams.shopify).toBeUndefined();

      const keys = { store_client_id: "client-id-123", store_client_secret: "shpss_secret_123", store_token: "" };
      await b.post(`${page()}/tools/preset`, { csrf, preset: "shopify", account: "acme-main", tool: "", store: "acme-main", ...keys });
      let page1 = await flash(b);
      expect(page1).toContain("Added Shopify as shopify.");
      expect(page1).toContain("Keys saved");
      expect(page1).not.toContain("shpss_secret_123");
      expect(remote.live.config.upstreams.shopify).toMatchObject({ command: "npx", auth: "env" });

      // A second store of the same app: its address and client ID, the secret is reused.
      await b.post(`${page()}/accounts/add-store`, { csrf, tool: "shopify", account: "client-shop", store: "client-shop.myshopify.com", store_client_id: "client-id-123", store_client_secret: "", store_token: "" });
      page1 = await flash(b);
      expect(page1).toContain("Added shopify/client-shop.");
      expect(page1).not.toContain("shpss_secret_123");

      await b.post(`${page()}/test`, { csrf, tool: "shopify", account: "client-shop" });
      expect(await flash(b)).toMatch(/Working: 1 tool, \d+ ms/);
      expect(seen.at(-1)).toMatchObject({
        tool: "shopify",
        account: "client-shop",
        command: "npx",
        env: { MYSHOPIFY_DOMAIN: "client-shop.myshopify.com", SHOPIFY_CLIENT_ID: "client-id-123", SHOPIFY_CLIENT_SECRET: "shpss_secret_123" },
      });

      // Bad input is refused with a reason, and only store tools take store accounts.
      await b.post(`${page()}/accounts/add-store`, { csrf, tool: "shopify", account: "third", store: "shop.example.com", ...keys });
      expect(await flash(b)).toContain("myshopify.com");
      await b.post(`${page()}/accounts/add-store`, { csrf, tool: "supabase", account: "x", store: "acme-main", ...keys });
      expect(await flash(b)).toContain("isn&#39;t a store tool");
      expect(remote.live.config.upstreams.shopify?.accounts).toHaveLength(2);
    });

    it("shows what's wrong instead of saving bad input, and needs the CSRF value", async () => {
      await start();
      const { b, csrf } = await signedIn();
      await b.post(`${page()}/tools/add`, { csrf, tool: "x", url: "http://evil.example/mcp", auth: "oauth", account: "a" });
      expect(await flash(b)).toContain("must start with https://");
      await b.post(`${page()}/accounts/add`, { csrf, tool: "local", account: "two" });
      expect(await flash(b)).toContain("add them in the config file");
      const noCsrf = await b.post(`${page()}/tools/add`, { tool: "x", url: "https://x.example/mcp", auth: "none", account: "a" });
      expect(noCsrf.status).toBe(403);
      expect(remote.live.config.upstreams.x).toBeUndefined();
    });

    it("keeps page changes across a restart in remote mode", async () => {
      const dir = mkdtempSync(join(tmpdir(), "gw-page-"));
      await start({ state: new RemoteState(SECRET, dir), tokens: undefined });
      const { b, csrf } = await signedIn();
      await b.post(`${page()}/accounts/add`, { csrf, tool: "supabase", account: "client" });
      await remote.close();
      await start({ state: new RemoteState(SECRET, dir), tokens: undefined });
      expect(remote.live.config.upstreams.supabase?.accounts).toEqual(["personal", "acme", "client"]);
    });
  });
});

describe("accounts page: multi-user sign-in (M9b)", () => {
  const ALEX_PASSWORD = "alex picks a long password";

  it("asks for a name, signs each person in as themselves, and keeps their logins apart", async () => {
    const state = new RemoteState(SECRET, mkdtempSync(join(tmpdir(), "gw-page-")));
    await start({ multiUser: true, state });
    const { user, code } = remote.users!.add("alex");
    remote.users!.acceptInvite("alex", code, ALEX_PASSWORD, ALEX_PASSWORD);

    const first = await (await browser().get(page())).text();
    expect(first).toContain('name="name"');

    const b = browser();
    expect((await b.post(`${page()}/signin`, { name: "alex", password: ALEX_PASSWORD })).status).toBe(303);
    const csrf = /name="csrf" value="([^"]+)"/.exec(await (await b.get(page())).text())?.[1] ?? "";
    // M9c: a new person starts with no tools of their own, so Alex adds Supabase first.
    await b.post(`${page()}/tools/add`, { csrf, tool: "supabase", url: oauth.url, auth: "oauth", account: "personal" });
    await addAccount(b, csrf, "personal", "alex@example.com");
    expect(state.tokensFor(user.id).get("supabase", "personal")?.tokens?.access_token).toMatch(/^at-/);
    expect(state.tokensFor(OWNER).get("supabase", "personal")).toBeUndefined();
    expect(await (await b.get(page())).text()).toContain("1 connected");

    // The owner signs in by name too, and doesn't see Alex's login as their own.
    const owner = browser();
    expect((await owner.post(`${page()}/signin`, { name: "owner", password: PASSWORD })).status).toBe(303);
    expect(await (await owner.get(page())).text()).not.toContain("1 connected");
  });

  it("says the same thing for a wrong name and a wrong password", async () => {
    await start({ multiUser: true });
    const { code } = remote.users!.add("alex");
    remote.users!.acceptInvite("alex", code, ALEX_PASSWORD, ALEX_PASSWORD);
    for (const fields of [{ name: "nobody", password: ALEX_PASSWORD }, { name: "alex", password: "the wrong password here" }]) {
      const res = await browser().post(`${page()}/signin`, fields);
      expect(res.status).toBe(401);
      expect(await res.text()).toContain("Wrong name or password.");
    }
  });

  it("keeps the password-only form when multi-user mode is off", async () => {
    await start();
    const html = await (await browser().get(page())).text();
    expect(html).not.toContain('name="name"');
    expect(html).toContain("Owner password");
  });
});

describe("accounts page: People (M9d)", () => {
  const ALEX_PASSWORD = "alex picks a long password";
  const csrfOf = async (b: ReturnType<typeof browser>) => /name="csrf" value="([^"]+)"/.exec(await (await b.get(page())).text())?.[1] ?? "";

  async function ownerBrowser() {
    const b = browser();
    expect((await b.post(`${page()}/signin`, { name: "owner", password: PASSWORD })).status).toBe(303);
    return { b, csrf: await csrfOf(b) };
  }

  /** The owner adds a person from the page; the invite code shows once. */
  async function invite(b: ReturnType<typeof browser>, csrf: string, name: string) {
    expect((await b.post(`${page()}/people/add`, { csrf, name })).status).toBe(303);
    const html = await (await b.get(page())).text();
    const code = /id="invite-code" readonly aria-label="Invite code" value="([^"]+)"/.exec(html)?.[1] ?? "";
    expect(code).toBeTruthy();
    expect(await (await b.get(page())).text()).not.toContain(code); // shown only once
    return code;
  }

  it("lets the owner add a person, who picks a password with the invite and signs in to their own page", async () => {
    await start({ multiUser: true, loginAttempts: 100 });
    const { b, csrf } = await ownerBrowser();
    const ownerPage = await (await b.get(page())).text();
    expect(ownerPage).toContain("<h2>People</h2>");
    const code = await invite(b, csrf, "alex");
    expect(await (await b.get(page())).text()).toContain("Invite sent");

    // The sign-in page offers "I have an invite".
    const signInPage = await (await browser().get(page())).text();
    expect(signInPage).toContain("I have an invite");

    const alex = browser();
    const wrong = await alex.post(`${page()}/invite`, { name: "alex", code: "not-the-code", password: ALEX_PASSWORD, repeat: ALEX_PASSWORD });
    expect(wrong.status).toBe(400);
    expect(await wrong.text()).toMatch(/That invite isn(&#39;|&#x27;|.)t valid/);
    const ok = await alex.post(`${page()}/invite`, { name: "alex", code, password: ALEX_PASSWORD, repeat: ALEX_PASSWORD });
    expect(ok.status).toBe(303);
    const alexPage = await (await alex.get(page())).text();
    expect(alexPage).toContain("Connections");
    expect(alexPage).not.toContain("<h2>People</h2>"); // only the owner sees People
    expect(alexPage).toContain("No tools yet"); // a new person starts with their own, empty list
    expect(await (await b.get(page())).text()).toContain("Active");

    // The code works once.
    const again = await browser().post(`${page()}/invite`, { name: "alex", code, password: ALEX_PASSWORD, repeat: ALEX_PASSWORD });
    expect(again.status).toBe(400);
  });

  it("refuses People actions from anyone but the owner (403)", async () => {
    await start({ multiUser: true, loginAttempts: 100 });
    const { user, code } = remote.users!.add("alex");
    remote.users!.acceptInvite("alex", code, ALEX_PASSWORD, ALEX_PASSWORD);
    const alex = browser();
    await alex.post(`${page()}/signin`, { name: "alex", password: ALEX_PASSWORD });
    const csrf = await csrfOf(alex);
    for (const [path, fields] of [
      ["people/add", { name: "sam" }],
      ["people/invite", { id: OWNER }],
      ["people/remove", { id: user.id }],
    ] as const) {
      const res = await alex.post(`${page()}/${path}`, { csrf, ...fields });
      expect(res.status).toBe(403);
    }
    expect(remote.users!.list().map((u) => u.name)).toEqual(["owner", "alex"]);
  });

  it("removes a person: tokens revoked, page sign-in ended, folder deleted", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gw-page-"));
    const state = new RemoteState(SECRET, dir);
    await start({ multiUser: true, loginAttempts: 100, state, tokens: undefined });
    const { b, csrf } = await ownerBrowser();
    const code = await invite(b, csrf, "alex");
    const alex = browser();
    await alex.post(`${page()}/invite`, { name: "alex", code, password: ALEX_PASSWORD, repeat: ALEX_PASSWORD });
    const id = remote.users!.list().find((u) => u.name === "alex")!.id;

    // Alex has a tool, a login and an app token.
    await remote.workspaceFor(id).live!.addTool("notes", "https://notes.example/mcp", "none", "personal");
    state.tokensFor(id).set("notes", "personal", { tokens: { access_token: "at-alex", token_type: "Bearer" } });
    const who = remote.provider.signIn("alex", ALEX_PASSWORD);
    expect(who).toEqual({ subject: id });
    // An issued token, as Claude would hold after the OAuth sign-in.
    const issued = (remote.provider as unknown as { issue: (c: string, s: string[], r: URL, sub: string) => { access_token: string } }).issue(
      "client",
      [],
      new URL(remote.url),
      id,
    );
    expect(remote.provider.tokenCount(id)).toBe(2);
    expect(existsSync(state.userFolder(id))).toBe(true);

    expect((await b.post(`${page()}/people/remove`, { csrf, id })).status).toBe(303);
    expect(await (await b.get(page())).text()).toContain("Removed alex");
    expect(remote.provider.tokenCount(id)).toBe(0);
    await expect(remote.provider.verifyAccessToken(issued.access_token)).rejects.toThrow();
    expect(existsSync(state.userFolder(id))).toBe(false);
    expect((await alex.get(page())).status).toBe(200);
    expect(await (await alex.get(page())).text()).not.toContain("Connections"); // signed out
    expect(remote.users!.list().map((u) => u.name)).toEqual(["owner"]);
  });

  it("gives a new invite that replaces the old password", async () => {
    await start({ multiUser: true, loginAttempts: 100 });
    const { b, csrf } = await ownerBrowser();
    const first = await invite(b, csrf, "alex");
    await browser().post(`${page()}/invite`, { name: "alex", code: first, password: ALEX_PASSWORD, repeat: ALEX_PASSWORD });
    const id = remote.users!.list().find((u) => u.name === "alex")!.id;
    expect((await b.post(`${page()}/people/invite`, { csrf, id })).status).toBe(303);
    const html = await (await b.get(page())).text();
    const second = /id="invite-code" readonly aria-label="Invite code" value="([^"]+)"/.exec(html)?.[1] ?? "";
    expect(second).toBeTruthy();
    expect((await browser().post(`${page()}/signin`, { name: "alex", password: ALEX_PASSWORD })).status).toBe(401);
    const NEW = "alex has a brand new password";
    expect((await browser().post(`${page()}/invite`, { name: "alex", code: second, password: NEW, repeat: NEW })).status).toBe(303);
  });

  it("checks CSRF and the origin on the new forms", async () => {
    await start({ multiUser: true, loginAttempts: 100 });
    const { b, csrf } = await ownerBrowser();
    expect((await b.post(`${page()}/people/add`, { csrf: "wrong", name: "sam" })).status).toBe(403);
    expect((await b.post(`${page()}/people/add`, { name: "sam" })).status).toBe(403);
    expect((await b.post(`${page()}/people/add`, { csrf, name: "sam" }, { Origin: "https://evil.example" })).status).toBe(403);
    const { code } = remote.users!.add("alex");
    const fromAway = await browser().post(
      `${page()}/invite`,
      { name: "alex", code, password: ALEX_PASSWORD, repeat: ALEX_PASSWORD },
      { Origin: "https://evil.example" },
    );
    expect(fromAway.status).toBe(403);
    expect(remote.users!.list().map((u) => u.name)).toEqual(["owner", "alex"]);
  });

  it("has no People section or invite form with multi-user mode off", async () => {
    await start();
    expect(await (await browser().get(page())).text()).not.toContain("I have an invite");
    const { b, csrf } = await signedIn();
    expect(await (await b.get(page())).text()).not.toContain("<h2>People</h2>");
    expect((await b.post(`${page()}/people/add`, { csrf, name: "sam" })).status).toBe(403);
    expect((await browser().post(`${page()}/invite`, { name: "a", code: "b", password: "c", repeat: "c" })).status).toBe(404);
  });
});
