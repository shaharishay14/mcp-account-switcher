import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { rateLimit } from "express-rate-limit";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import { getOAuthProtectedResourceMetadataUrl, mcpAuthRouter } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { accountsPage, type People, type Workspace } from "./accountsPage.js";
import { GatewayAuthProvider, MIN_PASSWORD_LENGTH, OWNER, sendLoginPage } from "./authServer.js";
import { buildAccountStore, type GatewayConfig } from "./config.js";
import { LiveConfig } from "./liveConfig.js";
import { createSessionHandler } from "./mcpSessions.js";
import { memoryClientSecrets, type ClientSecrets } from "./oauth.js";
import { safeMessage } from "./redact.js";
import { OwnerPassword, secretFromFile } from "./owner.js";
import { MIN_SECRET_LENGTH, RemoteState } from "./remoteState.js";
import { openTokenStore } from "./secureStore.js";
import { join } from "node:path";
import { gatewayHome, type TokenStore } from "./tokenStore.js";
import { createDefaultConnector, UpstreamPool, type Connector } from "./upstreams.js";
import { DEFAULT_MAX_USERS, multiUserSettings, UserStore, type UserListStore, type UserRecord } from "./users.js";

export const DEFAULT_REMOTE_PORT = 33420;

export interface RemoteOptions {
  config: GatewayConfig;
  /** The address people and apps use, e.g. https://gateway.example.com. Defaults to http://127.0.0.1:<port> (tests). */
  publicUrl?: string;
  /**
   * The password the owner types on the sign-in page. Leave it out to pick one on first visit to
   * /accounts with the one-time setup code (`setupCode` in the result); with `state` it is saved.
   */
  ownerPassword?: string;
  /** 0 picks a free port (tests). */
  port?: number;
  /** Address to listen on. 127.0.0.1 by default; 0.0.0.0 inside a container, where a proxy or tunnel sits in front. */
  host?: string;
  /**
   * Which proxies to believe about the visitor's address (X-Forwarded-For), for the sign-in rate limit.
   * Defaults to "loopback" on 127.0.0.1, and 1 (the one proxy or tunnel in front) on any other address.
   */
  trustProxy?: string | number | boolean;
  /**
   * Where sign-ins and each user's upstream logins are saved (encrypted). Without it, sign-ins live in
   * memory and upstream logins come from `tokens` or the local store (tests, or a quick try).
   */
  state?: RemoteState;
  /** One store for every user. Only used without `state`. */
  tokens?: TokenStore;
  connector?: Connector;
  env?: NodeJS.ProcessEnv;
  /**
   * Multi-user mode (M9, GATEWAY_MULTI_USER): sign-in asks for a name and password, and each token
   * belongs to that user. Off by default: password-only sign-in, as before.
   */
  multiUser?: boolean;
  /** Most people on a multi-user gateway (GATEWAY_MAX_USERS). */
  maxUsers?: number;
  /** Tries per 15 minutes per address on the sign-in form. */
  loginAttempts?: number;
  now?: () => number;
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1"]);

/** GATEWAY_LISTEN_HOST and GATEWAY_TRUST_PROXY, for running in a container behind a proxy or tunnel. */
export function listenSettings(env: NodeJS.ProcessEnv): { host: string; trustProxy: string | number | boolean } {
  const host = env.GATEWAY_LISTEN_HOST?.trim() || "127.0.0.1";
  const raw = env.GATEWAY_TRUST_PROXY?.trim();
  let trustProxy: string | number | boolean = LOOPBACK.has(host) ? "loopback" : 1;
  if (raw) {
    if (raw === "true" || raw === "false") trustProxy = raw === "true";
    else if (/^\d+$/.test(raw)) trustProxy = Number(raw);
    else trustProxy = raw; // e.g. "loopback", "10.0.0.0/8"
  }
  return { host, trustProxy };
}

/**
 * Checks GATEWAY_PUBLIC_URL before anything starts. GATEWAY_OWNER_PASSWORD and GATEWAY_SECRET are
 * optional: without them the owner picks a password on the accounts page, and a secret is made
 * and kept in <home>/remote/secret.key.
 */
export function remoteSettings(
  env: NodeJS.ProcessEnv,
  log: (line: string) => void = () => {},
): {
  publicUrl: string;
  ownerPassword?: string;
  state: RemoteState;
  host: string;
  trustProxy: string | number | boolean;
  multiUser: boolean;
  maxUsers: number;
} {
  const publicUrl = env.GATEWAY_PUBLIC_URL?.trim();
  const ownerPassword = env.GATEWAY_OWNER_PASSWORD ?? "";
  if (!publicUrl) {
    throw new Error("Remote mode needs GATEWAY_PUBLIC_URL, the https address apps use to reach this gateway.");
  }
  let url: URL;
  try {
    url = new URL(publicUrl);
  } catch {
    throw new Error(`GATEWAY_PUBLIC_URL isn't a valid URL: ${publicUrl}`);
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !local) throw new Error("GATEWAY_PUBLIC_URL must start with https://");
  if (url.pathname !== "/" || url.search || url.hash) {
    throw new Error("GATEWAY_PUBLIC_URL must be just the address, like https://gateway.example.com (no path).");
  }
  if (ownerPassword && ownerPassword.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`GATEWAY_OWNER_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters (or leave it out and pick one on the accounts page).`);
  }
  const users = multiUserSettings(env); // read now so a bad value stops the start
  return { publicUrl: url.origin, ownerPassword: ownerPassword || undefined, state: remoteState(env, log), ...listenSettings(env), ...users };
}

