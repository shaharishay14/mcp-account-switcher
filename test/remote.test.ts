import { afterEach, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { parseArgs, readConfig } from "../src/cli.js";
import { parseConfig } from "../src/config.js";
import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listenSettings, remoteSettings, serveRemote } from "../src/remote.js";
import { RemoteState } from "../src/remoteState.js";
import type { Connector } from "../src/upstreams.js";

const PASSWORD = "correct horse battery staple";
const SECRET = "a-test-secret-that-is-long-enough-1234";
const tmp = () => mkdtempSync(join(tmpdir(), "gw-remote-"));
const CALLBACK = "https://claude.example/api/mcp/auth_callback";

const config = parseConfig(`
upstreams:
  supabase:
    url: https://supabase.example/mcp
    accounts: [personal, acme]
`);

const connector: Connector = async (_tool, account) => {
  const server = new McpServer({ name: "fake-supabase", version: "0.0.0" });
  server.registerTool("list_projects", { annotations: { readOnlyHint: true } }, async () => ({
    content: [{ type: "text", text: account }],
  }));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  return clientSide;
};

let remote: Awaited<ReturnType<typeof serveRemote>>;
let clock = Date.now();
const start = (extra: Partial<Parameters<typeof serveRemote>[0]> = {}) =>
  serveRemote({ config, ownerPassword: PASSWORD, port: 0, connector, now: () => clock, ...extra }).then((r) => {
    remote = r;
    return r;
  });

afterEach(async () => {
  clock = Date.now();
  await remote?.close();
});

const base = () => remote.publicUrl;
const form = (fields: Record<string, string>) => ({
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(fields).toString(),
  redirect: "manual" as const,
});

/** What the browser does on the sign-in page: read the hidden request id and post the password. */
async function signIn(authorizeUrl: string, password = PASSWORD) {
  const page = await fetch(authorizeUrl, { redirect: "manual" });
  expect(page.status).toBe(200);
  const html = await page.text();
  const id = /name="request" value="([^"]+)"/.exec(html)?.[1];
  expect(id).toBeTruthy();
  const res = await fetch(`${base()}/login`, form({ request: id!, password }));
  return { res, html, id: id! };
}

