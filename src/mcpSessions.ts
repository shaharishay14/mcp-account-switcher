import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { buildAccountStore, type GatewayConfig } from "./config.js";
import type { LiveConfig } from "./liveConfig.js";
import { createGateway } from "./server.js";
import type { UpstreamPool } from "./upstreams.js";

export interface Session {
  transport: StreamableHTTPServerTransport;
  /** Who started the session (remote mode). Only they may use it. */
  owner?: string;
  /** Tells the client its tool list changed (after a config change). */
  notifyToolsChanged?: () => Promise<void>;
}

export interface SessionHandlerOptions {
  /** One config for everyone, or one per signed-in user (multi-user remote mode). */
  config: GatewayConfig | ((owner?: string) => GatewayConfig);
  /** One pool for everyone (HTTP mode), or one per signed-in user (remote mode, each with their own logins). */
  pool: UpstreamPool | ((owner?: string) => UpstreamPool);
  env?: NodeJS.ProcessEnv;
  /** Host headers we accept (DNS rebinding protection). A function because the port is known only after listen. */
  allowedHosts: () => string[];
  /**
   * A config that can change while running (remote mode's accounts page), or one per user. With a
   * function, the caller tells this handler about changes with `toolsChanged(owner)`.
   */
  live?: LiveConfig | ((owner?: string) => LiveConfig);
}

/**
 * The MCP part of HTTP and remote mode: one gateway per MCP session, each with its own active
 * accounts, sharing an upstream pool (one per user in remote mode).
 */
export function createSessionHandler(options: SessionHandlerOptions) {
  const sessions = new Map<string, Session>();
  const liveFor = (owner?: string) => (typeof options.live === "function" ? options.live(owner) : options.live);
  const configFor = (owner?: string) => (typeof options.config === "function" ? options.config(owner) : options.config);

  /** Tell open sessions to fetch their tool list again: all of them, or only one user's. */
  async function toolsChanged(owner?: string) {
    const targets = [...sessions.values()].filter((s) => owner === undefined || s.owner === owner);
    await Promise.allSettled(targets.map((s) => s.notifyToolsChanged?.()));
  }
  // One shared live config: every session follows it.
  if (options.live && typeof options.live !== "function") options.live.onChange(() => toolsChanged());

  function reply(res: ServerResponse, status: number, error: string) {
    res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify({ error }));
  }

  async function handle(req: IncomingMessage, res: ServerResponse, body: unknown, owner?: string) {
    const sessionId = req.headers["mcp-session-id"];
    const existing = typeof sessionId === "string" ? sessions.get(sessionId) : undefined;
    if (existing) {
      if (existing.owner !== owner) {
        // Same answer as an unknown session, so nobody learns which session ids exist.
        reply(res, 404, "unknown session");
        return;
      }
      await existing.transport.handleRequest(req, res, body);
      return;
    }

    // No session yet: only an initialize request may start one.
    if (typeof sessionId === "string") return reply(res, 404, "unknown session");
    if (!isInitializeRequest(body)) return reply(res, 400, "start with initialize");

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) =>
        void sessions.set(id, { transport, owner, notifyToolsChanged: () => gateway.sendToolListChanged() }),
      enableDnsRebindingProtection: true,
      allowedHosts: options.allowedHosts(),
    });
    // A fresh account store per session: same accounts, its own active ones.
    const config = configFor(owner);
    const live = liveFor(owner);
    const gateway = createGateway({
      config,
      store: buildAccountStore(config, options.env),
      pool: typeof options.pool === "function" ? options.pool(owner) : options.pool,
      live: live && {
        version: () => live.version,
        buildStore: () => buildAccountStore(live.config, options.env),
        renamesSince: (version) => live.renamesSince(version),
      },
    });
    transport.onclose = () => {
      if (transport.sessionId) sessions.delete(transport.sessionId);
      void gateway.close();
    };
    await gateway.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  async function closeAll() {
    for (const { transport } of [...sessions.values()]) await transport.close();
  }

  /** Close every session of one user (a removed person). */
  async function closeFor(owner: string) {
    for (const s of [...sessions.values()]) if (s.owner === owner) await s.transport.close();
  }

  return { sessions, handle, closeAll, closeFor, toolsChanged };
}
