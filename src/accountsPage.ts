import { FAVICON } from "./favicon.js";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import express, { type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { auth } from "@modelcontextprotocol/sdk/client/auth.js";
import { escapeHtml } from "./authServer.js";
import { accountName, ConfigError, ownClientFor, type GatewayConfig, type UpstreamConfig } from "./config.js";
import { PAGE_AUTH, type LiveConfig, type PageAuth } from "./liveConfig.js";
import { GatewayOAuthProvider, prepareLogin, type ClientSecrets } from "./oauth.js";
import { clientSteps, findPreset, PRESETS, shopifyAccountEnv, storePresetFor, storeSteps, type StoreFields } from "./presets.js";
import { LOGOS, logoFor, logoSvg } from "./logos.js";
import { safeMessage } from "./redact.js";
import type { TokenStore } from "./tokenStore.js";
import type { UserView } from "./users.js";

const MINUTE = 60_000;
const PAGE_SESSION_TTL = 12 * 60 * MINUTE;
const UPSTREAM_LOGIN_TTL = 10 * MINUTE;
const MAX_SESSIONS = 100;
const MAX_FLOWS = 100;
const COOKIE = "gw_accounts";
const PATH = "/accounts";

export interface AccountsPageOptions {
  config: GatewayConfig;
  /** When given, the page can also add and remove tools and accounts (M8a). Its `config` must be `config`. */
  live?: LiveConfig;
  /** The gateway's public address. The upstream sends the browser back to <publicUrl>/accounts/callback. */
  publicUrl: URL;
  /** Checks the owner password. Used when `signIn` is left out. */
  checkPassword: (password: string) => boolean;
  /**
   * Multi-user mode (M9b): who signs in with this name and password. The answer's subject becomes the
   * page session's user. Without it, the page asks for the owner password only and signs in `user`.
   */
  signIn?: (name: string, password: string) => { subject: string } | { error: string };
  /** First run (M8d): while no owner password is set, the page asks for the setup code and a new one. */
  setup?: { needed(): boolean; run(code: string, password: string, repeat: string): string | undefined };
  /** The address apps connect to, shown in the "Connect your apps" box. */
  mcpUrl?: string;
  /** "Test" next to an account (M8e): connect as it and list the upstream's tools. */
  testAccount?: (user: string, tool: string, account: string) => Promise<{ tools: number; ms: number }>;
  /** Who signs in on this page when `signIn` is left out, and after first-run setup (the owner). */
  user: string;
  /** Where that user's upstream logins are saved (the encrypted per-user file in remote mode). */
  tokensFor: (user: string) => TokenStore;
  /** Secrets of your own OAuth clients (Gmail, GitHub...), by tool. Needed to add those presets. */
  clientSecrets?: ClientSecrets;
  /**
   * Multi-user mode (M9c): each user's own tools, accounts and OAuth client secrets. Without it,
   * everyone on the page shares `config`, `live` and `clientSecrets`.
   */
  workspace?: (user: string) => Workspace;
  /** Multi-user mode (M9d): the owner's People section, and the "I have an invite" form. */
  people?: People;
  /** Called after an account logs in or is removed, so an open upstream connection is replaced. */
  onChange?: (user: string, tool: string, account: string) => void | Promise<void>;
  /** Sign-in tries per 15 minutes per address. */
  loginAttempts?: number;
  now?: () => number;
}

/** One user's tools and accounts on the page. */
export interface Workspace {
  config: GatewayConfig;
  live?: LiveConfig;
  clientSecrets?: ClientSecrets;
}

/** What the owner can do with people (multi-user mode). */
export interface People {
  list(): UserView[];
  /** Adds a person; returns their one-time invite code. Throws with a message people can read. */
  add(name: string): { user: UserView; code: string };
  /** A new invite for someone (forgot password). Their old password stops working. */
  reinvite(id: string): string;
  /** Removes a person: their tokens, connections and saved files go too. */
  remove(id: string): Promise<void>;
  /** The person picks a password with their invite. An error message, or undefined when done. */
  acceptInvite(name: string, code: string, password: string, repeat: string): string | undefined;
}

interface PageSession {
  user: string;
  csrf: string;
  expiresAt: number;
  flash?: { ok: boolean; text: string };
  /** A just-made invite code, shown once to the owner. */
  invite?: { name: string; code: string };
}

/** The last "Test" of an account, shown in its status until it logs in again or is removed. */
export interface AccountCheck {
  ok: boolean;
  text: string;
}

interface UpstreamLogin {
  session: string;
  user: string;
  tool: string;
  account: string;
  provider: GatewayOAuthProvider;
  serverUrl: string;
  scope?: string;
  expiresAt: number;
}

const newSecret = () => randomBytes(32).toString("base64url");
const hashKey = (value: string) => createHash("sha256").update(value).digest("hex");
const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * The accounts page, at /accounts, for remote mode:
 * - its own sign-in with the owner password, kept in a cookie for 12 hours
 * - a list of every upstream and account in the config, and which are logged in
 * - "Log in" runs the upstream's OAuth (PKCE) in your browser and saves the result in your store
 * - "Log out" forgets an account's saved login
 * - with a live config: add a tool (an MCP server URL), add or delete accounts, pick the default,
 *   remove a tool. Saved right away; no config file to edit and no restart.
 *
 * Every form carries a secret CSRF value tied to your sign-in, and posts from another site are refused.
 */
export function accountsPage(options: AccountsPageOptions): express.Router {
  const now = options.now ?? Date.now;
  const callbackUrl = new URL(`${PATH}/callback`, options.publicUrl).href;
  const secureCookie = options.publicUrl.protocol === "https:";
  const sessions = new Map<string, PageSession>(); // key: hash of the cookie value
  const askName = Boolean(options.signIn);
  const signIn =
    options.signIn ??
    ((_name: string, password: string) => (options.checkPassword(password) ? { subject: options.user } : { error: "Wrong password." }));
  const workspace = (user: string): Workspace =>
    options.workspace?.(user) ?? { config: options.config, live: options.live, clientSecrets: options.clientSecrets };
  const isOwner = (user: string) => user === options.user;
  const flows = new Map<string, UpstreamLogin>(); // key: the OAuth state value
  const checks = new Map<string, AccountCheck>(); // key: user/tool/account
  const checkKey = (user: string, tool: string, account: string) => `${user}\n${tool}\n${account}`;

  const sweep = () => {
    const t = now();
    for (const map of [sessions, flows] as Map<string, { expiresAt: number }>[]) {
      for (const [k, v] of map) if (v.expiresAt < t) map.delete(k);
    }
  };

  const currentSession = (req: Request): { key: string; session: PageSession } | undefined => {
    const value = readCookie(req, COOKIE);
    if (!value) return undefined;
    const key = hashKey(value);
    const session = sessions.get(key);
    if (!session || session.expiresAt < now()) {
      sessions.delete(key);
      return undefined;
    }
    return { key, session };
  };

  /** A form from another site can't post here: check Origin when the browser sends it. */
  const sameOrigin = (req: Request) => {
    const origin = req.get("origin");
    return !origin || origin === options.publicUrl.origin;
  };

  /** For posts that change something: signed in, same site, and the right CSRF value. */
  const guard = (req: Request, res: Response): { key: string; session: PageSession } | undefined => {
    const current = currentSession(req);
    const csrf = typeof req.body?.csrf === "string" ? req.body.csrf : "";
    if (!current) {
      res.redirect(303, PATH);
      return undefined;
    }
    if (!sameOrigin(req) || !same(csrf, current.session.csrf)) {
      res.status(403).type("text/plain").set("Cache-Control", "no-store").send("This form expired. Reload the accounts page.");
      return undefined;
    }
    return current;
  };

  const oauthUpstream = (user: string, tool: unknown, account: unknown) => {
    if (typeof tool !== "string" || typeof account !== "string") return undefined;
    const { config } = workspace(user);
    const upstream = Object.hasOwn(config.upstreams, tool) ? config.upstreams[tool] : undefined;
    if (!upstream || upstream.auth !== "oauth" || !upstream.url) return undefined;
    if (!upstream.accounts.map(accountName).includes(account)) return undefined;
    return { tool, account, url: upstream.url, upstream: upstream as UpstreamConfig };
  };

  const back = (res: Response, session: PageSession, ok: boolean, text: string) => {
    session.flash = { ok, text };
    res.redirect(303, PATH);
  };

  const router = express.Router();
  const form = express.urlencoded({ extended: false, limit: "4kb" });

  router.get("/", (req, res) => {
    const current = currentSession(req);
    if (!current) return sendPage(res, options.setup?.needed() ? setupHtml() : signInHtml(undefined, askName, Boolean(options.people)));
    const { flash, invite, user } = current.session;
    delete current.session.flash;
    delete current.session.invite;
    const tokens = options.tokensFor(user);
    const { config, live } = workspace(user);
    const start = startHtml(config, tokens, options.mcpUrl, { owner: isOwner(user), askName });
    const people = options.people && isOwner(user) ? peopleHtml(options.people.list(), current.session.csrf, options.user, invite) : "";
    sendPage(
      res,
      start.checklist +
        listHtml(config, tokens, current.session.csrf, flash, Boolean(live), callbackUrl, {
          check: (tool, account) => checks.get(checkKey(user, tool, account)),
          testable: Boolean(options.testAccount),
        }) +
        start.connect +
        people,
    );
  });

  const startSession = (res: Response, user: string) => {
    sweep();
    if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value as string); // drop the oldest
    const value = newSecret();
    sessions.set(hashKey(value), { user, csrf: newSecret(), expiresAt: now() + PAGE_SESSION_TTL });
    res.cookie(COOKIE, value, {
      httpOnly: true,
      secure: secureCookie,
      sameSite: "lax", // lax, not strict: the upstream's redirect back to /accounts/callback must carry it
      path: PATH,
      maxAge: PAGE_SESSION_TTL,
    });
    res.redirect(303, PATH);
  };
  const signInLimit = () =>
    rateLimit({ windowMs: 15 * MINUTE, limit: options.loginAttempts ?? 10, standardHeaders: true, legacyHeaders: false });

  router.post("/signin", signInLimit(), form, (req, res) => {
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const name = typeof req.body?.name === "string" ? req.body.name : "";
    if (!sameOrigin(req)) return void res.status(403).type("text/plain").send("Sign in from the accounts page.");
    if (options.setup?.needed()) return sendPage(res, setupHtml(), 409);
    const who = signIn(name, password);
    if ("error" in who) return sendPage(res, signInHtml(who.error, askName, Boolean(options.people)), 401);
    startSession(res, who.subject);
  });

  // Multi-user mode: a person picks their password with the invite code the owner sent them, then is signed in.
  router.post("/invite", signInLimit(), form, (req, res) => {
    if (!sameOrigin(req)) return void res.status(403).type("text/plain").send("Use the form on the accounts page.");
    if (!options.people) return void res.status(404).type("text/plain").send("Not found");
    const text = (name: string) => (typeof req.body?.[name] === "string" ? (req.body[name] as string) : "");
    const error = options.people.acceptInvite(text("name"), text("code"), text("password"), text("repeat"));
    if (error) return sendPage(res, signInHtml(undefined, askName, true, error), 400);
    const who = signIn(text("name"), text("password"));
    if ("error" in who) return sendPage(res, signInHtml(who.error, askName, true), 401);
    startSession(res, who.subject);
  });

  // First run: the setup code from the gateway's log, then the owner password twice. Signs you in.
  router.post("/setup", signInLimit(), form, (req, res) => {
    if (!sameOrigin(req)) return void res.status(403).type("text/plain").send("Set up from the accounts page.");
    if (!options.setup?.needed()) return sendPage(res, signInHtml("The owner password is already set. Sign in.", askName, Boolean(options.people)), 409);
    const text = (name: string) => (typeof req.body?.[name] === "string" ? (req.body[name] as string) : "");
    const error = options.setup.run(text("code"), text("password"), text("repeat"));
    if (error) return sendPage(res, setupHtml(error), 400);
    startSession(res, options.user);
  });

  router.post("/signout", form, (req, res) => {
    const current = guard(req, res);
    if (!current) return;
    sessions.delete(current.key);
    res.clearCookie(COOKIE, { path: PATH });
    res.redirect(303, PATH);
  });

  // Step 1 of adding an account: start the upstream's OAuth and send the browser to its login page.
  router.post("/login", form, async (req, res) => {
    const current = guard(req, res);
    if (!current) return;
    const target = oauthUpstream(current.session.user, req.body?.tool, req.body?.account);
    if (!target) return back(res, current.session, false, "That account isn't an OAuth account in the config.");
    sweep();
    if (flows.size >= MAX_FLOWS) return back(res, current.session, false, "Too many logins in progress. Try again in a few minutes.");

    const { user } = current.session;
    const store = options.tokensFor(user);
    const own = ownClientFor(target.upstream, workspace(user).clientSecrets?.get(target.tool));
    prepareLogin(store, target.tool, target.account, callbackUrl, own);

    let loginUrl: URL | undefined;
    const provider = new GatewayOAuthProvider(target.tool, target.account, store, {
      redirectUrl: callbackUrl,
      onRedirect: (url) => {
        loginUrl = url;
      },
      authParams: own?.params,
    });
    try {
      const result = await auth(provider, { serverUrl: target.url, scope: own?.scope });
      if (result === "AUTHORIZED" || !loginUrl) {
        await options.onChange?.(user, target.tool, target.account);
        return back(res, current.session, true, `Logged in ${target.tool}/${target.account}.`);
      }
    } catch (err) {
      return back(res, current.session, false, `Couldn't start the login for ${target.tool}/${target.account}: ${safeMessage(err)}`);
    }
    flows.set(provider.state(), {
      session: current.key,
      user,
      tool: target.tool,
      account: target.account,
      provider,
      serverUrl: target.url,
      scope: own?.scope,
      expiresAt: now() + UPSTREAM_LOGIN_TTL,
    });
    res.redirect(303, loginUrl.href);
  });

  // Step 2: the upstream sends the browser back here with a one-time code.
  router.get("/callback", async (req, res) => {
    const current = currentSession(req);
    const state = typeof req.query.state === "string" ? req.query.state : "";
    const flow = flows.get(state);
    if (!current) {
      return void res.status(401).type("text/plain").set("Cache-Control", "no-store").send("Sign in on the accounts page first, then log in again.");
    }
    // The login must come back to the same browser sign-in that started it.
    if (!flow || flow.expiresAt < now() || flow.session !== current.key) {
      return back(res, current.session, false, "That login expired or didn't start here. Try again.");
    }
    flows.delete(state);
    const label = `${flow.tool}/${flow.account}`;
    const error = typeof req.query.error === "string" ? req.query.error : "";
    const code = typeof req.query.code === "string" ? req.query.code : "";
    try {
      if (error || !code) return back(res, current.session, false, `Login for ${label} was cancelled or refused${error ? ` (${error})` : ""}.`);
      const result = await auth(flow.provider, { serverUrl: flow.serverUrl, authorizationCode: code, scope: flow.scope });
      if (result !== "AUTHORIZED") return back(res, current.session, false, `Login for ${label} didn't return tokens.`);
      await options.onChange?.(flow.user, flow.tool, flow.account);
      checks.delete(checkKey(flow.user, flow.tool, flow.account));
      back(res, current.session, true, `Logged in ${label}.`);
    } catch (err) {
      back(res, current.session, false, `Login for ${label} failed: ${safeMessage(err)}`);
    } finally {
      flow.provider.invalidateCredentials("verifier");
    }
  });

  // "Test": connect as the account and count the upstream's tools, with how long it took.
  router.post("/test", form, async (req, res) => {
    const current = guard(req, res);
    if (!current || !options.testAccount) return;
    const tool = typeof req.body?.tool === "string" ? req.body.tool : "";
    const account = typeof req.body?.account === "string" ? req.body.account : "";
    const { user } = current.session;
    const { config } = workspace(user);
    const upstream = Object.hasOwn(config.upstreams, tool) ? config.upstreams[tool] : undefined;
    if (!upstream || !upstream.accounts.map(accountName).includes(account)) {
      return back(res, current.session, false, "That account isn't in the config.");
    }
    let check: AccountCheck;
    try {
      const { tools, ms } = await options.testAccount(user, tool, account);
      check = { ok: true, text: `Working: ${tools} tool${tools === 1 ? "" : "s"}, ${ms} ms` };
    } catch (err) {
      const message = safeMessage(err);
      const expired = /unauthori[sz]ed|401|invalid_grant|not logged in/i.test(message);
      check = { ok: false, text: expired ? "Login expired or refused. Log in again." : `Error: ${message}` };
    }
    if (checks.size >= 500) checks.delete(checks.keys().next().value as string);
    checks.set(checkKey(user, tool, account), check);
    back(res, current.session, check.ok, `${tool}/${account}: ${check.text}`);
  });

  router.post("/remove", form, async (req, res) => {
    const current = guard(req, res);
    if (!current) return;
    const target = oauthUpstream(current.session.user, req.body?.tool, req.body?.account);
    if (!target) return back(res, current.session, false, "That account isn't an OAuth account in the config.");
    const removed = options.tokensFor(current.session.user).delete(target.tool, target.account);
    checks.delete(checkKey(current.session.user, target.tool, target.account));
    await options.onChange?.(current.session.user, target.tool, target.account);
    back(res, current.session, true, removed ? `Logged out ${target.tool}/${target.account}.` : `${target.tool}/${target.account} wasn't logged in.`);
  });

  // Editing tools and accounts (only with a live config).
  const field = (req: Request, name: string) => (typeof req.body?.[name] === "string" ? (req.body[name] as string) : "");
  const edit = (path: string, run: (req: Request, ws: Workspace & { live: LiveConfig }) => Promise<string>) =>
    router.post(path, form, async (req, res) => {
      const current = guard(req, res);
      if (!current) return;
      const ws = workspace(current.session.user);
      if (!ws.live) return back(res, current.session, false, "This gateway's tools come from its config file.");
      try {
        back(res, current.session, true, await run(req, ws as Workspace & { live: LiveConfig }));
      } catch (err) {
        back(res, current.session, false, err instanceof ConfigError ? err.message : `Couldn't save: ${safeMessage(err)}`);
      }
    });

  edit("/tools/add", async (req, ws) => {
    const auth = field(req, "auth") as PageAuth;
    const tool = await ws.live.addTool(field(req, "tool"), field(req, "url"), auth, field(req, "account"));
    return auth === "oauth" ? `Added ${tool}. Press Log in next to its account.` : `Added ${tool}.`;
  });
  edit("/tools/preset", async (req, ws) => {
    const preset = findPreset(field(req, "preset"));
    if (!preset) throw new ConfigError("Pick a tool from the list.");
    const name = field(req, "tool").trim() || preset.id;
    if (preset.store) {
      // A server the gateway runs itself: the first account comes with its store's keys.
      const env = shopifyAccountEnv(storeFields(req));
      const tool = await ws.live.addCommandTool(name, preset.store, field(req, "account"), env, { write_tools: preset.writeTools });
      return `Added ${preset.name} as ${tool}. Press Test next to its account to check the keys.`;
    }
    if (!preset.url) throw new ConfigError("Pick a tool from the list.");
    if (!preset.ownClient) {
      const tool = await ws.live.addTool(name, preset.url, "oauth", field(req, "account"), { write_tools: preset.writeTools });
      return `Added ${preset.name} as ${tool}. Press Log in next to its account.`;
    }
    const clientId = field(req, "client_id").trim();
    const clientSecret = field(req, "client_secret").trim();
    if (!clientId || !clientSecret) {
      throw new ConfigError(`${preset.name} needs your own OAuth client: fill in its client ID and secret (steps below the form).`);
    }
    if (!ws.clientSecrets) throw new ConfigError("This gateway can't store OAuth client secrets.");
    const tool = await ws.live.addTool(name, preset.url, "oauth", field(req, "account"), {
      write_tools: preset.writeTools,
      oauth: { client_id: clientId, scopes: preset.ownClient.scopes, params: preset.ownClient.params },
    });
    ws.clientSecrets.set(tool, clientSecret);
    return `Added ${preset.name} as ${tool} with your OAuth client. Press Log in next to its account.`;
  });

  edit("/tools/remove", async (req, ws) => {
    const tool = field(req, "tool");
    await ws.live.removeTool(tool);
    return `Removed ${tool} and its saved logins.`;
  });
  edit("/accounts/add", async (req, ws) => {
    const tool = field(req, "tool");
    const account = await ws.live.addAccount(tool, field(req, "account"));
    return ws.config.upstreams[tool]?.auth === "oauth"
      ? `Added ${tool}/${account}. Press Log in next to it.`
      : `Added ${tool}/${account}.`;
  });
  // Another store for a tool the gateway runs itself (Shopify): its own address and keys.
  edit("/accounts/add-store", async (req, ws) => {
    const tool = field(req, "tool");
    const upstream = Object.hasOwn(ws.config.upstreams, tool) ? ws.config.upstreams[tool] : undefined;
    if (!upstream || !storePresetFor(upstream)) throw new ConfigError(`"${tool}" isn't a store tool.`);
    const env = shopifyAccountEnv(storeFields(req), ws.live.envOf(tool));
    const account = await ws.live.addEnvAccount(tool, field(req, "account"), env);
    return `Added ${tool}/${account}. Press Test next to it to check the keys.`;
  });
  edit("/accounts/remove", async (req, ws) => {
    const tool = field(req, "tool");
    const account = field(req, "account");
    await ws.live.removeAccount(tool, account);
    return `Deleted ${tool}/${account}.`;
  });
  edit("/accounts/rename", async (req, ws) => {
    const tool = field(req, "tool");
    const from = field(req, "account");
    const to = await ws.live.renameAccount(tool, from, field(req, "name"));
    if (to === from) return `${tool}/${from} already has that name.`;
    // Health checks are keyed by user and name; the old one no longer applies.
    for (const key of [...checks.keys()]) if (key.endsWith(`\n${tool}\n${from}`)) checks.delete(key);
    return `Renamed ${tool}/${from} to ${to}.`;
  });
  edit("/accounts/default", async (req, ws) => {
    const tool = field(req, "tool");
    const account = field(req, "account");
    await ws.live.setDefault(tool, account);
    return `${tool} now starts with ${account}.`;
  });

  // People (multi-user mode): only the owner may add, remove or re-invite. Everyone else gets 403.
  const peopleAction = (path: string, run: (req: Request, people: People, session: PageSession) => Promise<string> | string) =>
    router.post(path, form, async (req, res) => {
      const current = guard(req, res);
      if (!current) return;
      if (!options.people || !isOwner(current.session.user)) {
        return void res.status(403).type("text/plain").set("Cache-Control", "no-store").send("Only the gateway's owner can manage people.");
      }
      try {
        back(res, current.session, true, await run(req, options.people, current.session));
      } catch (err) {
        back(res, current.session, false, safeMessage(err));
      }
    });
  const personName = (people: People, id: string) => {
    const person = people.list().find((p) => p.id === id);
    if (!person || id === options.user) throw new Error("That person isn't on this gateway.");
    return person.name;
  };
  peopleAction("/people/add", (req, people, session) => {
    const { user, code } = people.add(field(req, "name"));
    session.invite = { name: user.name, code };
    return `Added ${user.name}. Send them the invite below.`;
  });
  peopleAction("/people/invite", (req, people, session) => {
    const id = field(req, "id");
    const name = personName(people, id);
    session.invite = { name, code: people.reinvite(id) };
    return `New invite for ${name}. Their old password no longer works.`;
  });
  peopleAction("/people/remove", async (req, people) => {
    const id = field(req, "id");
    const name = personName(people, id);
    await people.remove(id);
    for (const key of [...checks.keys()]) if (key.startsWith(`${id}\n`)) checks.delete(key);
    for (const [key, session] of sessions) if (session.user === id) sessions.delete(key);
    return `Removed ${name}, their connections and their saved logins.`;
  });

  return router;
}