/**
 * The encrypted remote-mode state. The key is GATEWAY_SECRET, or a secret made on first start and
 * kept in <home>/remote/secret.key. Lose the key and you sign in to everything again.
 */
export function remoteState(env: NodeJS.ProcessEnv, log: (line: string) => void = () => {}): RemoteState {
  const dir = join(gatewayHome(env), "remote");
  let secret = env.GATEWAY_SECRET ?? "";
  if (!secret) {
    const file = join(dir, "secret.key");
    const made = secretFromFile(file);
    secret = made.secret;
    if (made.created) log(`Made an encryption key for saved logins in ${file}. Back it up: without it they can't be read.`);
  }
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `Remote mode needs GATEWAY_SECRET, at least ${MIN_SECRET_LENGTH} characters, to encrypt what it saves. ` +
        "Make one with: openssl rand -base64 32",
    );
  }
  return new RemoteState(secret, dir);
}

/**
 * Remote mode: the gateway as a custom connector for Claude Duet, claude.ai or any MCP client
 * that speaks OAuth.
 * - It is its own OAuth server: apps register themselves, send the owner to a sign-in page,
 *   and get a token (PKCE, refresh, revoke).
 * - /mcp answers only requests that carry one of those tokens.
 * - It listens on 127.0.0.1 unless told otherwise (a container uses 0.0.0.0). A tunnel or proxy
 *   forwards the public https address to it.
 */