/** The parts of the dance a connector app does by hand: register, PKCE, sign in, trade the code. */
async function registerAndSignIn(state = "xyz") {
  const reg = await fetch(`${base()}/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "Claude", redirect_uris: [CALLBACK], token_endpoint_auth_method: "none" }),
  });
  expect(reg.status).toBe(201);
  const client = (await reg.json()) as { client_id: string };
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const authorize = new URL(`${base()}/authorize`);
  for (const [k, v] of Object.entries({
    client_id: client.client_id,
    redirect_uri: CALLBACK,
    response_type: "code",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
  })) authorize.searchParams.set(k, v);
  const { res, html } = await signIn(authorize.href);
  const location = new URL(res.headers.get("location") ?? "");
  return { client, verifier, location, html, status: res.status };
}

const token = (fields: Record<string, string>) =>
  fetch(`${base()}/token`, form(fields)).then(async (r) => ({ status: r.status, body: (await r.json()) as Record<string, string> }));

async function agentWith(accessToken: string) {
  const client = new Client({ name: "agent", version: "0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(remote.url), {
      requestInit: { headers: { Authorization: `Bearer ${accessToken}` } },
    }),
  );
  return client;
}

describe("remote mode settings", () => {
  it("refuses to start without a public https URL, and checks a password or secret when given", () => {
    expect(() => remoteSettings({})).toThrow(/GATEWAY_PUBLIC_URL/);
    expect(() => remoteSettings({ GATEWAY_PUBLIC_URL: "http://gw.example.com", GATEWAY_OWNER_PASSWORD: PASSWORD })).toThrow(/https/);
    expect(() => remoteSettings({ GATEWAY_PUBLIC_URL: "https://gw.example.com/mcp", GATEWAY_OWNER_PASSWORD: PASSWORD })).toThrow(/no path/);
    expect(() => remoteSettings({ GATEWAY_PUBLIC_URL: "https://gw.example.com", GATEWAY_OWNER_PASSWORD: "short" })).toThrow(/12 characters/);
    const ok = { GATEWAY_PUBLIC_URL: "https://gw.example.com/", GATEWAY_OWNER_PASSWORD: PASSWORD, GATEWAY_HOME: tmp() };
    expect(() => remoteSettings({ ...ok, GATEWAY_SECRET: "too short" })).toThrow(/32 characters/);
    const settings = remoteSettings({ ...ok, GATEWAY_SECRET: SECRET });
    expect(settings).toMatchObject({ publicUrl: "https://gw.example.com", ownerPassword: PASSWORD });
    expect(settings.state).toBeInstanceOf(RemoteState);
    expect(settings.state.dir).toBe(join(ok.GATEWAY_HOME, "remote"));
  });

  it("without a password or secret, makes a key file once and leaves the password to the page", () => {
    const home = tmp();
    const lines: string[] = [];
    const env = { GATEWAY_PUBLIC_URL: "https://gw.example.com", GATEWAY_HOME: home };
    const first = remoteSettings(env, (line) => lines.push(line));
    expect(first.ownerPassword).toBeUndefined();
    const file = join(home, "remote", "secret.key");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(lines.join("\n")).toContain("Back it up");
    first.state.config.save(parseConfig("upstreams: {}"));
    const again = remoteSettings(env, (line) => lines.push(line));
    expect(lines).toHaveLength(1);
    expect(again.state.config.load()).toEqual(parseConfig("upstreams: {}"));
  });

  it("parses serve --remote", () => {
    expect(parseArgs(["serve", "--remote", "4000"]).flags).toEqual({ remote: "4000" });
  });

  it("listens on 127.0.0.1 by default and trusts one proxy when told to listen elsewhere (containers)", () => {
    expect(listenSettings({})).toEqual({ host: "127.0.0.1", trustProxy: "loopback" });
    expect(listenSettings({ GATEWAY_LISTEN_HOST: "0.0.0.0" })).toEqual({ host: "0.0.0.0", trustProxy: 1 });
    expect(listenSettings({ GATEWAY_LISTEN_HOST: "0.0.0.0", GATEWAY_TRUST_PROXY: "2" }).trustProxy).toBe(2);
    expect(listenSettings({ GATEWAY_LISTEN_HOST: "0.0.0.0", GATEWAY_TRUST_PROXY: "false" }).trustProxy).toBe(false);
    expect(listenSettings({ GATEWAY_TRUST_PROXY: "10.0.0.0/8" }).trustProxy).toBe("10.0.0.0/8");
  });

  it("reads the config from GATEWAY_CONFIG_YAML when no file is named", () => {
    const yaml = "upstreams:\n  supabase:\n    url: https://supabase.example/mcp\n    auth: oauth\n    accounts: [a, b]\n";
    const { path, config } = readConfig({}, { GATEWAY_CONFIG_YAML: yaml });
    expect(path).toBe("$GATEWAY_CONFIG_YAML");
    expect(Object.keys(config.upstreams)).toEqual(["supabase"]);
    // A named file still wins: here it is read (and is missing), so the YAML variable is ignored.
    expect(() => readConfig({ config: join(tmp(), "missing.yaml") }, { GATEWAY_CONFIG_YAML: yaml })).toThrow();
  });
});

describe("remote mode health check", () => {
  it("answers /healthz without sign-in", async () => {
    await start();
    const res = await fetch(`${base()}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
  });
});

