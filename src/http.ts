import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { GatewayConfig } from "./config.js";
import { createSessionHandler } from "./mcpSessions.js";
import { safeMessage } from "./redact.js";
import { openTokenStore } from "./secureStore.js";
import type { TokenStore } from "./tokenStore.js";
import { createDefaultConnector, UpstreamPool, type Connector } from "./upstreams.js";

export const DEFAULT_HTTP_PORT = 33419;

export interface HttpOptions {
  config: GatewayConfig;
  /** 0 picks a free port (tests). */
  port?: number;
  /** Optional shared secret: clients must send `Authorization: Bearer <token>`. */
  token?: string;
  tokens?: TokenStore;
  connector?: Connector;
  env?: NodeJS.ProcessEnv;
}

/**
 * One gateway for many agents, on http://127.0.0.1:<port>/mcp.
 * - every MCP session (one per agent connection) gets its own active accounts, so one agent's
 *   accounts_switch never changes another agent's calls
 * - the upstream connections and the keychain are shared, so N agents don't log in or refresh N times
 * - it only listens on 127.0.0.1 and checks the Host header, so web pages can't reach it
 */
export async function serveHttp(options: HttpOptions) {
  const pool = new UpstreamPool(
    options.config.upstreams,
    options.connector ?? createDefaultConnector(options.tokens ?? openTokenStore()),
  );
  let port = options.port ?? DEFAULT_HTTP_PORT;
  const handler = createSessionHandler({
    config: options.config,
    pool,
    env: options.env,
    allowedHosts: () => [`127.0.0.1:${port}`, `localhost:${port}`],
  });

  const http: HttpServer = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== "/mcp") {
        res.writeHead(404).end();
        return;
      }
      if (options.token && !hasToken(req, options.token)) {
        res.writeHead(401, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      const body = req.method === "POST" ? await readJson(req) : undefined;
      await handler.handle(req, res, body);
    } catch (err) {
      console.error(`HTTP request failed: ${safeMessage(err)}`);
      if (!res.headersSent) res.writeHead(500).end();
    }
  });

  await new Promise<void>((done, fail) => {
    http.once("error", fail);
    http.listen(port, "127.0.0.1", () => done());
  });
  port = (http.address() as AddressInfo).port;

  return {
    url: `http://127.0.0.1:${port}/mcp`,
    sessions: handler.sessions,
    pool,
    close: async () => {
      await handler.closeAll();
      await pool.closeAll();
      await new Promise<void>((done) => http.close(() => done()));
    },
  };
}

function hasToken(req: IncomingMessage, token: string): boolean {
  const given = Buffer.from((req.headers.authorization ?? "").replace(/^Bearer /, ""));
  const wanted = Buffer.from(token);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((done, fail) => {
    let data = "";
    req.on("data", (chunk) => (data += chunk));
    req.on("error", fail);
    req.on("end", () => {
      try {
        done(data ? JSON.parse(data) : undefined);
      } catch {
        done(undefined);
      }
    });
  });
}
