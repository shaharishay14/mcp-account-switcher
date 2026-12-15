import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { AccountError, type Credentials } from "./accounts.js";
import type { UpstreamConfig } from "./config.js";
import { expandEnv } from "./config.js";
import { GatewayOAuthProvider } from "./oauth.js";
import type { TokenStore } from "./tokenStore.js";
import { SERVER_NAME, SERVER_VERSION } from "./version.js";
import { addSecret } from "./redact.js";

/** Opens a transport to one upstream server, as one account. Swappable in tests. */
export type Connector = (
  tool: string,
  account: string,
  upstream: UpstreamConfig,
  credentials: Credentials,
) => Transport | Promise<Transport>;

/**
 * The real connector: HTTP with auth headers or OAuth tokens, or a stdio process
 * with per-account env vars. OAuth tokens come from `tokens` and refresh by themselves.
 */
export function createDefaultConnector(tokens: TokenStore): Connector {
  return (tool, account, upstream, credentials) => {
    // Remember every secret value so it can be taken out of any log or error message.
    if (credentials.type === "header") Object.values(credentials.headers).forEach(addSecret);
    if (credentials.type === "env") Object.values(credentials.env).forEach(addSecret);
    if (upstream.url) {
      if (credentials.type === "oauth") {
        if (!tokens.get(tool, account)?.tokens) {
          throw new AccountError(
            `Account "${account}" for "${tool}" is not logged in yet. Run: mcp-gateway login ${tool} ${account}`,
          );
        }
        return new StreamableHTTPClientTransport(new URL(upstream.url), {
          authProvider: new GatewayOAuthProvider(tool, account, tokens),
        });
      }
      const headers = credentials.type === "header" ? credentials.headers : {};
      return new StreamableHTTPClientTransport(new URL(upstream.url), { requestInit: { headers } });
    }
    return new StdioClientTransport({
      command: upstream.command as string,
      args: upstream.args,
      env: {
        ...getDefaultEnvironment(),
        ...expandEnv(upstream.env),
        ...(credentials.type === "env" ? credentials.env : {}),
      },
      stderr: "ignore",
    });
  };
}

/**
 * Upstream clients, one per (tool, account), opened lazily on first use and then reused.
 */
export class UpstreamPool {
  private readonly clients = new Map<string, Promise<Client>>();

  constructor(
    private readonly upstreams: Record<string, UpstreamConfig>,
    private readonly connector: Connector,
  ) {}

  /** The client for this tool and account, connecting the first time it's asked for. */
  getClient(tool: string, account: string, credentials: Credentials): Promise<Client> {
    const key = `${tool}/${account}`;
    let client = this.clients.get(key);
    if (!client) {
      client = this.open(tool, account, credentials);
      this.clients.set(key, client);
      // A failed connection isn't cached, so the next call tries again.
      client.catch(() => this.clients.delete(key));
    }
    return client;
  }

  /** How many upstream connections are open or opening. */
  get size(): number {
    return this.clients.size;
  }

  /** Close and forget one account's connection, so the next call reconnects with its new login. */
  async drop(tool: string, account: string): Promise<void> {
    const key = `${tool}/${account}`;
    const client = this.clients.get(key);
    this.clients.delete(key);
    await client?.then((c) => c.close()).catch(() => {});
  }

  /** Close and forget every connection of one tool (its URL changed or it was removed). */
  async dropTool(tool: string): Promise<void> {
    const keys = [...this.clients.keys()].filter((k) => k.startsWith(`${tool}/`));
    await Promise.all(keys.map((k) => this.drop(tool, k.slice(tool.length + 1))));
  }

  async closeAll(): Promise<void> {
    const all = [...this.clients.values()];
    this.clients.clear();
    await Promise.allSettled(all.map(async (c) => (await c).close()));
  }

  private async open(tool: string, account: string, credentials: Credentials): Promise<Client> {
    const upstream = this.upstreams[tool];
    if (!upstream) throw new AccountError(`No upstream configured for "${tool}".`);
    const transport = await this.connector(tool, account, upstream, credentials);
    const client = new Client({ name: SERVER_NAME, version: SERVER_VERSION });
    await client.connect(transport);
    return client;
  }
}
