/**
 * How much time the gateway adds to a tool call (M8e). Runs everything on this machine:
 * a fake MCP server over HTTP, and the gateway in HTTP mode in front of it. Then it calls the same
 * tool N times straight and N times through the gateway, and prints the medians.
 *
 *   npx tsx scripts/benchmark.ts [calls]
 *
 * Network to real servers (Supabase, Notion...) is the same either way, so this is the part the
 * gateway itself adds: routing, the account lookup, and one more local HTTP hop.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { parseConfig } from "../src/config.js";
import { serveHttp } from "../src/http.js";
import { MemoryTokenStore } from "../src/tokenStore.js";
import { startHttpUpstream } from "../test/fixtures/httpUpstream.js";

const calls = Number(process.argv[2] ?? 200);

async function connect(url: string) {
  const client = new Client({ name: "benchmark", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  return client;
}

async function time(label: string, run: () => Promise<unknown>) {
  for (let i = 0; i < 20; i++) await run(); // warm up
  const ms: number[] = [];
  for (let i = 0; i < calls; i++) {
    const started = performance.now();
    await run();
    ms.push(performance.now() - started);
  }
  ms.sort((a, b) => a - b);
  const at = (q: number) => ms[Math.min(ms.length - 1, Math.floor(q * ms.length))] as number;
  console.log(`${label.padEnd(16)} median ${at(0.5).toFixed(2)} ms   p95 ${at(0.95).toFixed(2)} ms`);
  return at(0.5);
}

const upstream = await startHttpUpstream();
const config = parseConfig(`
upstreams:
  fake:
    url: ${upstream.url}
    auth: header
    accounts:
      - name: work
        headers: { Authorization: "Bearer work" }
      - name: personal
        headers: { Authorization: "Bearer personal" }
`);
const gateway = await serveHttp({ config, port: 0, tokens: new MemoryTokenStore() });

const straight = await connect(upstream.url);
const through = await connect(gateway.url);
console.log(`${calls} calls each, Node ${process.version}`);
const a = await time("straight", () => straight.callTool({ name: "whoami", arguments: {} }));
const b = await time("through gateway", () => through.callTool({ name: "fake__whoami", arguments: { account: "work" } }));
console.log(`gateway adds about ${(b - a).toFixed(2)} ms per call (median)`);

await straight.close();
await through.close();
await gateway.close();
await upstream.close();