/** The store fields of a form (Shopify): address, and client ID and secret or an access token. */
function storeFields(req: Request): StoreFields {
  const text = (name: string) => (typeof req.body?.[name] === "string" ? (req.body[name] as string) : "");
  return { domain: text("store"), clientId: text("store_client_id"), clientSecret: text("store_client_secret"), accessToken: text("store_token") };
}

/** The inputs for one store (the add-tool form and a store tool's "Add account"). */
function storeInputs(): string {
  return `<label>Store address <input name="store" maxlength="120" autocomplete="off" spellcheck="false" placeholder="acme-main.myshopify.com"></label>
<label>Client ID <input name="store_client_id" maxlength="300" autocomplete="off" spellcheck="false"></label>
<label>Client secret <input name="store_client_secret" type="password" maxlength="300" autocomplete="off"></label>
<details class="more"><summary>Or an Admin API access token</summary><label>Access token <input name="store_token" type="password" maxlength="300" autocomplete="off"></label></details>`;
}

function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.get("cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

/** The wordmark: a black tile with two arrows (switching), then the name. Shared with the landing page. */
const MARK = `<svg class="mark-icon" width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><rect width="24" height="24" rx="6" fill="currentColor"/><path d="M7 9h9m-3-3 3 3-3 3M17 15H8m3-3-3 3 3 3" fill="none" stroke="var(--bg)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

/**
 * The look: black on white like a clean document (dark mode flips it), one bold sans with tight
 * letter-spacing, soft gray fills instead of borders, and colored chips only where a state needs it.
 */
const STYLE = `
:root{--ink:#191919;--muted:#787774;--faint:#a5a29d;--line:#ebeae7;--bg:#fff;--soft:#f7f6f3;--hover:#efeeeb;
--green:#2f7d4f;--green-bg:#e6f3ea;--amber:#9a6200;--amber-bg:#fbf0d9;--red:#c4302b;--red-bg:#fbe4e2;--gray-bg:#f1f0ee;
--shadow:0 1px 2px rgba(15,15,15,.06),0 8px 24px -12px rgba(15,15,15,.18);--ease:cubic-bezier(.22,1,.36,1)}
@media (prefers-color-scheme:dark){:root{--ink:#ececea;--muted:#9b9a97;--faint:#6f6e6b;--line:#2f2f2f;--bg:#191919;--soft:#202020;--hover:#2a2a2a;
--green:#6fcf97;--green-bg:#1f3327;--amber:#f2c46d;--amber-bg:#3a2f17;--red:#ff8a80;--red-bg:#3d1f1d;--gray-bg:#2a2a2a;
--shadow:0 1px 2px rgba(0,0,0,.4),0 8px 24px -12px rgba(0,0,0,.6)}}
*{box-sizing:border-box}
body{margin:0;color:var(--ink);background:var(--bg);font:15px/1.5 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased}
header{display:flex;align-items:center;justify-content:space-between;gap:1rem;max-width:60rem;margin:0 auto;padding:1.1rem 1.5rem}
.mark{display:inline-flex;align-items:center;gap:.55rem;font-weight:700;letter-spacing:-.02em;font-size:1rem;color:var(--ink);text-decoration:none}
main{max-width:60rem;margin:0 auto;padding:.5rem 1.5rem 5rem}
h1{font-size:clamp(2.2rem,6vw,3.5rem);line-height:1.04;letter-spacing:-.045em;font-weight:700;margin:3rem 0 .8rem}
h1.page{font-size:2rem;letter-spacing:-.035em;margin:1.5rem 0 0}
h2{font-size:1.05rem;letter-spacing:-.01em;font-weight:650;margin:0 0 .6rem}
.lead{color:var(--muted);font-size:1.1rem;max-width:34rem;margin:0 0 1.6rem}
.small{color:var(--muted);font-size:.85rem}
input,select{font:inherit;color:var(--ink);background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:.55rem .75rem;min-width:0;
box-shadow:inset 0 1px 1px rgba(15,15,15,.03)}
input:focus-visible,select:focus-visible{outline:2px solid #2383e2;outline-offset:0;border-color:transparent}
button{font:inherit;font-weight:550;cursor:pointer;border:0;border-radius:8px;padding:.5rem .9rem;background:var(--ink);color:var(--bg);
transition:background-color .15s var(--ease),transform .2s var(--ease)}
button:active{transform:scale(.98)}
button.quiet{background:var(--gray-bg);color:var(--ink)}button.quiet:hover{background:var(--hover)}
button.ghost{background:transparent;color:var(--muted);padding:.35rem .5rem}button.ghost:hover{background:var(--hover);color:var(--ink)}
button:focus-visible,summary:focus-visible{outline:2px solid #2383e2;outline-offset:2px}
@media (prefers-reduced-motion:reduce){button{transition:none}button:active{transform:none}}
form.inline{display:inline;margin:0}
form.stack label{display:flex;flex-direction:column;gap:.3rem;margin:.75rem 0;font-weight:550;font-size:.9rem}
form.stack input,form.stack select{width:100%}
.row{display:flex;gap:.5rem;align-items:center;margin:.75rem 0}.row input{flex:1}
.panel{background:var(--soft);border-radius:12px;padding:1.1rem 1.2rem;margin:1rem 0}
.panel ol,.panel ul{margin:.4rem 0 0;padding-left:1.2rem}.panel li{margin:.2rem 0}
code{font:.85em ui-monospace,SFMono-Regular,Menlo,monospace;background:var(--gray-bg);border-radius:4px;padding:.1rem .3rem}

/* Chips: one color per state, the same everywhere. */
.chip{display:inline-flex;align-items:center;gap:.35rem;border-radius:999px;padding:.12rem .55rem;font-size:.8rem;font-weight:550;white-space:nowrap;
background:var(--gray-bg);color:var(--muted)}
.chip::before{content:"";width:.45rem;height:.45rem;border-radius:50%;background:currentColor;opacity:.9}
.chip.tag::before{display:none}
.chip.ok{background:var(--green-bg);color:var(--green)}.chip.warn{background:var(--amber-bg);color:var(--amber)}.chip.bad{background:var(--red-bg);color:var(--red)}
.chips{display:flex;gap:.4rem;flex-wrap:wrap;margin:.7rem 0 1.4rem}

/* The connections table. */
.toolbar{display:flex;align-items:flex-end;justify-content:space-between;gap:1rem;flex-wrap:wrap}
table.conn{border-collapse:collapse;width:100%;margin:.5rem 0 1rem}
.conn th{text-align:left;font-size:.8rem;font-weight:500;color:var(--muted);padding:.4rem .6rem;border-bottom:1px solid var(--line)}
.conn td{padding:.55rem .6rem;border-bottom:1px solid var(--line);vertical-align:middle}
.conn tr.group td{padding-top:1.1rem;border-bottom:0}
.conn tr.acct:hover td{background:var(--soft)}
.conn td.act{text-align:right;white-space:nowrap;width:1%}
.tool{display:flex;align-items:center;gap:.6rem;font-weight:650}
.tool .host{font-weight:400}
.acct-name{display:flex;align-items:center;gap:.5rem;padding-left:2.1rem}
.note{display:block;font-size:.8rem;color:var(--muted);margin-top:.15rem}
.note.bad{color:var(--red)}
.logo{flex:none;display:inline-block;vertical-align:middle}
.tile{display:inline-grid;place-items:center;width:1.6rem;height:1.6rem;border-radius:6px;background:var(--bg);box-shadow:0 0 0 1px var(--line)}
.logo.mono{display:inline-grid;place-items:center;border-radius:4px;background:var(--ink);color:var(--bg);font-size:.7rem;font-weight:700}

/* Menus: a details element, so they work without script. */
details.menu{position:relative;display:inline-block}
details.menu>summary{list-style:none;cursor:pointer;border-radius:6px;padding:.2rem .5rem;color:var(--muted);font-weight:700;letter-spacing:.08em;user-select:none}
details.menu>summary::-webkit-details-marker{display:none}
details.menu>summary:hover,details.menu[open]>summary{background:var(--hover);color:var(--ink)}
.menu-list{position:absolute;right:0;top:calc(100% + 4px);z-index:5;min-width:13rem;background:var(--bg);border-radius:10px;box-shadow:var(--shadow),0 0 0 1px var(--line);
padding:.3rem;text-align:left;white-space:normal}
.menu-list form{display:block;margin:0}
.menu-list button{display:block;width:100%;text-align:left;background:transparent;color:var(--ink);font-weight:450;padding:.45rem .6rem;border-radius:6px}
.menu-list button:hover{background:var(--hover)}.menu-list button.danger{color:var(--red)}
.menu-list hr{border:0;border-top:1px solid var(--line);margin:.3rem 0}
.menu-list .add{padding:.35rem .4rem;display:flex;gap:.35rem}.menu-list .add input{flex:1;padding:.35rem .5rem;font-size:.85rem}
.menu-list .add button{width:auto;background:var(--ink);color:var(--bg);font-weight:550;padding:.35rem .6rem}

/* Add a tool: logo chips to pick from. */
details.drawer>summary{list-style:none;display:inline-block;cursor:pointer;font-weight:550;border-radius:8px;padding:.5rem .9rem;background:var(--ink);color:var(--bg)}
details.drawer>summary::-webkit-details-marker{display:none}
.picks{display:flex;flex-wrap:wrap;gap:.45rem;margin:.6rem 0 .2rem;border:0;padding:0}
.pick{position:relative}
.pick input{position:absolute;opacity:0;inset:0;margin:0;cursor:pointer}
.pick span{display:inline-flex;align-items:center;gap:.45rem;border-radius:999px;padding:.35rem .75rem .35rem .45rem;background:var(--bg);box-shadow:0 0 0 1px var(--line);font-weight:550;font-size:.9rem}
.pick span em{font-style:normal;font-weight:500;font-size:.72rem;color:var(--muted);background:var(--gray-bg);border-radius:999px;padding:.05rem .4rem}
.pick input:checked+span{box-shadow:0 0 0 2px var(--ink)}
.pick input:focus-visible+span{outline:2px solid #2383e2;outline-offset:2px}
fieldset.own{display:none;border:0;border-radius:10px;background:var(--bg);padding:.8rem 1rem;margin:.8rem 0}
form:has(input[data-own]:checked) fieldset.own:not(.store){display:block}
form:has(input[data-store]:checked) fieldset.store{display:block}
fieldset.own legend{font-weight:650;padding:0;float:left;margin-bottom:.3rem}
details.more{margin:.5rem 0}details.more summary{cursor:pointer;font-weight:550;color:var(--muted)}

p.flash{display:flex;align-items:center;gap:.5rem;border-radius:10px;padding:.6rem .85rem;margin:1rem 0;background:var(--soft)}
p.flash::before{content:"";flex:none;width:.5rem;height:.5rem;border-radius:50%;background:var(--green)}
p.flash.error::before{background:var(--red)}
.error{color:var(--red)}
@media (max-width:640px){.conn thead{display:none}.conn tr.acct{display:grid;grid-template-columns:1fr auto;padding:.5rem 0;border-bottom:1px solid var(--line)}
.conn tr.acct td{border:0;padding:.2rem 0}.conn td.state{grid-column:1}.conn td.act{grid-row:1/3;grid-column:2;align-self:center}
.acct-name{padding-left:0}h1{margin-top:1.5rem}}
`;

// Copy buttons, and closing an open menu when you click elsewhere: the only script, allowed by its nonce.
const SCRIPT = `document.querySelectorAll("button[data-copy]").forEach(function(b){b.addEventListener("click",function(){
var i=document.getElementById(b.getAttribute("data-copy"));if(!i)return;navigator.clipboard.writeText(i.value).then(function(){
var t=b.textContent;b.textContent="Copied";setTimeout(function(){b.textContent=t},1500)})})});
document.addEventListener("click",function(e){document.querySelectorAll("details.menu[open]").forEach(function(d){if(!d.contains(e.target))d.removeAttribute("open")})});
document.addEventListener("keydown",function(e){if(e.key==="Escape")document.querySelectorAll("details.menu[open]").forEach(function(d){d.removeAttribute("open");d.querySelector("summary").focus()})})`;

function sendPage(res: Response, body: string, status = 200) {
  const nonce = randomBytes(16).toString("base64");
  res
    .status(status)
    .set({
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Frame-Options": "DENY",
      // same-origin, not no-referrer: with no-referrer, browsers send "Origin: null" on this page's form
      // posts, and the same-site check refuses every sign-in. same-origin still sends nothing to other sites.
      "Referrer-Policy": "same-origin",
      // No form-action: "Log in" posts here and then redirects to the upstream's own login page.
      "Content-Security-Policy": `default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; frame-ancestors 'none'`,
    })
    .send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Accounts · MCP Account Switcher</title>
<link rel="icon" href="${FAVICON}">
<style>${STYLE}</style></head><body>
<header><a class="mark" href="${PATH}">${MARK}account switcher</a><span class="small">MCP gateway</span></header>
<main>
${body}
</main>
<script nonce="${nonce}">${SCRIPT}</script>
</body></html>`);
}

const LOGO_ROW = ["supabase", "notion", "linear", "github", "gmail", "gdrive", "gcalendar", "sentry", "atlassian"]
  .map((id) => `<span class="tile">${logoSvg(LOGOS[id], id, 16)}</span>`)
  .join("");

function signInHtml(error?: string, askName = false, invites = false, inviteError?: string): string {
  const fields = askName
    ? `<input name="name" aria-label="Name" placeholder="Name" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="32" required autofocus>
<input type="password" name="password" aria-label="Password" placeholder="Password" autocomplete="current-password" required>`
    : `<input type="password" name="password" aria-label="Owner password" placeholder="Owner password" autocomplete="current-password" required autofocus>`;
  // Multi-user mode: someone the owner invited picks their password here.
  const invite = invites
    ? `<details class="more"${inviteError ? " open" : ""} style="max-width:28rem;margin-top:1.5rem"><summary>I have an invite</summary><div class="panel">
${inviteError ? `<p class="error">${escapeHtml(inviteError)}</p>` : ""}
<form method="post" action="${PATH}/invite" class="stack">
<label>Name <input name="name" required maxlength="32" autocomplete="username" autocapitalize="none" spellcheck="false"></label>
<label>Invite code <input name="code" required maxlength="64" autocomplete="off" spellcheck="false"></label>
<label>Pick a password <input type="password" name="password" required minlength="12" autocomplete="new-password"></label>
<label>Type it again <input type="password" name="repeat" required minlength="12" autocomplete="new-password"></label>
<button type="submit">Save and sign in</button>
</form></div></details>`
    : "";
  return `<h1>Every account,<br>one connector.</h1>
<p class="lead">Sign in to see your connections, log new accounts in, and connect your apps.</p>
${error ? `<p class="error">${escapeHtml(error)}</p>` : ""}
<form method="post" action="${PATH}/signin" class="row" style="max-width:${askName ? 34 : 26}rem">
${fields}
<button type="submit">Sign in</button>
</form>
${invite}
<div class="chips" aria-hidden="true" style="margin-top:2.5rem">${LOGO_ROW}</div>`;
}

/** The owner's People section (multi-user mode): who can sign in, invites, and remove. */
function peopleHtml(people: UserView[], csrf: string, ownerId: string, invite?: { name: string; code: string }): string {
  const hidden = `<input type="hidden" name="csrf" value="${escapeHtml(csrf)}">`;
  const button = (action: string, id: string, label: string, cls = "") =>
    `<form class="inline" method="post" action="${PATH}/people/${action}">${hidden}<input type="hidden" name="id" value="${escapeHtml(id)}">` +
    `<button type="submit"${cls ? ` class="${cls}"` : ""}>${label}</button></form>`;
  const rows = people
    .map((p) => {
      const you = p.id === ownerId;
      const chip = you
        ? `<span class="chip tag">owner</span>`
        : p.invited
          ? `<span class="chip warn">Invite sent</span>`
          : `<span class="chip ok">Active</span>`;
      const items = you
        ? ""
        : `<details class="menu"><summary aria-label="${escapeHtml(p.name)} options">···</summary><div class="menu-list">` +
          `${button("invite", p.id, "New invite")}<hr>${button("remove", p.id, `Remove ${escapeHtml(p.name)}`, "danger")}</div></details>`;
      return `<tr class="acct"><td><div class="acct-name">${escapeHtml(p.name)}</div></td><td class="state">${chip}</td><td class="act">${items}</td></tr>`;
    })
    .join("");
  const code = invite
    ? `<div class="panel" role="status"><h2>Invite for ${escapeHtml(invite.name)}</h2>
<p class="small">Send this to ${escapeHtml(invite.name)}. It works once, for 24 hours, and is shown only now. They open this page, choose "I have an invite", and pick their password.</p>
<div class="row"><input id="invite-code" readonly aria-label="Invite code" value="${escapeHtml(invite.code)}"><button type="button" class="quiet" data-copy="invite-code">Copy</button></div></div>`
    : "";
  return `<div class="panel"><h2>People</h2>
<p class="small">Everyone here signs in with their own name and password and sees only their own tools and logins. You never see theirs.</p>
${code}
<table class="conn"><thead><tr><th>Name</th><th>Status</th><th><span class="small" style="position:absolute;left:-9999px">Actions</span></th></tr></thead><tbody>${rows}</tbody></table>
<form method="post" action="${PATH}/people/add" class="row">${hidden}
<input name="name" required maxlength="32" aria-label="Name of the person to add" placeholder="Name, like alex" pattern="[a-zA-Z0-9][a-zA-Z0-9._\\-]*" autocapitalize="none" spellcheck="false">
<button type="submit">Add person</button></form></div>`;
}

function setupHtml(error?: string): string {
  return `<h1>Set up your gateway.</h1>
<p class="lead">Pick the owner password. You'll use it to sign in here and to connect apps.</p>
${error ? `<p class="error">${escapeHtml(error)}</p>` : ""}
<div class="panel" style="max-width:28rem"><form method="post" action="${PATH}/setup" class="stack">
<label>Setup code <input name="code" required autocomplete="off" autofocus></label>
<p class="small">It's in the gateway's log, on the line that starts with "First run". With Docker: <code>docker compose logs gateway</code></p>
<label>Owner password <input type="password" name="password" required minlength="12" autocomplete="new-password"></label>
<label>Type it again <input type="password" name="repeat" required minlength="12" autocomplete="new-password"></label>
<button type="submit">Save and sign in</button>
</form></div>`;
}

/** "Getting started" (above the table) until a tool has a logged-in account, and the address to connect apps to (below it). */
function startHtml(
  config: GatewayConfig,
  tokens: TokenStore,
  mcpUrl?: string,
  who: { owner?: boolean; askName?: boolean } = { owner: true },
): { checklist: string; connect: string } {
  const upstreams = Object.entries(config.upstreams);
  const hasTool = upstreams.length > 0;
  const loggedIn = upstreams.some(
    ([tool, u]) => u.auth !== "oauth" || u.accounts.map(accountName).some((a) => Boolean(tokens.get(tool, a)?.tokens)),
  );
  const step = (done: boolean, text: string) => `<li>${done ? "✓" : "○"} ${text}</li>`;
  const checklist =
    hasTool && loggedIn
      ? ""
      : `<div class="panel"><h2>Getting started</h2><ol style="list-style:none;padding:0">
${step(true, who.owner ? "Pick your owner password" : "Pick your password")}
${step(hasTool, "Add a tool, like Supabase or Notion")}
${step(loggedIn, "Log in one account of that tool")}
${step(false, "Connect your apps to the address below")}
</ol></div>`;
  const connect = mcpUrl
    ? `<div class="panel"><h2>Connect your apps</h2>
<div class="row"><input id="mcp-url" readonly aria-label="Connector address" value="${escapeHtml(mcpUrl)}"><button type="button" class="quiet" data-copy="mcp-url">Copy</button></div>
<details class="more"${hasTool && loggedIn ? "" : " open"}><summary>How to add it</summary><ul>
<li>Claude Duet (Settings, then Plugins or Connections) or claude.ai (Settings, then Connectors): add a custom connector, paste the address, then sign in with ${who.askName ? "your name and password" : "your owner password"}.</li>
<li>Claude Code: <code>claude mcp add --transport http account-switcher ${escapeHtml(mcpUrl)}</code>, then run /mcp to sign in.</li>
</ul></details></div>`
    : "";
  return { checklist, connect };
}

type State = { kind: "ok" | "warn" | "bad" | "off"; label: string; note?: string };

/** One state per account, shown as one colored chip. A failed "Test" wins over a saved login. */
function accountState(upstream: UpstreamConfig, loggedIn: boolean, check?: AccountCheck, store = false): State {
  if (check && !check.ok) {
    const expired = /expired|refused/i.test(check.text);
    return { kind: "bad", label: expired ? "Expired" : "Error", note: check.text };
  }
  const note = check?.ok ? check.text.replace(/^Working: /, "") : undefined;
  if (upstream.auth === "oauth" && upstream.url) {
    return loggedIn ? { kind: "ok", label: "Connected", note } : { kind: "warn", label: "Not logged in" };
  }
  if (upstream.auth === "none") return { kind: "ok", label: "No login needed", note };
  if (store) return { kind: "ok", label: "Keys saved", note };
  return { kind: "off", label: `Set in the config (${upstream.auth})`, note };
}

function listHtml(
  config: GatewayConfig,
  tokens: TokenStore,
  csrf: string,
  flash?: { ok: boolean; text: string },
  editable = false,
  callbackUrl = "",
  status: { check?: (tool: string, account: string) => AccountCheck | undefined; testable?: boolean } = {},
): string {
  const hidden = `<input type="hidden" name="csrf" value="${escapeHtml(csrf)}">`;
  const fields = (values: Record<string, string>) =>
    Object.entries(values)
      .map(([k, v]) => `<input type="hidden" name="${k}" value="${escapeHtml(v)}">`)
      .join("");
  const button = (action: string, values: Record<string, string>, label: string, cls = "") =>
    `<form class="inline" method="post" action="${PATH}/${action}">${hidden}${fields(values)}<button type="submit"${cls ? ` class="${cls}"` : ""}>${label}</button></form>`;
  const menu = (label: string, items: string[]) =>
    items.length
      ? `<details class="menu"><summary aria-label="${escapeHtml(label)}">···</summary><div class="menu-list">${items.join("")}</div></details>`
      : "";

  const counts = { ok: 0, warn: 0, bad: 0 };
  const rows = Object.entries(config.upstreams).map(([tool, upstream]) => {
    const names = upstream.accounts.map(accountName);
    const active = upstream.default ?? names[0];
    const pageManaged = (PAGE_AUTH as readonly string[]).includes(upstream.auth);
    const store = storePresetFor(upstream);
    const where = upstream.url ? new URL(upstream.url).host : store ? (upstream.args.at(-1) ?? "") : (upstream.command ?? "");
    const logo = logoFor(tool, upstream.url, PRESETS);

    const toolItems: string[] = [];
    if (editable && pageManaged) {
      toolItems.push(
        `<form method="post" action="${PATH}/accounts/add" class="add">${hidden}${fields({ tool })}` +
          `<input name="account" required maxlength="40" aria-label="New account name" placeholder="New account name" pattern="[A-Za-z0-9][A-Za-z0-9_\\-]*">` +
          `<button type="submit">Add account</button></form>`,
      );
    }
    if (editable && store) {
      toolItems.push(
        `<form method="post" action="${PATH}/accounts/add-store" class="stack">${hidden}${fields({ tool })}` +
          `<label>New store account <input name="account" required maxlength="40" placeholder="client-shop" pattern="[A-Za-z0-9][A-Za-z0-9_\\-]*"></label>` +
          `${storeInputs()}<p class="small">Same app as another store? Its client ID is enough; the secret is reused.</p>` +
          `<button type="submit">Add store</button></form>`,
      );
    }
    if (editable) {
      if (toolItems.length) toolItems.push("<hr>");
      toolItems.push(button("tools/remove", { tool }, `Remove ${escapeHtml(tool)}`, "danger"));
    }
    const group = `<tr class="group"><td colspan="2"><div class="tool"><span class="tile">${logoSvg(logo, tool, 16)}</span>${escapeHtml(tool)}` +
      `<span class="small host">${escapeHtml(where)}</span></div></td><td class="act">${menu(`${tool} options`, toolItems)}</td></tr>`;

    const accounts = names.map((account) => {
      const oauth = upstream.auth === "oauth" && Boolean(upstream.url);
      const loggedIn = Boolean(tokens.get(tool, account)?.tokens);
      const state = accountState(upstream, loggedIn, status.check?.(tool, account), Boolean(store));
      if (state.kind !== "off") counts[state.kind] += 1;

      // One visible action, only when something needs doing. Everything else is in the menu.
      let main = "";
      if (oauth && !loggedIn) main = button("login", { tool, account }, "Log in");
      else if (oauth && state.kind === "bad") main = button("login", { tool, account }, "Log in again", "quiet");

      const items: string[] = [];
      if (editable) {
        items.push(
          `<form method="post" action="${PATH}/accounts/rename" class="add">${hidden}${fields({ tool, account })}` +
            `<input name="name" required maxlength="40" value="${escapeHtml(account)}" aria-label="New name for ${escapeHtml(tool)}/${escapeHtml(account)}" pattern="[A-Za-z0-9][A-Za-z0-9_\\-]*">` +
            `<button type="submit">Rename</button></form><hr>`,
        );
      }
      const usable = upstream.auth !== "oauth" || loggedIn;
      if (status.testable && usable) items.push(button("test", { tool, account }, "Test"));
      if (oauth && loggedIn && state.kind !== "bad") items.push(button("login", { tool, account }, "Log in again"));
      if (editable && account !== active) items.push(button("accounts/default", { tool, account }, "Make default"));
      if (oauth && loggedIn) items.push(button("remove", { tool, account }, "Log out"));
      if (editable && names.length > 1) items.push(button("accounts/remove", { tool, account }, "Delete", "danger"));

      const tag = account === active ? ` <span class="chip tag">default</span>` : "";
      const note = state.note ? `<span class="note${state.kind === "bad" ? " bad" : ""}">${escapeHtml(state.note)}</span>` : "";
      const chip = `<span class="chip ${state.kind === "off" ? "" : state.kind}">${escapeHtml(state.label)}</span>`;
      return `<tr class="acct"><td><div class="acct-name">${escapeHtml(account)}${tag}</div></td><td class="state">${chip}${note}</td>` +
        `<td class="act">${main}${menu(`${tool}/${account} options`, items)}</td></tr>`;
    });
    return group + accounts.join("");
  });

  const summary = [
    counts.ok ? `<span class="chip ok">${counts.ok} connected</span>` : "",
    counts.warn ? `<span class="chip warn">${counts.warn} not logged in</span>` : "",
    counts.bad ? `<span class="chip bad">${counts.bad} with errors</span>` : "",
  ].join("");

  const picks = PRESETS.map((p, i) => {
    const own = p.ownClient ? `<em>your own OAuth client</em>` : p.store ? `<em>your own app's keys</em>` : "";
    const data = p.ownClient ? " data-own" : p.store ? " data-store" : "";
    return `<label class="pick"><input type="radio" name="preset" value="${p.id}"${i === 0 ? " checked" : ""}${data}>` +
      `<span>${logoSvg(LOGOS[p.id], p.name, 16)}${escapeHtml(p.name)}${own}</span></label>`;
  }).join("");
  const steps = (provider: "google" | "github", title: string) =>
    `<details class="more"><summary>${title}</summary><ol>${clientSteps(provider, callbackUrl)
      .map((step) => `<li>${escapeHtml(step)}</li>`)
      .join("")}</ol></details>`;
  const addTool = editable
    ? `<details class="drawer"${Object.keys(config.upstreams).length ? "" : " open"}><summary>Add a tool</summary><div class="panel">
<form method="post" action="${PATH}/tools/preset" class="stack">${hidden}
<fieldset class="picks" aria-label="Tool">${picks}</fieldset>
<div class="row"><input name="account" required maxlength="40" aria-label="First account name" placeholder="First account name, like work" pattern="[A-Za-z0-9][A-Za-z0-9_\\-]*">
<input name="tool" maxlength="40" aria-label="Name in tool calls (optional)" placeholder="Name in tool calls (optional)" pattern="[A-Za-z0-9][A-Za-z0-9_\\-]*">
<button type="submit">Add</button></div>
<fieldset class="own"><legend>Your own OAuth client</legend>
<label>Client ID <input name="client_id" maxlength="300" autocomplete="off"></label>
<label>Client secret <input name="client_secret" type="password" maxlength="300" autocomplete="off"></label>
${steps("google", "How to make a Google OAuth client (Gmail, Drive, Calendar)")}
${steps("github", "How to make a GitHub OAuth app")}
<p class="small">The secret is saved encrypted on this gateway and is never shown again.</p>
</fieldset>
<fieldset class="own store"><legend>Your store and app keys</legend>
${storeInputs()}
<details class="more"><summary>How to make a Shopify app and find its keys</summary><ol>${storeSteps()
      .map((step) => `<li>${escapeHtml(step)}</li>`)
      .join("")}</ol></details>
<p class="small">One account is one store. The keys are saved encrypted on this gateway and are never shown again.</p>
</fieldset>
</form>
<details class="more"><summary>Another MCP server</summary>
<form method="post" action="${PATH}/tools/add" class="stack">${hidden}
<label>Name <input name="tool" required maxlength="40" placeholder="supabase" pattern="[A-Za-z0-9][A-Za-z0-9_\\-]*"></label>
<label>MCP server URL <input name="url" type="url" required placeholder="https://mcp.supabase.com/mcp"></label>
<label>Login <select name="auth"><option value="oauth">OAuth (sign in from this page)</option><option value="none">None</option></select></label>
<label>First account name <input name="account" required maxlength="40" placeholder="work" pattern="[A-Za-z0-9][A-Za-z0-9_\\-]*"></label>
<button type="submit">Add tool</button>
</form>
<p class="small">Servers that need a token in a header or a local command still go in the config file.</p></details>
</div></details>`
    : `<p class="small">To add a new account name, list it under its upstream in the config file and restart the gateway.</p>`;

  const table = rows.length
    ? `<table class="conn"><thead><tr><th>Account</th><th>Status</th><th><span class="small" style="position:absolute;left:-9999px">Actions</span></th></tr></thead><tbody>${rows.join("")}</tbody></table>`
    : `<p class="small">No tools yet. Add one to get started.</p>`;

  return `<div class="toolbar"><h1 class="page">Connections</h1>
<form method="post" action="${PATH}/signout" class="inline">${hidden}<button type="submit" class="ghost">Sign out</button></form></div>
<div class="chips">${summary}</div>
${flash ? `<p class="flash ${flash.ok ? "ok" : "error"}" role="status">${escapeHtml(flash.text)}</p>` : ""}
${table}
${addTool}`;
}
