import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createGateway } from "../src/server.js";

async function connectInMemory() {
  const server = createGateway();
  const client = new Client({ name: "test-client", version: "0.0.0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return { client, server };
}

function firstText(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const content = result.content as Array<{ type: string; text?: string }>;
  return content[0]?.text ?? "";
}

describe("hello gateway (in memory)", () => {
  it("lists the hello tool", async () => {
    const { client } = await connectInMemory();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toContain("hello");
    await client.close();
  });

  it("greets by name", async () => {
    const { client } = await connectInMemory();
    const result = await client.callTool({ name: "hello", arguments: { name: "Ada" } });
    expect(firstText(result)).toBe("Hello, Ada! The gateway is up.");
    await client.close();
  });

  it("greets the world when no name is given", async () => {
    const { client } = await connectInMemory();
    const result = await client.callTool({ name: "hello", arguments: {} });
    expect(firstText(result)).toBe("Hello, world! The gateway is up.");
    await client.close();
  });
});