describe("remote mode: the gateway's own login", () => {
  it("advertises where to sign in", async () => {
    await start();
    const prm = (await (await fetch(`${base()}/.well-known/oauth-protected-resource/mcp`)).json()) as Record<string, unknown>;
    expect(prm.resource).toBe(remote.url);
    expect(prm.authorization_servers).toEqual([`${base()}/`]);
    const as = (await (await fetch(`${base()}/.well-known/oauth-authorization-server`)).json()) as Record<string, unknown>;
    expect(as.registration_endpoint).toBe(`${base()}/register`);
    expect(as.code_challenge_methods_supported).toEqual(["S256"]);
  });

  it("turns away /mcp requests without a valid token and says where to get one", async () => {
    await start();
    const res = await fetch(remote.url, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(`resource_metadata="${base()}/.well-known/oauth-protected-resource/mcp"`);
    const bad = await fetch(remote.url, { method: "POST", headers: { Authorization: "Bearer nope" }, body: "{}" });
    expect(bad.status).toBe(401);
  });

  it("connects an MCP client the way Claude Duet does: discovery, registration, sign-in, token", async () => {
    await start();
    const saved: { client?: OAuthClientInformationMixed; tokens?: OAuthTokens; verifier?: string; code?: string } = {};
    const provider: OAuthClientProvider = {
      redirectUrl: CALLBACK,
      clientMetadata: { client_name: "Claude", redirect_uris: [CALLBACK], token_endpoint_auth_method: "none" },
      clientInformation: () => saved.client,
      saveClientInformation: (c) => void (saved.client = c),
      tokens: () => saved.tokens,
      saveTokens: (t) => void (saved.tokens = t),
      saveCodeVerifier: (v) => void (saved.verifier = v),
      codeVerifier: () => saved.verifier!,
      // The "browser": open the sign-in page, type the password, follow the redirect back to the app.
      redirectToAuthorization: async (url) => {
        const { res } = await signIn(url.href);
        expect(res.status).toBe(302);
        saved.code = new URL(res.headers.get("location")!).searchParams.get("code")!;
      },
    };

    const transport = new StreamableHTTPClientTransport(new URL(remote.url), { authProvider: provider });
    const client = new Client({ name: "claude-duet", version: "0" });
    await expect(client.connect(transport)).rejects.toThrow(UnauthorizedError);
    await transport.finishAuth(saved.code!);

    const connected = new Client({ name: "claude-duet", version: "0" });
    await connected.connect(new StreamableHTTPClientTransport(new URL(remote.url), { authProvider: provider }));
    const tools = (await connected.listTools()).tools.map((t) => t.name);
    expect(tools).toEqual(expect.arrayContaining(["accounts_list", "accounts_switch", "supabase__list_projects"]));
    const result = await connected.callTool({ name: "supabase__list_projects", arguments: { account: "acme" } });
    expect((result.content as Array<{ text: string }>)[0]!.text).toContain("acme");
    await connected.close();
  });

  it("shows the app's name and asks again after a wrong password", async () => {
    await start();
    const reg = await registerAndSignIn(); // first, a normal sign-in works
    expect(reg.status).toBe(302);
    expect(reg.html).toContain("<strong>Claude</strong> wants to use your gateway");
    expect(reg.html).toContain("claude.example");
    expect(reg.location.searchParams.get("state")).toBe("xyz");

    const again = await fetch(`${base()}/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_name: "<script>x</script>", redirect_uris: [CALLBACK] }),
    });
    const { client_id } = (await again.json()) as { client_id: string };
    const url = `${base()}/authorize?client_id=${client_id}&response_type=code&code_challenge=abc&code_challenge_method=S256`;
    const wrong = await signIn(url, "not the password");
    expect(wrong.html).not.toContain("<script>x</script>");
    expect(wrong.res.status).toBe(401);
    expect(await wrong.res.text()).toContain("Wrong password.");
    const right = await fetch(`${base()}/login`, form({ request: wrong.id, password: PASSWORD }));
    expect(right.status).toBe(302);
    expect(right.headers.get("location")).toMatch(/^https:\/\/claude\.example\/api\/mcp\/auth_callback\?code=/);
  });

  it("uses each code once, rotates refresh tokens and lets tokens expire", async () => {
    await start();
    const { client, verifier, location } = await registerAndSignIn();
    const code = location.searchParams.get("code")!;
    const grant = { grant_type: "authorization_code", client_id: client.client_id, code, code_verifier: verifier, redirect_uri: CALLBACK };

    expect((await token({ ...grant, code_verifier: "wrong".repeat(10) })).status).toBe(400); // PKCE checked
    const first = await token(grant);
    expect(first.status).toBe(200);
    expect(first.body.token_type).toBe("Bearer");
    expect((await token(grant)).body.error).toBe("invalid_grant"); // code reused

    const agent = await agentWith(first.body.access_token!);
    expect((await agent.listTools()).tools.length).toBeGreaterThan(0);
    await agent.close();

    const refresh = { grant_type: "refresh_token", client_id: client.client_id, refresh_token: first.body.refresh_token! };
    const second = await token(refresh);
    expect(second.status).toBe(200);
    expect(second.body.refresh_token).not.toBe(first.body.refresh_token);
    expect((await token(refresh)).body.error).toBe("invalid_grant"); // old refresh token is spent

    clock += 61 * 60_000; // an hour later the access token is no good
    const res = await fetch(remote.url, { method: "POST", headers: { Authorization: `Bearer ${second.body.access_token}` }, body: "{}" });
    expect(res.status).toBe(401);
  });

  it("only issues tokens for its own /mcp address", async () => {
    await start();
    const reg = await fetch(`${base()}/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ redirect_uris: [CALLBACK] }),
    });
    const { client_id } = (await reg.json()) as { client_id: string };
    const res = await fetch(
      `${base()}/authorize?client_id=${client_id}&response_type=code&code_challenge=abc&code_challenge_method=S256&resource=${encodeURIComponent("https://other.example/mcp")}`,
      { redirect: "manual" },
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("error=invalid_target");
  });

  it("rate-limits the sign-in form", async () => {
    await start({ loginAttempts: 2 });
    const tries = [];
    for (let i = 0; i < 3; i++) tries.push((await fetch(`${base()}/login`, form({ request: "x", password: "y" }))).status);
    expect(tries).toEqual([400, 400, 429]);
  });
});

