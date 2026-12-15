import { beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AccountStore } from "../src/accounts.js";
import { createGateway } from "../src/server.js";

let store: AccountStore;
let client: Client;

beforeEach(async () => {
  store = new AccountStore();
  store.addAccount("gmail", "work", { type: "header", headers: { Authorization: "Bearer secret-work" } });
  store.addAccount("gmail", "personal", { type: "header", headers: { Authorization: "Bearer secret-personal" } });
  store.addAccount("drive", "work", { type: "none" });

  const server = createGateway({ store });
  client = new Client({ name: "test-agent", version: "0.0.0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
});

/** Call a tool and return its text and error flag. */
async function call(name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as Array<{ type: string; text?: string }>;
  return { text: content[0]?.text ?? "", isError: result.isError === true };
}

describe("meta tools", () => {
  it("are listed next to hello", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "accounts_current",
      "accounts_list",
      "accounts_switch",
      "hello",
    ]);
  });

  it("accounts_list shows accounts and the active one, without credentials", async () => {
    const { text } = await call("accounts_list");
    expect(JSON.parse(text)).toEqual([
      { tool: "drive", accounts: ["work"], active: "work" },
      { tool: "gmail", accounts: ["work", "personal"], active: "work" },
    ]);
    expect(text).not.toContain("secret");
  });

  it("accounts_list can filter to one tool", async () => {
    const { text } = await call("accounts_list", { tool: "gmail" });
    expect(JSON.parse(text)).toEqual([
      { tool: "gmail", accounts: ["work", "personal"], active: "work" },
    ]);
  });

  it("accounts_current shows the active account per tool", async () => {
    const { text } = await call("accounts_current");
    expect(JSON.parse(text)).toEqual({ drive: "work", gmail: "work" });
  });

  it("accounts_switch changes the active account with no restart", async () => {
    const switched = await call("accounts_switch", { tool: "gmail", name: "personal" });
    expect(JSON.parse(switched.text)).toEqual({
      tool: "gmail",
      active: "personal",
      previous: "work",
    });

    // Same connection, same server: the next call already sees the new account.
    const { text } = await call("accounts_current", { tool: "gmail" });
    expect(JSON.parse(text)).toEqual({ gmail: "personal" });
    expect(store.getCredentials("gmail").account).toBe("personal");
  });

  it("accounts_switch to an unknown account is a clear tool error", async () => {
    const result = await call("accounts_switch", { tool: "gmail", name: "school" });
    expect(result.isError).toBe(true);
    expect(result.text).toBe('Unknown account "school" for "gmail". Available: work, personal.');
    expect(store.getActive("gmail")).toBe("work");
  });

  it("an unknown tool is a clear tool error", async () => {
    const result = await call("accounts_current", { tool: "slack" });
    expect(result.isError).toBe(true);
    expect(result.text).toBe('Unknown tool "slack". Known tools: drive, gmail.');
  });

  it("accounts_list is empty when there are no accounts yet", async () => {
    const empty = createGateway();
    const c = new Client({ name: "t", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([empty.connect(b), c.connect(a)]);
    const result = await c.callTool({ name: "accounts_list", arguments: {} });
    const content = result.content as Array<{ text: string }>;
    expect(JSON.parse(content[0]!.text)).toEqual([]);
  });
});
