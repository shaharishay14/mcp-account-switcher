import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import { AccountStore } from "./accounts.js";
import type { GatewayConfig } from "./config.js";
import { metaTools } from "./metaTools.js";
import { proxiedTools } from "./proxy.js";
import { toolError, type GatewayTool } from "./tools.js";
import { safeMessage } from "./redact.js";
import { openTokenStore } from "./secureStore.js";
import type { TokenStore } from "./tokenStore.js";
import { createDefaultConnector, UpstreamPool, type Connector } from "./upstreams.js";
import { SERVER_NAME, SERVER_VERSION } from "./version.js";


export interface GatewayOptions {
  /** Accounts and which one is active. Defaults to an empty store. */
  store?: AccountStore;
  /** Upstream servers, from gateway.config.yaml. */
  config?: GatewayConfig;
  /** Where OAuth tokens are saved. Defaults to the OS keychain (or the encrypted file). */
  tokens?: TokenStore;
  /** How to open upstream connections. Tests swap in mock servers. */
  connector?: Connector;
  /**
   * Upstream connections shared with other sessions (HTTP mode). Each session still has its own
   * active accounts; only the connections are shared. A shared pool is not closed with the session.
   */
  pool?: UpstreamPool;
  /**
   * A config that can change while the gateway runs (the accounts page). When its version moves,
   * the next request reloads the accounts (keeping active ones that still exist) and the tool list.
   */
  live?: {
    version: () => number;
    buildStore: () => AccountStore;
    /** Account renames after a config version, so the active account follows its new name. */
    renamesSince?: (version: number) => Array<{ tool: string; from: string; to: string }>;
  };
}

const hello: GatewayTool = {
  name: "hello",
  description: "Say hello. Used to check that the gateway is reachable.",
  inputSchema: {
    type: "object",
    properties: { name: { type: "string", description: "Who to greet" } },
  },
  annotations: { readOnlyHint: true },
  handler: async (args) => {
    const name = typeof args.name === "string" ? args.name : "world";
    return { content: [{ type: "text", text: `Hello, ${name}! The gateway is up.` }] };
  },
};

/**
 * Build the gateway's MCP server.
 * - "hello": a health check (M0).
 * - accounts_list / accounts_current / accounts_switch: see and change accounts (M2).
 * - <tool>__<name>: every upstream tool, routed to the right account (M3).
 *
 * Upstream tool lists are fetched the first time an agent asks, not at startup,
 * so a slow or broken upstream never stops the gateway from starting.
 */
export function createGateway(options: GatewayOptions = {}): Server & { pool: UpstreamPool } {
  const store = options.store ?? new AccountStore();
  const upstreams = options.config?.upstreams ?? {};
  const ownsPool = !options.pool;
  const pool =
    options.pool ??
    new UpstreamPool(upstreams, options.connector ?? createDefaultConnector(options.tokens ?? openTokenStore()));
  const local = [hello, ...metaTools(store)];
  const loaded = new Map<string, GatewayTool[]>();
  const loadErrors = new Map<string, string>();
  let seenVersion = options.live?.version();

  async function allTools(): Promise<GatewayTool[]> {
    if (options.live && options.live.version() !== seenVersion) {
      const renames = options.live.renamesSince?.(seenVersion ?? 0) ?? [];
      seenVersion = options.live.version();
      store.syncFrom(options.live.buildStore(), renames);
      loaded.clear();
      loadErrors.clear();
    }
    for (const tool of Object.keys(upstreams)) {
      if (loaded.has(tool)) continue;
      try {
        loaded.set(tool, await proxiedTools(tool, store, pool, upstreams[tool]));
        loadErrors.delete(tool);
      } catch (err) {
        // Skip this upstream for now; the next tools/list tries again.
        const message = safeMessage(err);
        loadErrors.set(tool, message);
        console.error(`Could not load tools from "${tool}": ${message}`);
      }
    }
    return [...local, ...[...loaded.values()].flat()];
  }

  const server = new Server(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { capabilities: { tools: { listChanged: true } } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: (await allTools()).map(({ name, description, inputSchema, annotations, title, outputSchema }) => ({
      name,
      description,
      inputSchema,
      ...(annotations && { annotations }),
      ...(title !== undefined && { title }),
      ...(outputSchema && { outputSchema }),
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
    const name = request.params.name;
    const tool = (await allTools()).find((t) => t.name === name);
    if (!tool) {
      // If the name belongs to an upstream we couldn't reach, say why instead of "unknown".
      const upstream = [...loadErrors.keys()].find((u) => name.startsWith(`${u}__`));
      if (upstream) return toolError(`Can't reach "${upstream}": ${loadErrors.get(upstream)}`);
      return toolError(`Unknown tool "${name}".`);
    }
    return tool.handler(request.params.arguments ?? {});
  });

  const originalClose = server.close.bind(server);
  server.close = async () => {
    if (ownsPool) await pool.closeAll();
    await originalClose();
  };

  return Object.assign(server, { pool });
}
