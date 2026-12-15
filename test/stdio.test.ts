import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const entry = fileURLToPath(new URL("../src/index.ts", import.meta.url));
const tsx = fileURLToPath(new URL("../node_modules/.bin/tsx", import.meta.url));

// The real thing: start the gateway as its own process and talk to it over stdio,
// exactly like Claude Code or another agent would.
describe("hello gateway (real stdio process)", () => {
  it("connects and calls hello", async () => {
    const transport = new StdioClientTransport({ command: tsx, args: [entry], stderr: "ignore" });
    const client = new Client({ name: "stdio-test", version: "0.0.0" });
    await client.connect(transport);

    const result = await client.callTool({ name: "hello", arguments: { name: "agent" } });
    const content = result.content as Array<{ type: string; text?: string }>;
    expect(content[0]?.text).toBe("Hello, agent! The gateway is up.");

    await client.close();
  });
});
