import { afterEach, describe, expect, it } from "vitest";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { parseConfig } from "../src/config.js";
import { OWNER } from "../src/authServer.js";
import { serveRemote } from "../src/remote.js";
import { RemoteState } from "../src/remoteState.js";
import type { Connector } from "../src/upstreams.js";
import { createMockUpstream } from "./fixtures/mockUpstream.js";

/**
 * M9c: with multi-user mode on, every person has their own tools, accounts and logins. Two people,
 * two mock upstreams: each agent lists and calls only its own; naming the other's gets "unknown".
 */

const PASSWORD = "correct horse battery staple";
const ALEX_PASSWORD = "alex picks a long password";
const SAM_PASSWORD = "sam picks another long one";
const SECRET = "a-test-secret-that-is-long-enough-1234";
const CALLBACK = "https://claude.example/api/mcp/auth_callback";
const tmp = () => mkdtempSync(join(tmpdir(), "gw-multi-"));

// The owner's config file. New people don't get these tools.
const config = parseConfig(`
upstreams:
  owners-tool:
    url: https://owner.example/mcp
    auth: none
    accounts: [personal]
`);

// Each upstream answers "who am I?" with its tool and account, so a call shows where it went.
const connector: Connector = async (tool, account) => {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createMockUpstream(`${tool}:${account}`).connect(serverSide);
  return clientSide;
};

let remote: Awaited<ReturnType<typeof serveRemote>>;
const start = (extra: Partial<Parameters<typeof serveRemote>[0]> = {}) =>
  serveRemote({ config, ownerPassword: PASSWORD, port: 0, connector, multiUser: true, loginAttempts: 100, ...extra }).then((r) => {
    remote = r;
    return r;
  });

afterEach(async () => {
  await remote?.close();
});

const form = (fields: Record<string, string>) => ({
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(fields).toString(),
  redirect: "manual" as const,
});

function addPerson(name: string, password: string): string {
  const { user, code } = remote.users!.add(name);
  expect(remote.users!.acceptInvite(name, code, password, password)).toBeUndefined();
  return user.id;
}