describe("remote mode: saved on the server, encrypted", () => {
  it("picks up tools and accounts added while it runs, with no restart, and tells the client", async () => {
    await start();
    const { client, verifier, location } = await registerAndSignIn();
    const issued = await token({
      grant_type: "authorization_code",
      code: location.searchParams.get("code")!,
      code_verifier: verifier,
      client_id: client.client_id,
      redirect_uri: CALLBACK,
    });
    const agent = await agentWith(issued.body.access_token!);
    let changed = 0;
    agent.setNotificationHandler(ToolListChangedNotificationSchema, () => void changed++);
    expect((await agent.listTools()).tools.map((t) => t.name)).not.toContain("notes__list_projects");

    await remote.live.addAccount("supabase", "client");
    await remote.live.addTool("notes", "https://notes.example/mcp", "none", "me");
    const tools = (await agent.listTools()).tools.map((t) => t.name);
    expect(tools).toEqual(expect.arrayContaining(["supabase__list_projects", "notes__list_projects"]));
    const result = await agent.callTool({ name: "supabase__list_projects", arguments: { account: "client" } });
    expect((result.content as Array<{ text: string }>)[0]!.text).toContain("client");
    await expect.poll(() => changed).toBeGreaterThanOrEqual(2);

    await remote.live.removeTool("notes");
    expect((await agent.listTools()).tools.map((t) => t.name)).not.toContain("notes__list_projects");
    await agent.close();
  });

  it("follows a rename in an open session: the active account and the per-call name", async () => {
    await start();
    const { client, verifier, location } = await registerAndSignIn();
    const issued = await token({
      grant_type: "authorization_code",
      code: location.searchParams.get("code")!,
      code_verifier: verifier,
      client_id: client.client_id,
      redirect_uri: CALLBACK,
    });
    const agent = await agentWith(issued.body.access_token!);
    const text = (r: unknown) => ((r as { content: Array<{ text: string }> }).content.map((c) => c.text).join("\n"));
    await agent.callTool({ name: "accounts_switch", arguments: { tool: "supabase", name: "acme" } });

    await remote.live.renameAccount("supabase", "acme", "work");
    expect(text(await agent.callTool({ name: "supabase__list_projects", arguments: {} }))).toContain("(supabase account: work)");
    expect(text(await agent.callTool({ name: "supabase__list_projects", arguments: { account: "work" } }))).toContain("work");
    const old = await agent.callTool({ name: "supabase__list_projects", arguments: { account: "acme" } });
    expect(old.isError).toBe(true);
    expect(text(old)).toMatch(/personal, work/);
    await agent.close();
  });

  it("keeps apps signed in across a restart", async () => {
    const dir = tmp();
    await start({ state: new RemoteState(SECRET, dir) });
    const { client, verifier, location } = await registerAndSignIn();
    const issued = await token({
      grant_type: "authorization_code",
      code: location.searchParams.get("code")!,
      code_verifier: verifier,
      client_id: client.client_id,
      redirect_uri: CALLBACK,
    });
    expect(issued.status).toBe(200);
    const port = Number(new URL(remote.publicUrl).port);
    await remote.close();
    await new Promise((r) => setTimeout(r, 50)); // let the HTTP client notice its old connections closed

    // A fresh process: same folder, same secret, same address (tokens are tied to the /mcp URL).
    await start({ state: new RemoteState(SECRET, dir), port });
    const agent = await agentWith(issued.body.access_token!);
    expect((await agent.listTools()).tools.length).toBeGreaterThan(0);
    await agent.close();
    expect([...remote.pools.keys()]).toEqual(["owner"]); // calls went through the owner's own pool

    // The refresh token and the registered app survived too.
    const refreshed = await token({ grant_type: "refresh_token", refresh_token: issued.body.refresh_token!, client_id: client.client_id });
    expect(refreshed.status).toBe(200);

    // Nothing usable sits in the file: no token, no client id in plain text.
    const raw = readFileSync(join(dir, "auth.enc"), "utf8");
    for (const secret of [issued.body.access_token!, issued.body.refresh_token!, client.client_id]) {
      expect(raw).not.toContain(secret);
    }
  });

  it("won't open the saved state with a different secret", async () => {
    const dir = tmp();
    await start({ state: new RemoteState(SECRET, dir) });
    await registerAndSignIn();
    expect(() => new RemoteState("a-different-secret-also-long-enough", dir)).toThrow(/wrong GATEWAY_SECRET/);
  });

  it("drops expired tokens when it loads", async () => {
    const dir = tmp();
    await start({ state: new RemoteState(SECRET, dir) });
    const { client, verifier, location } = await registerAndSignIn();
    const issued = await token({
      grant_type: "authorization_code",
      code: location.searchParams.get("code")!,
      code_verifier: verifier,
      client_id: client.client_id,
      redirect_uri: CALLBACK,
    });
    await remote.close();
    clock += 31 * 24 * 60 * 60_000; // past the refresh token's 30 days
    await start({ state: new RemoteState(SECRET, dir) });
    const refreshed = await token({ grant_type: "refresh_token", refresh_token: issued.body.refresh_token!, client_id: client.client_id });
    expect(refreshed.status).toBe(400);
  });
});

describe("remote mode: each user's upstream logins", () => {
  it("keeps one encrypted file per user and reads it back after a restart", () => {
    const dir = tmp();
    const auth = { tokens: { access_token: "upstream-secret-token", token_type: "Bearer" } };
    new RemoteState(SECRET, dir).tokensFor("owner").set("supabase", "personal", auth);

    const again = new RemoteState(SECRET, dir);
    expect(again.tokensFor("owner").get("supabase", "personal")).toEqual(auth);
    expect(again.tokensFor("someone-else").list()).toEqual([]);

    const users = readdirSync(join(dir, "users"));
    expect(users).toHaveLength(1);
    expect(users[0]).toMatch(/^[0-9a-f]{32}$/); // the folder name never contains the user id itself
    expect(readFileSync(join(dir, "users", users[0]!, "tokens.enc"), "utf8")).not.toContain("upstream-secret-token");
  });

  it("needs a long secret", () => {
    expect(() => new RemoteState("short", tmp())).toThrow(/32 characters/);
  });
});
