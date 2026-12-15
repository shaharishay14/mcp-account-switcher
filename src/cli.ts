import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { accountName, buildAccountStore, loadConfigFile, parseConfig, type GatewayConfig } from "./config.js";
import { DEFAULT_HTTP_PORT, serveHttp } from "./http.js";
import { login, logout } from "./login.js";
import { OWNER } from "./authServer.js";
import { DEFAULT_REMOTE_PORT, remoteSettings, remoteState, serveRemote } from "./remote.js";
import { createGateway } from "./server.js";
import { openTokenStore } from "./secureStore.js";
import type { TokenStore } from "./tokenStore.js";

const USAGE = `Usage:
  mcp-gateway [serve]                 Run the gateway on stdio (what your agent starts)
  mcp-gateway serve --http [port]     Run one gateway for many agents on http://127.0.0.1:<port>/mcp
  mcp-gateway serve --remote [port]   Run as a custom connector (Claude Duet, claude.ai) with its own sign-in
  mcp-gateway login <tool> <account>  Log an OAuth account in through your browser
  mcp-gateway logout <tool> <account> Forget an account's saved tokens
  mcp-gateway accounts                Show configured accounts and who is logged in
  (add --remote to login, logout or accounts to use remote mode's encrypted per-user store)

Options:
  --config <path>  Config file (default: $GATEWAY_CONFIG, else the YAML in $GATEWAY_CONFIG_YAML, else ./gateway.config.yaml)
  --port <n>       Local port for the login callback (default: 33418)
  --http <port>    HTTP mode port (default: ${DEFAULT_HTTP_PORT}). Set GATEWAY_HTTP_TOKEN to require a bearer token.
  --remote <port>  Remote mode port (default: $PORT, else ${DEFAULT_REMOTE_PORT}). Needs GATEWAY_PUBLIC_URL (your https address).
                   Optional: GATEWAY_OWNER_PASSWORD (else pick one on /accounts with the setup code it prints) and
                   GATEWAY_SECRET (else one is made in $GATEWAY_HOME/remote/secret.key). In a container, set
                   GATEWAY_LISTEN_HOST=0.0.0.0 (and GATEWAY_TRUST_PROXY to the number of proxies in front, default 1).`;

interface Parsed {
  command: string;
  positional: string[];
  flags: Record<string, string>;
}

export function parseArgs(argv: string[]): Parsed {
  const positional: string[] = [];
  const flags: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "-h" || arg === "--help") flags.help = "true";
    else if (arg.startsWith("--")) {
      // A flag takes the next word as its value, unless the next word is another flag.
      const next = argv[i + 1];
      flags[arg.slice(2)] = next !== undefined && !next.startsWith("--") ? (i++, next) : "";
    }
    else positional.push(arg);
  }
  return { command: positional.shift() ?? "serve", positional, flags };
}

function configPath(flags: Record<string, string>): string | undefined {
  if (flags.config) return resolve(flags.config);
  if (process.env.GATEWAY_CONFIG) return resolve(process.env.GATEWAY_CONFIG);
  const local = resolve("gateway.config.yaml");
  return existsSync(local) ? local : undefined;
}

/**
 * The config: --config, else $GATEWAY_CONFIG, else the YAML text in $GATEWAY_CONFIG_YAML (handy on a host
 * where you can set variables but not add files), else ./gateway.config.yaml, else no upstreams.
 */
export function readConfig(
  flags: Record<string, string>,
  env: NodeJS.ProcessEnv = process.env,
): { path?: string; config: GatewayConfig } {
  if (!flags.config && !env.GATEWAY_CONFIG && env.GATEWAY_CONFIG_YAML?.trim()) {
    return { path: "$GATEWAY_CONFIG_YAML", config: parseConfig(env.GATEWAY_CONFIG_YAML) };
  }
  const path = configPath(flags);
  return { path, config: path ? loadConfigFile(path) : { upstreams: {} } };
}