/** What Claude does when you add the connector: register, sign in with name and password, get a token. */
async function accessToken(name: string, password: string): Promise<string> {
  const base = remote.publicUrl;
  const reg = await fetch(`${base}/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "Claude", redirect_uris: [CALLBACK], token_endpoint_auth_method: "none" }),
  });
  const client = (await reg.json()) as { client_id: string };
  const verifier = randomBytes(32).toString("base64url");
  const authorize = new URL(`${base}/authorize`);
  for (const [k, v] of Object.entries({
    client_id: client.client_id,
    redirect_uri: CALLBACK,
    response_type: "code",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  })) authorize.searchParams.set(k, v);
  const html = await (await fetch(authorize.href)).text();
  const id = /name="request" value="([^"]+)"/.exec(html)?.[1] ?? "";
  const login = await fetch(`${base}/login`, form({ request: id, name, password }));
  expect(login.status).toBe(302);
  const code = new URL(login.headers.get("location") ?? "").searchParams.get("code") ?? "";
  const res = await fetch(
    `${base}/token`,
    form({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: client.client_id, redirect_uri: CALLBACK }),
  );
  return ((await res.json()) as { access_token: string }).access_token;
}

async function agent(name: string, password: string) {
  const client = new Client({ name: `${name}-agent`, version: "0" });
  const token = await accessToken(name, password);
  await client.connect(
    new StreamableHTTPClientTransport(new URL(remote.url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }),
  );
  return client;
}

const text = (result: unknown) =>
  ((result as { content?: Array<{ type: string; text?: string }> }).content ?? []).map((c) => c.text ?? "").join("\n");
const upstreamTools = async (client: Client) =>
  (await client.listTools()).tools.map((t) => t.name).filter((n) => n.includes("__")).sort();

describe("multi-user mode: each person's own tools and logins (M9c)", () => {
  it("gives two people their own tools and accounts; neither can see or call the other's", async () => {
    await start();
    const alex = addPerson("alex", ALEX_PASSWORD);
    const sam = addPerson("sam", SAM_PASSWORD);
    // Each adds tools of their own, the way the accounts page does. Both pick the name "notes".
    await remote.workspaceFor(alex).live!.addTool("alpha", "https://alpha.example/mcp", "none", "personal");
    await remote.workspaceFor(alex).live!.addTool("notes", "https://notes.example/mcp", "none", "personal");
    await remote.workspaceFor(alex).live!.addAccount("notes", "acme");
    await remote.workspaceFor(sam).live!.addTool("beta", "https://beta.example/mcp", "none", "client");
    await remote.workspaceFor(sam).live!.addTool("notes", "https://notes.example/mcp", "none", "client");

    const a = await agent("alex", ALEX_PASSWORD);
    const s = await agent("sam", SAM_PASSWORD);
    const o = await agent("owner", PASSWORD);

    // Each lists only their own tools. The owner's config file tools belong to the owner alone.
    expect(await upstreamTools(a)).toEqual(["alpha__echo", "alpha__whoami", "notes__echo", "notes__whoami"]);
    expect(await upstreamTools(s)).toEqual(["beta__echo", "beta__whoami", "notes__echo", "notes__whoami"]);
    expect(await upstreamTools(o)).toEqual(["owners-tool__echo", "owners-tool__whoami"]);

    // accounts_list shows only your own accounts.
    const alexAccounts = JSON.parse(text(await a.callTool({ name: "accounts_list", arguments: {} })));
    expect(alexAccounts.map((t: { tool: string }) => t.tool).sort()).toEqual(["alpha", "notes"]);
    expect(text(await s.callTool({ name: "accounts_list", arguments: {} }))).not.toContain("acme");

    // Calls go to your own upstream and account.
    expect(text(await a.callTool({ name: "alpha__whoami", arguments: {} }))).toContain("alpha:personal");
    expect(text(await s.callTool({ name: "beta__whoami", arguments: {} }))).toContain("beta:client");
    expect(text(await s.callTool({ name: "notes__whoami", arguments: {} }))).toContain("notes:client");

    // Naming the other person's tool or account: not found, nothing reached.
    const otherTool = await a.callTool({ name: "beta__whoami", arguments: {} });
    expect(otherTool.isError).toBe(true);
    expect(text(otherTool)).toMatch(/Unknown tool/);
    const otherSwitch = await a.callTool({ name: "accounts_switch", arguments: { tool: "beta", name: "client" } });
    expect(otherSwitch.isError).toBe(true);
    expect(text(otherSwitch)).toMatch(/Unknown tool "beta"/);
    // Same tool name, the other person's account name.
    const otherAccount = await s.callTool({ name: "accounts_switch", arguments: { tool: "notes", name: "acme" } });
    expect(otherAccount.isError).toBe(true);
    expect(text(otherAccount)).toMatch(/Unknown account "acme"/);
    const perCall = await s.callTool({ name: "notes__whoami", arguments: { account: "acme" } });
    expect(perCall.isError).toBe(true);
    expect(text(perCall)).not.toContain("notes:acme");

    await Promise.all([a.close(), s.close(), o.close()]);
  });

  it("tells only the person whose tools changed to reload their tool list", async () => {
    await start();
    const alex = addPerson("alex", ALEX_PASSWORD);
    addPerson("sam", SAM_PASSWORD);
    const a = await agent("alex", ALEX_PASSWORD);
    const s = await agent("sam", SAM_PASSWORD);
    await remote.workspaceFor(alex).live!.addTool("alpha", "https://alpha.example/mcp", "none", "personal");
    expect(await upstreamTools(a)).toEqual(["alpha__echo", "alpha__whoami"]);
    expect(await upstreamTools(s)).toEqual([]);
    await Promise.all([a.close(), s.close()]);
  });

  it("keeps each person's tools, client secrets and logins in their own encrypted files, across a restart", async () => {
    const dir = tmp();
    await start({ state: new RemoteState(SECRET, dir) });
    const alex = addPerson("alex", ALEX_PASSWORD);
    const ws = remote.workspaceFor(alex);
    await ws.live!.addTool("alpha", "https://alpha.example/mcp", "oauth", "personal");
    ws.clientSecrets!.set("alpha", "alex-client-secret");
    const state = new RemoteState(SECRET, dir);
    state.tokensFor(alex).set("alpha", "personal", { tokens: { access_token: "at-alex", token_type: "Bearer" } });
    await remote.close();

    await start({ state: new RemoteState(SECRET, dir) });
    expect(Object.keys(remote.workspaceFor(alex).config.upstreams)).toEqual(["alpha"]);
    expect(remote.workspaceFor(alex).clientSecrets!.get("alpha")).toBe("alex-client-secret");
    // The owner's files are untouched and don't hold Alex's tool or secret.
    expect(Object.keys(remote.workspaceFor(OWNER).config.upstreams)).toEqual(["owners-tool"]);
    expect(remote.clientSecrets.get("alpha")).toBeUndefined();
    const folder = state.userFolder(alex);
    for (const file of ["config.enc", "clients.enc", "tokens.enc"]) expect(existsSync(join(folder, file))).toBe(true);
  });

  it("a person's file copied into another person's folder fails to open (each has their own key)", () => {
    const dir = tmp();
    const state = new RemoteState(SECRET, dir);
    state.tokensFor("u_alex").set("alpha", "personal", { tokens: { access_token: "at-alex", token_type: "Bearer" } });
    state.workspaceFor("u_alex").config.save({ upstreams: {} });

    mkdirSync(state.userFolder("u_sam"), { recursive: true });
    copyFileSync(join(state.userFolder("u_alex"), "tokens.enc"), join(state.userFolder("u_sam"), "tokens.enc"));
    copyFileSync(join(state.userFolder("u_alex"), "config.enc"), join(state.userFolder("u_sam"), "config.enc"));
    const fresh = new RemoteState(SECRET, dir);
    expect(() => fresh.tokensFor("u_sam")).toThrow(/Can't open/);
    expect(() => fresh.workspaceFor("u_sam")).toThrow(/Can't open/);
    // Copied over the owner's logins, it fails too: the owner keeps GATEWAY_SECRET, others don't.
    mkdirSync(fresh.userFolder(OWNER), { recursive: true });
    copyFileSync(join(state.userFolder("u_alex"), "tokens.enc"), join(fresh.userFolder(OWNER), "tokens.enc"));
    expect(() => new RemoteState(SECRET, dir).tokensFor(OWNER)).toThrow(/Can't open/);
    // Alex's own files still open.
    expect(new RemoteState(SECRET, dir).tokensFor("u_alex").get("alpha", "personal")?.tokens?.access_token).toBe("at-alex");
  });

  it("removing a tool only drops that person's saved logins", async () => {
    const dir = tmp();
    await start({ state: new RemoteState(SECRET, dir) });
    const alex = addPerson("alex", ALEX_PASSWORD);
    const sam = addPerson("sam", SAM_PASSWORD);
    for (const id of [alex, sam]) {
      await remote.workspaceFor(id).live!.addTool("notes", "https://notes.example/mcp", "oauth", "personal");
    }
    const state = new RemoteState(SECRET, dir);
    state.tokensFor(alex).set("notes", "personal", { tokens: { access_token: "at-alex", token_type: "Bearer" } });
    state.tokensFor(sam).set("notes", "personal", { tokens: { access_token: "at-sam", token_type: "Bearer" } });
    state.tokensFor(OWNER).set("notes", "personal", { tokens: { access_token: "at-owner", token_type: "Bearer" } });

    await remote.workspaceFor(alex).live!.renameAccount("notes", "personal", "home");
    await remote.workspaceFor(alex).live!.removeTool("notes");
    const after = new RemoteState(SECRET, dir);
    expect(after.tokensFor(alex).list()).toEqual([]);
    expect(after.tokensFor(sam).get("notes", "personal")?.tokens?.access_token).toBe("at-sam");
    expect(after.tokensFor(OWNER).get("notes", "personal")?.tokens?.access_token).toBe("at-owner");
  });

  it("with multi-user mode off, everyone shares the owner's tools exactly as before", async () => {
    await start({ multiUser: false });
    expect(remote.workspaceFor("anyone")).toBe(remote.workspaceFor(OWNER));
    expect(remote.live.config.upstreams["owners-tool"]).toBeTruthy();
    expect(remote.users).toBeUndefined();
  });
});
