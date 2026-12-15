import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildAccountStore, parseConfig } from "../src/config.js";
import type { Connector } from "../src/upstreams.js";
import { createMockUpstream } from "./fixtures/mockUpstream.js";
import { connectAgent } from "./fixtures/helpers.js";

// Two upstreams, gmail with two accounts and drive with one. Each account gets its own
// mock server that answers whoami with "<tool>:<account>".
const config = parseConfig(`
upstreams:
  gmail:
    url: https://gmail.example/mcp
    auth: none
    accounts: [work, personal]
  drive:
    url: https://drive.example/mcp
    auth: none
    accounts: [work]
`);

let opened: string[];
const mockConnector: Connector = async (tool, account) => {
  opened.push(`${tool}/${account}`);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createMockUpstream(`${tool}:${account}`).connect(serverSide);
  return clientSide;
};

let agent: Awaited<ReturnType<typeof connectAgent>>;

beforeEach(async () => {
  opened = [];
  agent = await connectAgent({ config, store: buildAccountStore(config), connector: mockConnector });
});

afterEach(async () => {
  await agent.close();
});

describe("proxying upstream tools", () => {
  it("re-exports upstream tools namespaced, with an optional account argument", async () => {
    const { tools } = await agent.agent.listTools();
    const names = tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["gmail__whoami", "gmail__echo", "drive__whoami"]));

    const echo = tools.find((t) => t.name === "gmail__echo")!;
    expect(echo.description).toBe("[gmail] Echo text back.");
    expect(echo.inputSchema.properties).toMatchObject({
      text: { type: "string" },
      account: { type: "string", enum: ["work", "personal"] },
    });
    expect(echo.inputSchema.required).toEqual(["text"]);
  });

  it("routes to the active account and says which one it used", async () => {
    const result = await agent.call("gmail__whoami");
    expect(result.texts).toEqual(["gmail:work", "(gmail account: work)"]);
    expect(result.meta).toMatchObject({ "mcp-account-switcher/account": "gmail/work" });
  });

  it("forwards arguments without the account argument", async () => {
    const result = await agent.call("gmail__echo", { text: "hi", account: "personal" });
    expect(result.texts[0]).toBe("gmail:personal: hi");
  });

  it("follows accounts_switch with no restart", async () => {
    await agent.call("accounts_switch", { tool: "gmail", name: "personal" });
    expect((await agent.call("gmail__whoami")).texts[0]).toBe("gmail:personal");
  });

  it("uses a per-call account override without changing the active account", async () => {
    expect((await agent.call("gmail__whoami", { account: "personal" })).texts[0]).toBe(
      "gmail:personal",
    );
    expect((await agent.call("gmail__whoami")).texts[0]).toBe("gmail:work");
  });

  it("routes each tool to its own upstream", async () => {
    expect((await agent.call("drive__whoami")).texts[0]).toBe("drive:work");
    expect((await agent.call("gmail__whoami")).texts[0]).toBe("gmail:work");
  });

  it("rejects an unknown account with a clear error", async () => {
    const result = await agent.call("gmail__whoami", { account: "school" });
    expect(result.isError).toBe(true);
    expect(result.texts[0]).toBe('Unknown account "school" for "gmail". Available: work, personal.');
  });

  it("opens one connection per (tool, account), lazily, and reuses it", async () => {
    // Listing tools needs the active account of each upstream, nothing more.
    await agent.agent.listTools();
    expect(opened.sort()).toEqual(["drive/work", "gmail/work"]);

    await agent.call("gmail__whoami", { account: "personal" });
    await agent.call("gmail__whoami", { account: "personal" });
    await agent.call("gmail__whoami");
    expect(opened.sort()).toEqual(["drive/work", "gmail/personal", "gmail/work"]);
  });
});

describe("a broken upstream", () => {
  it("is skipped in the tool list and doesn't take the gateway down", async () => {
    await agent.close();
    opened = [];
    const flaky: Connector = async (tool, account, upstream, creds) => {
      if (tool === "drive") throw new Error("connection refused");
      return mockConnector(tool, account, upstream, creds);
    };
    agent = await connectAgent({ config, store: buildAccountStore(config), connector: flaky });

    const names = (await agent.agent.listTools()).tools.map((t) => t.name);
    expect(names).toContain("gmail__whoami");
    expect(names.some((n) => n.startsWith("drive__"))).toBe(false);
    expect((await agent.call("hello")).texts[0]).toBe("Hello, world! The gateway is up.");
  });
});
