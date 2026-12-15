import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { auth } from "@modelcontextprotocol/sdk/client/auth.js";
import { ConfigError, ownClientFor, type GatewayConfig } from "./config.js";
import { accountName } from "./config.js";
import { DEFAULT_LOGIN_PORT, GatewayOAuthProvider, prepareLogin, redirectUrlFor } from "./oauth.js";
import type { TokenStore } from "./tokenStore.js";

export interface LoginOptions {
  store: TokenStore;
  /** Local port for the browser to come back to. 0 picks a free one (tests). */
  port?: number;
  /** How to show the login page. Defaults to opening your browser. */
  openBrowser?: (url: URL) => void | Promise<void>;
  /** Give up after this long. */
  timeoutMs?: number;
  /** The tool's own OAuth client secret, when the accounts page saved one (remote mode). */
  clientSecret?: string;
}

/**
 * `mcp-gateway login <tool> <account>`:
 * 1. start a tiny local web server for the browser to come back to
 * 2. the SDK finds the upstream's auth server, registers us as a client, and builds a PKCE login URL
 * 3. open that URL in your browser; you pick the account and approve
 * 4. the browser comes back to 127.0.0.1 with a one-time code
 * 5. the SDK swaps the code (plus the PKCE verifier) for tokens, which we save
 */
export async function login(
  config: GatewayConfig,
  tool: string,
  account: string,
  options: LoginOptions,
): Promise<void> {
  const upstream = config.upstreams[tool];
  if (!upstream) throw new ConfigError(`No upstream "${tool}" in the config.`);
  if (upstream.auth !== "oauth" || !upstream.url) {
    throw new ConfigError(`"${tool}" isn't an OAuth HTTP upstream (auth: oauth with a url).`);
  }
  if (!upstream.accounts.map(accountName).includes(account)) {
    throw new ConfigError(
      `"${account}" isn't listed under upstreams.${tool}.accounts. Add it to the config first.`,
    );
  }

  const callback = await startCallbackServer(options.port ?? DEFAULT_LOGIN_PORT);
  const redirectUrl = redirectUrlFor(callback.port);

  const own = ownClientFor(upstream, options.clientSecret);
  prepareLogin(options.store, tool, account, redirectUrl, own);

  const provider = new GatewayOAuthProvider(tool, account, options.store, {
    redirectUrl,
    onRedirect: options.openBrowser ?? openInBrowser,
    authParams: own?.params,
  });

  try {
    const first = await auth(provider, { serverUrl: upstream.url, scope: own?.scope });
    if (first === "AUTHORIZED") return;

    const { code, state } = await withTimeout(callback.result, options.timeoutMs ?? 5 * 60_000);
    if (state !== provider.state()) throw new Error("Login failed: the state value didn't match.");

    const second = await auth(provider, { serverUrl: upstream.url, authorizationCode: code, scope: own?.scope });
    if (second !== "AUTHORIZED") throw new Error("Login failed: no tokens came back.");
  } finally {
    provider.invalidateCredentials("verifier");
    await callback.close();
  }
}

/** Remove saved tokens for one account. */
export function logout(store: TokenStore, tool: string, account: string): boolean {
  return store.delete(tool, account);
}

interface Callback {
  port: number;
  result: Promise<{ code: string; state: string | null }>;
  close: () => Promise<void>;
}

async function startCallbackServer(port: number): Promise<Callback> {
  let resolve!: (value: { code: string; state: string | null }) => void;
  let reject!: (err: Error) => void;
  const result = new Promise<{ code: string; state: string | null }>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  result.catch(() => {}); // handled by whoever awaits it

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/callback") {
      res.writeHead(404).end();
      return;
    }
    const error = url.searchParams.get("error");
    const code = url.searchParams.get("code");
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    if (error || !code) {
      res.end("<h1>Login failed</h1><p>You can close this tab and check the terminal.</p>");
      reject(new Error(`Login failed: ${error ?? "no code returned"}`));
    } else {
      res.end("<h1>Logged in</h1><p>You can close this tab.</p>");
      resolve({ code, state: url.searchParams.get("state") });
    }
  });

  await new Promise<void>((done, fail) => {
    server.once("error", (err: NodeJS.ErrnoException) =>
      fail(
        err.code === "EADDRINUSE"
          ? new Error(`Port ${port} is busy. Try again with --port <another number>.`)
          : err,
      ),
    );
    server.listen(port, "127.0.0.1", done);
  });

  return {
    port: (server.address() as AddressInfo).port,
    result,
    close: () => new Promise((done) => server.close(() => done())),
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([
    promise,
    new Promise<T>((_, fail) => {
      timer = setTimeout(() => fail(new Error("Login timed out. Run the command again.")), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** Open a URL in the default browser, and print it in case that doesn't work. */
function openInBrowser(url: URL): void {
  console.error(`\nOpening your browser to log in. If it doesn't open, visit:\n${url.href}\n`);
  const [cmd, args] =
    process.platform === "darwin"
      ? ["open", [url.href]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url.href]]
        : ["xdg-open", [url.href]];
  spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}
