import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMockUpstream } from "./mockUpstream.js";

/**
 * A fake HTTP upstream. Its identity comes from the Authorization header,
 * like a real server reading a token: "Bearer alice" -> "alice".
 */
export async function startHttpUpstream(): Promise<{ url: string; close: () => Promise<void> }> {
  const http: Server = createServer(async (req, res) => {
    const auth = req.headers.authorization ?? "";
    const identity = auth.startsWith("Bearer ") ? auth.slice(7) : "anonymous";
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    const server = createMockUpstream(identity);
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  });
  await new Promise<void>((done) => http.listen(0, "127.0.0.1", done));
  const { port } = http.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    close: () => new Promise((done) => http.close(() => done())),
  };
}