/** With --remote, the tools and accounts saved from the accounts page win over the config file. */
function configFor(flags: Record<string, string>): GatewayConfig {
  const { config } = readConfig(flags);
  return "remote" in flags ? (remoteState(process.env).config.load() ?? config) : config;
}

/** Where login/logout/accounts read and write: the local secure store, or remote mode's store for the owner. */
function tokenStoreFor(flags: Record<string, string>): TokenStore {
  return "remote" in flags ? remoteState(process.env).tokensFor(OWNER) : openTokenStore();
}

/** One line per account: tool, account, auth type, active, logged in. */
export function formatAccounts(config: GatewayConfig, tokens: TokenStore): string {
  const store = buildAccountStore(config, new Proxy({}, { get: () => "" }));
  const lines: string[] = [];
  for (const [tool, upstream] of Object.entries(config.upstreams)) {
    for (const account of upstream.accounts.map(accountName)) {
      const active = store.getActive(tool) === account ? " (active)" : "";
      const status =
        upstream.auth === "oauth"
          ? tokens.get(tool, account)?.tokens
            ? "logged in"
            : "not logged in"
          : upstream.auth;
      lines.push(`${tool}/${account}${active}: ${status}`);
    }
  }
  return lines.length ? lines.join("\n") : "No upstreams configured.";
}

export async function main(argv: string[]): Promise<void> {
  const { command, positional, flags } = parseArgs(argv);
  if (flags.help) {
    console.log(USAGE);
    return;
  }

  switch (command) {
    case "serve": {
      // Logs go to stderr so they never mix with MCP messages on stdout.
      const { path, config } = readConfig(flags);
      if ("remote" in flags) {
        const settings = remoteSettings(process.env, (line) => console.error(line)); // fails early, before anything listens
        const remote = await serveRemote({
          config,
          ...settings,
          // Hosts like Render pick the port and pass it in $PORT.
          port: Number(flags.remote || process.env.PORT || DEFAULT_REMOTE_PORT),
        });
        console.error(
          `mcp-account-switcher remote gateway listening on ${settings.host} (${path ?? "no config"}). Add ${remote.url} as a custom connector.`,
        );
        if (remote.setupCode) {
          console.error(
            `First run: open ${remote.publicUrl}/accounts and pick your owner password with this one-time setup code: ${remote.setupCode}`,
          );
        }
        return;
      }
      if ("http" in flags) {
        const http = await serveHttp({
          config,
          port: flags.http ? Number(flags.http) : DEFAULT_HTTP_PORT,
          token: process.env.GATEWAY_HTTP_TOKEN || undefined,
        });
        console.error(`mcp-account-switcher gateway on ${http.url} (${path ?? "no config"}); each connection has its own active accounts`);
        return;
      }
      const server = createGateway({ config, store: buildAccountStore(config) });
      await server.connect(new StdioServerTransport());
      const tools = Object.keys(config.upstreams);
      console.error(
        `mcp-account-switcher gateway running on stdio (${path ?? "no config"}; upstreams: ${tools.join(", ") || "none"})`,
      );
      return;
    }
    case "login": {
      const [tool, account] = positional;
      if (!tool || !account) throw new Error(`login needs <tool> <account>.\n\n${USAGE}`);
      await login(configFor(flags), tool, account, {
        store: tokenStoreFor(flags),
        clientSecret: "remote" in flags ? remoteState(process.env).clients.get(tool) : undefined,
        port: flags.port ? Number(flags.port) : undefined,
      });
      console.log(`Logged in ${tool}/${account}.`);
      return;
    }
    case "logout": {
      const [tool, account] = positional;
      if (!tool || !account) throw new Error(`logout needs <tool> <account>.\n\n${USAGE}`);
      const removed = logout(tokenStoreFor(flags), tool, account);
      console.log(removed ? `Logged out ${tool}/${account}.` : `${tool}/${account} wasn't logged in.`);
      return;
    }
    case "accounts": {
      console.log(formatAccounts(configFor(flags), tokenStoreFor(flags)));
      return;
    }
    default:
      throw new Error(`Unknown command "${command}".\n\n${USAGE}`);
  }
}
