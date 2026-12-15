import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createGateway, type GatewayOptions } from "../../src/server.js";

/** Start a gateway in memory and connect an MCP client (the "agent") to it. */
export async function connectAgent(options: GatewayOptions = {}) {
  const gateway = createGateway(options);
  const agent = new Client({ name: "test-agent", version: "0.0.0" });
  const [agentSide, gatewaySide] = InMemoryTransport.createLinkedPair();
  await Promise.all([gateway.connect(gatewaySide), agent.connect(agentSide)]);

  async function call(name: string, args: Record<string, unknown> = {}) {
    const result = await agent.callTool({ name, arguments: args });
    const texts = (result.content as Array<{ type: string; text?: string }>).map((c) => c.text ?? "");
    return { texts, isError: result.isError === true, meta: result._meta };
  }

  async function close() {
    await agent.close();
    await gateway.close();
  }

  return { gateway, agent, call, close };
}
