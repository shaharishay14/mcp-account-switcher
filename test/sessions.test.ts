import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { request } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { parseArgs } from "../src/cli.js";
import { buildAccountStore, parseConfig } from "../src/config.js";
import { serveHttp } from "../src/http.js";
import type { Connector } from "../src/upstreams.js";
import { connectAgent } from "./fixtures/helpers.js";

const config = parseConfig(`
upstreams:
  supabase:
    url: https://supabase.example/mcp
    accounts: [personal, acme]
`);

/** A fake Supabase whose tools carry the hints a real server sends. */
function fakeSupabase(org: string): McpServer {
  const server = new McpServer({ name: "fake-supabase", version: "0.0.0" });
  server.registerTool(
    "list_projects",
    { description: "List projects.", annotations: { readOnlyHint: true, title: "List projects" } },
    async () => ({ content: [{ type: "text", text: org }] }),
  );
  server.registerTool(
    "delete_branch",
    { description: "Delete a branch.", annotations: { destructiveHint: true } },
    async () => ({ content: [{ type: "text", text: `${org}: deleted` }] }),
  );
  return server;
}

let opened: string[];
const connector: Connector = async (_tool, account) => {
  opened.push(account);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await fakeSupabase(account).connect(serverSide);
  return clientSide;
};

beforeEach(() => {
  opened = [];
});

async function httpAgent(url: string, headers: Record<string, string> = {}) {
  const client = new Client({ name: "agent", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    return (result.content as Array<{ text: string }>)[0]!.text;
  };
  return { client, call };
}

describe("HTTP mode: one gateway, many agents", () => {
  let http: Awaited<ReturnType<typeof serveHttp>>;
  afterEach(async () => {
    await http.close();
  });

  it("gives each agent its own active account", async () => {
    http = await serveHttp({ config, port: 0, connector });
    const a = await httpAgent(http.url);
    const b = await httpAgent(http.url);

    await a.call("accounts_switch", { tool: "supabase", name: "acme" });

    expect(await a.call("supabase__list_projects")).toBe("acme");
    expect(await b.call("supabase__list_projects")).toBe("personal"); // B never switched
    expect(http.sessions.size).toBe(2);
    await Promise.all([a.client.close(), b.client.close()]);
  });

  it("shares upstream connections between agents", async () => {
    http = await serveHttp({ config, port: 0, connector });
    const a = await httpAgent(http.url);
    const b = await httpAgent(http.url);
    await a.call("supabase__list_projects");
    await b.call("supabase__list_projects");
    expect(opened).toEqual(["personal"]); // one connection for both agents
    await Promise.all([a.client.close(), b.client.close()]);
  });

  it("refuses requests whose Host isn't localhost (DNS rebinding)", async () => {
    http = await serveHttp({ config, port: 0, connector });
    const { port } = new URL(http.url);
    const status = await new Promise<number>((done) => {
      const req = request(
        { host: "127.0.0.1", port, path: "/mcp", method: "POST", headers: { Host: "evil.example", "Content-Type": "application/json", Accept: "application/json, text/event-stream" } },
        (res) => done(res.statusCode ?? 0),
      );
      req.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "0" } } }));
    });
    expect(status).toBe(403);
  });

  it("asks for the bearer token when GATEWAY_HTTP_TOKEN is set", async () => {
    http = await serveHttp({ config, port: 0, connector, token: "local-secret-123" });
    await expect(httpAgent(http.url)).rejects.toThrow();
    const ok = await httpAgent(http.url, { Authorization: "Bearer local-secret-123" });
    expect(await ok.call("supabase__list_projects")).toBe("personal");
    await ok.client.close();
  });
});

describe("stdio mode", () => {
  it("each agent starts its own gateway, so switches never cross", async () => {
    const one = await connectAgent({ config, store: buildAccountStore(config), connector });
    const two = await connectAgent({ config, store: buildAccountStore(config), connector });
    await one.call("accounts_switch", { tool: "supabase", name: "acme" });
    expect((await two.call("supabase__list_projects")).texts[0]).toBe("personal");
    await Promise.all([one.close(), two.close()]);
  });
});

describe("tool hints", () => {
  it("passes the upstream's annotations through, so agents like wraithd can tell reads from writes", async () => {
    const agent = await connectAgent({ config, store: buildAccountStore(config), connector });
    const { tools } = await agent.agent.listTools();
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));

    expect(byName["supabase__list_projects"]!.annotations).toEqual({ readOnlyHint: true, title: "List projects" });
    expect(byName["supabase__delete_branch"]!.annotations).toEqual({ destructiveHint: true });
    expect(byName["accounts_list"]!.annotations).toEqual({ readOnlyHint: true });
    expect(byName["accounts_switch"]!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    await agent.close();
  });
});

describe("parseArgs", () => {
  it("reads --http with or without a port", () => {
    expect(parseArgs(["serve", "--http"]).flags).toEqual({ http: "" });
    expect(parseArgs(["serve", "--http", "9000", "--config", "g.yaml"]).flags).toEqual({ http: "9000", config: "g.yaml" });
    expect(parseArgs(["--http", "--config", "g.yaml"]).flags).toEqual({ http: "", config: "g.yaml" });
  });
});
