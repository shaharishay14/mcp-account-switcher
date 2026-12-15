import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

/** A fake upstream MCP server that answers "who am I?" with a fixed identity. */
export function createMockUpstream(identity: string): McpServer {
  const server = new McpServer({ name: "mock-upstream", version: "0.0.0" });
  server.registerTool(
    "whoami",
    { description: "Return the identity this server is logged in as." },
    async () => ({ content: [{ type: "text", text: identity }] }),
  );
  server.registerTool(
    "echo",
    { description: "Echo text back.", inputSchema: { text: z.string() } },
    async ({ text }) => ({ content: [{ type: "text", text: `${identity}: ${text}` }] }),
  );
  return server;
}
