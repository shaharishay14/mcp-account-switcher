import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { buildAccountStore, parseConfig } from "../src/config.js";
import type { Connector } from "../src/upstreams.js";
import { isWriteTool, nameWords } from "../src/writeGuard.js";
import { connectAgent } from "./fixtures/helpers.js";

const noOverrides = { write_tools: [], read_tools: [] };
const tool = (name: string, annotations?: Tool["annotations"]): Tool => ({
  name,
  inputSchema: { type: "object" },
  annotations,
});

describe("isWriteTool", () => {
  it("guesses from the name", () => {
    // Real tool names from Supabase, Gmail and Notion.
    for (const name of ["execute_sql", "apply_migration", "deploy_edge_function", "create_project",
      "pause_project", "delete_branch", "send_message", "trash_thread", "notion-update-page", "createDraft"]) {
      expect(isWriteTool(tool(name), noOverrides), name).toBe(true);
    }
    for (const name of ["list_projects", "get_project", "list_tables", "search_docs", "get_logs",
      "generate_typescript_types", "search_threads", "notion-fetch", "whoami"]) {
      expect(isWriteTool(tool(name), noOverrides), name).toBe(false);
    }
  });

  it("trusts the server's hints over the name", () => {
    expect(isWriteTool(tool("send_preview", { readOnlyHint: true }), noOverrides)).toBe(false);
    expect(isWriteTool(tool("sync", { readOnlyHint: false }), noOverrides)).toBe(true);
    expect(isWriteTool(tool("wipe", { destructiveHint: true }), noOverrides)).toBe(true);
  });

  it("lets your config have the last word", () => {
    expect(isWriteTool(tool("send_preview"), { write_tools: [], read_tools: ["send_preview"] })).toBe(false);
    expect(isWriteTool(tool("sync"), { write_tools: ["sync"], read_tools: [] })).toBe(true);
  });

  it("splits names into words", () => {
    expect(nameWords("createDraftReply")).toEqual(["create", "draft", "reply"]);
    expect(nameWords("notion-get-self")).toEqual(["notion", "get", "self"]);
  });
});

/** A fake Supabase with one read tool and one write tool. */
function fakeSupabase(org: string): McpServer {
  const server = new McpServer({ name: "fake-supabase", version: "0.0.0" });
  server.registerTool("list_projects", { description: "List projects." }, async () => ({
    content: [{ type: "text", text: `${org}: projects` }],
  }));
  server.registerTool(
    "execute_sql",
    { description: "Run SQL.", inputSchema: { query: z.string() } },
    async ({ query }) => ({ content: [{ type: "text", text: `${org} ran: ${query}` }] }),
  );
  return server;
}

const connector: Connector = async (_tool, account) => {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await fakeSupabase(account).connect(serverSide);
  return clientSide;
};

function configWith(extra = "") {
  return parseConfig(`
upstreams:
  supabase:
    url: https://supabase.example/mcp
    accounts: [personal, acme]
${extra}
`);
}

describe("the write guard in the gateway", () => {
  let agent: Awaited<ReturnType<typeof connectAgent>>;
  const start = async (extra = "") => {
    const config = configWith(extra);
    agent = await connectAgent({ config, store: buildAccountStore(config), connector });
  };
  afterEach(async () => {
    await agent.close();
  });

  describe("on (the default)", () => {
    beforeEach(() => start());

    it("rejects a write call without account, and nothing runs upstream", async () => {
      const result = await agent.call("supabase__execute_sql", { query: "drop table users" });
      expect(result.isError).toBe(true);
      expect(result.texts[0]).toBe(
        'supabase__execute_sql changes data, so it needs an explicit account. Call it again with "account" set to one of: personal, acme. (The active account is "personal", but write tools never use it by default.)',
      );
    });

    it("runs a write call that names the account", async () => {
      const result = await agent.call("supabase__execute_sql", { query: "select 1", account: "acme" });
      expect(result.texts).toEqual(["acme ran: select 1", "(supabase account: acme)"]);
    });

    it("lets read calls use the active account as before", async () => {
      expect((await agent.call("supabase__list_projects")).texts[0]).toBe("personal: projects");
    });

    it("marks write tools so the agent knows, and makes account required", async () => {
      const { tools } = await agent.agent.listTools();
      const sql = tools.find((t) => t.name === "supabase__execute_sql")!;
      const list = tools.find((t) => t.name === "supabase__list_projects")!;
      expect(sql.description).toBe("[supabase] [write: always pass account] Run SQL.");
      expect(sql.inputSchema.required).toEqual(["query", "account"]);
      expect(list.inputSchema.required ?? []).not.toContain("account");
    });
  });

  it("can be turned off per upstream", async () => {
    await start("    write_tools_require_account: false");
    expect((await agent.call("supabase__execute_sql", { query: "select 1" })).texts[0]).toBe("personal ran: select 1");
  });

  it("follows read_tools when the guess is wrong", async () => {
    await start("    read_tools: [execute_sql]");
    expect((await agent.call("supabase__execute_sql", { query: "select 1" })).isError).toBe(false);
  });
});