export async function serveRemote(options: RemoteOptions) {
  const state = options.state;
  const multiUser = Boolean(options.multiUser);
  // One upstream pool per signed-in user, so each one's calls use only their own logins.
  const sharedTokens = state ? undefined : (options.tokens ?? openTokenStore());
  const pools = new Map<string, UpstreamPool>();
  const tokensFor = (user: string) => (state ? state.tokensFor(user) : (sharedTokens as TokenStore));

  // Each user's own tools, accounts and OAuth client secrets (M9c). The owner's are today's files and
  // start from the config file; with saved state, the saved copy wins after the first start. With
  // multi-user mode off, everyone is the owner, exactly as before.
  const workspaces = new Map<string, Workspace>();
  const workspaceFor = (user = ""): Workspace => {
    const id = multiUser && user ? user : OWNER;
    let ws = workspaces.get(id);
    if (!ws) {
      const saved = state?.workspaceFor(id);
      const initial = id === OWNER ? options.config : { upstreams: {} }; // new people start with no tools
      const live = new LiveConfig(initial, saved?.config);
      ws = { config: live.config, live, clientSecrets: saved?.clients ?? memoryClientSecrets() };
      workspaces.set(id, ws);
      watchConfig(id, ws);
    }
    return ws;
  };
  // Keyed by the token's user; uses that user's tools (the owner's for everyone when multi-user is off).
  const poolFor = (user = "") => {
    let pool = pools.get(user);
    if (!pool) {
      pool = new UpstreamPool(workspaceFor(user).config.upstreams, options.connector ?? createDefaultConnector(tokensFor(user || OWNER)));
      pools.set(user, pool);
    }
    return pool;
  };
  let port = options.port ?? DEFAULT_REMOTE_PORT;
  const host = options.host ?? "127.0.0.1";
  // The routes need the final address, which a test's port 0 only gives after listen.
  const ready: { app?: express.Express } = {};
  const http: HttpServer = createServer((req, res) => {
    if (ready.app) ready.app(req, res);
    else res.writeHead(503).end();
  });
  await new Promise<void>((done, fail) => {
    http.once("error", fail);
    http.listen(port, host, () => done());
  });
  port = (http.address() as AddressInfo).port;

  const publicUrl = new URL(options.publicUrl ?? `http://127.0.0.1:${port}`);
  const mcpUrl = new URL("/mcp", publicUrl);
  const owner = new OwnerPassword(options.ownerPassword, state?.owner);
  // Multi-user mode: the user list (users.enc), with the owner's record copied from the owner password.
  const users = options.multiUser
    ? new UserStore(state?.userList ?? memoryUserList(), { maxUsers: options.maxUsers ?? DEFAULT_MAX_USERS, now: options.now })
    : undefined;
  users?.syncOwner(owner.savedHash());
  const provider = new GatewayAuthProvider({
    resource: mcpUrl,
    ownerPassword: owner,
    users: users && { check: (name, password) => users.check(name, password), exists: (id) => Boolean(users.get(id)) },
    state: state?.auth,
    now: options.now,
  });
  // Keep connections and saved logins in step with one user's config: only that user's pools and
  // logins change (before M9c this always used the owner's).
  const poolsOf = (user: string) => [...pools.entries()].filter(([id]) => (multiUser ? id === user : true)).map(([, p]) => p);
  function watchConfig(user: string, ws: Workspace) {
    ws.live?.onChange(async (change) => {
      const tokens = () => tokensFor(user); // opened only when needed
      if (change.kind === "tool-removed") {
        ws.clientSecrets?.delete(change.tool);
        await Promise.all(poolsOf(user).map((p) => p.dropTool(change.tool)));
        for (const account of change.accounts) tokens().delete(change.tool, account);
      } else if (change.kind === "account-removed") {
        await Promise.all(poolsOf(user).map((p) => p.drop(change.tool, change.account)));
        tokens().delete(change.tool, change.account);
      } else if (change.kind === "account-renamed") {
        // Close the old connection and move the saved login to the new name.
        await Promise.all(poolsOf(user).map((p) => p.drop(change.tool, change.from)));
        const saved = tokens().get(change.tool, change.from);
        if (saved) {
          tokens().set(change.tool, change.to, saved);
          tokens().delete(change.tool, change.from);
        }
      }
      // Tell this user's open sessions (everyone's, with multi-user mode off) to fetch their tools again.
      await handler.toolsChanged(multiUser ? user : undefined);
    });
  }
  const owners = workspaceFor(OWNER); // load the owner's config now, so a bad saved config stops the start

  const handler = createSessionHandler({
    config: (user) => workspaceFor(user).config,
    live: (user) => workspaceFor(user).live as LiveConfig,
    pool: poolFor,
    env: options.env,
    allowedHosts: () => [publicUrl.host, `127.0.0.1:${port}`, `localhost:${port}`],
  });

  /** Removes a person: their tokens, open sessions, upstream connections and saved files all go. */
  async function removePerson(id: string): Promise<void> {
    if (!users || id === OWNER) throw new Error("The owner can't be removed.");
    if (!users.remove(id)) throw new Error("That person isn't on this gateway.");
    provider.revokeUser(id);
    await handler.closeFor(id);
    await pools.get(id)?.closeAll();
    pools.delete(id);
    workspaces.delete(id);
    state?.removeUser(id);
    console.error(`Removed user ${id}.`); // the id only, never the name
  }
  const peopleFor = (list: UserStore): People => ({
    list: () => list.list(),
    add: (name) => list.add(name),
    reinvite: (id) => list.reinvite(id),
    remove: removePerson,
    acceptInvite: (name, code, password, repeat) => list.acceptInvite(name, code, password, repeat),
  });

  const app = express();
  app.disable("x-powered-by");
  // Behind a tunnel or proxy, take the visitor's address from X-Forwarded-For (for rate limits).
  app.set("trust proxy", options.trustProxy ?? (LOOPBACK.has(host) ? "loopback" : 1));

  // For Docker and hosting health checks. Says nothing about accounts.
  app.get("/healthz", (_req, res) => {
    res.type("text/plain").set("Cache-Control", "no-store").send("ok");
  });

  // Discovery, dynamic client registration, /authorize, /token and /revoke.
  app.use(
    mcpAuthRouter({
      provider,
      issuerUrl: publicUrl,
      resourceServerUrl: mcpUrl,
      resourceName: "MCP Account Switcher",
    }),
  );

  // The sign-in form posts here.
  app.post(
    "/login",
    rateLimit({ windowMs: 15 * 60_000, limit: options.loginAttempts ?? 10, standardHeaders: true, legacyHeaders: false }),
    express.urlencoded({ extended: false, limit: "4kb" }),
    (req, res) => {
      const id = typeof req.body?.request === "string" ? req.body.request : "";
      const password = typeof req.body?.password === "string" ? req.body.password : "";
      const name = typeof req.body?.name === "string" ? req.body.name : "";
      const pending = provider.pendingRequest(id);
      const result = provider.completeLogin(id, name, password);
      if ("redirect" in result) {
        res.redirect(302, result.redirect);
      } else if (pending && provider.pendingRequest(id)) {
        sendLoginPage(res, { id, client: pending.client, redirectUri: pending.params.redirectUri, action: "/login", error: result.error, askName: provider.multiUser }, 401);
      } else {
        res.status(400).type("text/plain").set("Cache-Control", "no-store").send(result.error);
      }
    },
  );

  // The accounts page: sign in with the owner password, then log upstream accounts in or remove them.
  app.use(
    "/accounts",
    accountsPage({
      config: owners.config,
      live: owners.live,
      workspace: workspaceFor,
      publicUrl,
      checkPassword: (password) => provider.checkPassword(password),
      ...(users ? { signIn: (name: string, password: string) => provider.signIn(name, password) } : {}),
      setup: {
        needed: () => !owner.isSet(),
        run: (code, password, repeat) => {
          const error = owner.setup(code, password, repeat);
          if (!error) users?.syncOwner(owner.savedHash()); // the owner can now sign in as "owner"
          return error;
        },
      },
      mcpUrl: mcpUrl.href,
      testAccount: async (user, tool, account) => {
        const { credentials } = buildAccountStore(workspaceFor(user).config, options.env).getCredentials(tool, account);
        const started = performance.now();
        const client = await poolFor(user).getClient(tool, account, credentials);
        const { tools } = await client.listTools();
        return { tools: tools.length, ms: Math.round(performance.now() - started) };
      },
      user: OWNER,
      tokensFor,
      clientSecrets: owners.clientSecrets,
      ...(users ? { people: peopleFor(users) } : {}),
      onChange: (user, tool, account) => pools.get(user)?.drop(tool, account),
      loginAttempts: options.loginAttempts,
      now: options.now,
    }),
  );

  app.get("/", (_req, res) => {
    res
      .type("text/plain")
      .send(`MCP Account Switcher. Add ${mcpUrl.href} as a custom connector. Manage accounts at ${new URL("/accounts", publicUrl).href}`);
  });

  // The MCP endpoint, behind a token from our own OAuth server.
  app.all(
    "/mcp",
    requireBearerAuth({
      verifier: provider,
      resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl),
      expectedResource: mcpUrl,
    }),
    express.json({ limit: "4mb" }),
    async (req, res) => {
      try {
        const subject = String(req.auth?.extra?.subject ?? "");
        await handler.handle(req, res, req.method === "POST" ? req.body : undefined, subject);
      } catch (err) {
        console.error(`Remote request failed: ${safeMessage(err)}`);
        if (!res.headersSent) res.status(500).end();
      }
    },
  );

  ready.app = app;
  return {
    url: mcpUrl.href,
    publicUrl: publicUrl.origin,
    provider,
    sessions: handler.sessions,
    pools,
    /** The owner's live config (everyone's with multi-user mode off). */
    live: owners.live as LiveConfig,
    clientSecrets: owners.clientSecrets as ClientSecrets,
    /** One user's tools, accounts and client secrets (multi-user mode; the owner's when off). */
    workspaceFor,
    /** The user list in multi-user mode, else undefined. */
    users,
    removePerson,
    /** Printed at start while no owner password is set; needed once on /accounts to pick one. */
    setupCode: owner.isSet() ? undefined : owner.setupCode,
    close: async () => {
      await handler.closeAll();
      await Promise.all([...pools.values()].map((p) => p.closeAll()));
      http.closeAllConnections();
      await new Promise<void>((done) => http.close(() => done()));
    },
  };
}

/** A user list that lives in memory only (no saved state: tests, or a quick try). */
function memoryUserList(): UserListStore {
  let saved: UserRecord[] | undefined;
  return { load: () => saved && structuredClone(saved), save: (list) => void (saved = structuredClone(list)) };
}
