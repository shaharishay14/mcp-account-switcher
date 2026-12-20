import { FAVICON } from "./favicon.js";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Response } from "express";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import {
  InvalidGrantError,
  InvalidRequestError,
  InvalidTargetError,
  InvalidTokenError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { AuthorizationParams, OAuthServerProvider } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";

/** The owner's subject. With multi-user mode off, the only one who may sign in. */
export const OWNER = "owner";
export { MIN_PASSWORD_LENGTH } from "./owner.js";
import { MIN_PASSWORD_LENGTH } from "./owner.js";
import { NameLimiter } from "./nameLimit.js";
import { normalizeName } from "./users.js";

/** Same words whether the name is unknown or the password is wrong, so the page never says which names exist. */
export const WRONG_NAME_OR_PASSWORD = "Wrong name or password.";

const MINUTE = 60_000;
const LOGIN_PAGE_TTL = 10 * MINUTE;
const CODE_TTL = 5 * MINUTE;
const ACCESS_TOKEN_TTL = 60 * MINUTE;
const REFRESH_TOKEN_TTL = 30 * 24 * 60 * MINUTE;
/** Caps so an anonymous caller can't fill memory by registering or opening login pages forever. */
const MAX_CLIENTS = 1000;
const MAX_PENDING = 1000;

interface Pending {
  client: OAuthClientInformationFull;
  params: AuthorizationParams;
  resource: URL;
  expiresAt: number;
}

interface Code {
  clientId: string;
  challenge: string;
  redirectUri: string;
  resource: URL;
  scopes: string[];
  subject: string;
  expiresAt: number;
}

interface Token {
  kind: "access" | "refresh";
  clientId: string;
  scopes: string[];
  resource: URL;
  subject: string;
  expiresAt: number;
}

/** What survives a restart: registered apps and issued tokens (as hashes). Short-lived login pages and codes don't. */
export interface AuthState {
  v: 1;
  clients: OAuthClientInformationFull[];
  tokens: Array<{ hash: string } & Omit<Token, "resource"> & { resource: string }>;
}

/** Where the auth state is kept between restarts (an encrypted file in remote mode). */
export interface AuthStateStore {
  load(): AuthState | undefined;
  save(state: AuthState): void;
}

/** The people who may sign in when multi-user mode is on (M9): a UserStore in the gateway. */
export interface SignInUsers {
  /** The user with this name and password, or undefined. Same work either way (see UserStore.check). */
  check(name: string, password: string): { id: string } | undefined;
  /** False once a user is removed, so their tokens stop working at once. */
  exists(id: string): boolean;
}

export interface AuthServerOptions {
  /** The /mcp URL the tokens are for (the "resource"). */
  resource: URL;
  /** The owner password, or something that checks it (a password picked on the accounts page). */
  ownerPassword: string | { check(password: string): boolean };
  /** Multi-user mode (M9): sign-in asks for a name too, and each token belongs to that user. Off when left out. */
  users?: SignInUsers;
  /** Path of the page's form target. */
  loginPath?: string;
  /** Keep registered apps and tokens here, so a restart doesn't sign everyone out. Without it, memory only. */
  state?: AuthStateStore;
  now?: () => number;
}

const newSecret = () => randomBytes(32).toString("base64url");
const hash = (value: string) => createHash("sha256").update(value).digest();
const key = (token: string) => hash(token).toString("hex");
const sameUrl = (a: URL, b: URL) => a.href.replace(/\/$/, "") === b.href.replace(/\/$/, "");

/**
 * The gateway's own OAuth server, plugged into the SDK's mcpAuthRouter. The router does the
 * protocol (metadata, registration, PKCE checks, request parsing); this class decides who gets in.
 *
 * Sign-in is the owner password, or a name and password in multi-user mode (M9). Registered apps and tokens are saved through `state` (an
 * encrypted file in remote mode), so a restart keeps everyone signed in; without it they live in
 * memory. Tokens are kept only as SHA-256 hashes, so neither memory nor the saved file ever holds
 * a usable token.
 */
export class GatewayAuthProvider implements OAuthServerProvider {
  private readonly clients = new Map<string, OAuthClientInformationFull>();
  private readonly pending = new Map<string, Pending>();
  private readonly codes = new Map<string, Code>();
  private readonly tokens = new Map<string, Token>();
  private readonly passwordCheck: (password: string) => boolean;
  private readonly now: () => number;
  private readonly nameLimit: NameLimiter;

  constructor(private readonly options: AuthServerOptions) {
    const owner = options.ownerPassword;
    if (typeof owner === "string") {
      if (owner.length < MIN_PASSWORD_LENGTH) {
        throw new Error(`The owner password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      }
      const want = hash(owner);
      this.passwordCheck = (password) => timingSafeEqual(hash(password), want);
    } else {
      this.passwordCheck = (password) => owner.check(password);
    }
    this.now = options.now ?? Date.now;
    this.nameLimit = new NameLimiter(this.now);
    this.load();
  }

  get clientsStore(): OAuthRegisteredClientsStore {
    return {
      getClient: (id) => this.clients.get(id),
      registerClient: (client) => {
        this.sweep();
        if (this.clients.size >= MAX_CLIENTS) throw new InvalidRequestError("Too many registered clients");
        const full = client as OAuthClientInformationFull; // the router already filled in client_id
        this.clients.set(full.client_id, full);
        this.save();
        return full;
      },
    };
  }

  /** Step 1: show the login page. The request waits under a random id until the password comes back. */
  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    const resource = params.resource ?? this.options.resource; // clients that send no resource get the /mcp one
    if (!sameUrl(resource, this.options.resource)) {
      throw new InvalidTargetError(`This server only issues tokens for ${this.options.resource.href}`);
    }
    this.sweep();
    if (this.pending.size >= MAX_PENDING) throw new InvalidRequestError("Too many open sign-in pages, try again later");
    const id = newSecret();
    this.pending.set(id, { client, params, resource, expiresAt: this.now() + LOGIN_PAGE_TTL });
    sendLoginPage(res, { id, client, redirectUri: params.redirectUri, action: this.options.loginPath ?? "/login", askName: this.multiUser });
  }

  /** True when sign-in asks for a name as well as a password (GATEWAY_MULTI_USER). */
  get multiUser(): boolean {
    return Boolean(this.options.users);
  }

  /**
   * Who is signing in. With multi-user mode off, only the owner password counts and `name` is ignored
   * (today's behaviour). With it on, the name picks the user, and the answer is their id. Used by the
   * OAuth login page and the accounts page alike, so both share the per-name limit.
   */
  signIn(name: string, password: string): { subject: string } | { error: string } {
    const users = this.options.users;
    if (!users) return this.checkPassword(password) ? { subject: OWNER } : { error: "Wrong password." };
    const clean = normalizeName(name);
    const wait = this.nameLimit.waitFor(clean);
    if (wait > 0) {
      const minutes = Math.ceil(wait / MINUTE);
      return { error: `Too many wrong tries for this name. Wait ${minutes} minute${minutes === 1 ? "" : "s"} and try again.` };
    }
    const user = users.check(clean, password);
    if (!user) {
      this.nameLimit.failed(clean);
      return { error: WRONG_NAME_OR_PASSWORD };
    }
    this.nameLimit.succeeded(clean);
    return { subject: user.id };
  }

  /**
   * Step 2: the login form came back. On the right name and password, returns where to send the
   * browser (the app's callback with a one-time code). On a wrong one, returns an error and the
   * page can be tried again. `name` only counts in multi-user mode.
   */
  completeLogin(pendingId: string, name: string, password: string): { redirect: string } | { error: string } {
    const request = this.pending.get(pendingId);
    if (!request || request.expiresAt < this.now()) {
      this.pending.delete(pendingId);
      return { error: "This sign-in page expired. Go back to the app and connect again." };
    }
    const who = this.signIn(name, password);
    if ("error" in who) return who;
    this.pending.delete(pendingId);

    const code = newSecret();
    this.codes.set(key(code), {
      clientId: request.client.client_id,
      challenge: request.params.codeChallenge,
      redirectUri: request.params.redirectUri,
      resource: request.resource,
      scopes: request.params.scopes ?? [],
      subject: who.subject,
      expiresAt: this.now() + CODE_TTL,
    });
    const target = new URL(request.params.redirectUri);
    target.searchParams.set("code", code);
    if (request.params.state !== undefined) target.searchParams.set("state", request.params.state);
    return { redirect: target.href };
  }

  /** True when this is the owner password. */
  checkPassword(password: string): boolean {
    return this.passwordCheck(password);
  }

  /** Look up a pending login (for re-showing the page after a wrong password). */
  pendingRequest(pendingId: string) {
    const request = this.pending.get(pendingId);
    return request && request.expiresAt >= this.now() ? request : undefined;
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, authorizationCode: string): Promise<string> {
    return this.validCode(client, authorizationCode).challenge;
  }

  /** Step 3: the app trades the code (already PKCE-checked by the router) for tokens. Codes work once. */
  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string,
    resource?: URL,
  ): Promise<OAuthTokens> {
    const code = this.validCode(client, authorizationCode);
    this.codes.delete(key(authorizationCode));
    if (!this.mayUse(code.subject)) throw new InvalidGrantError("Invalid or expired authorization code");
    if (redirectUri !== undefined && redirectUri !== code.redirectUri) throw new InvalidGrantError("redirect_uri does not match");
    if (resource && !sameUrl(resource, code.resource)) throw new InvalidTargetError("resource does not match");
    return this.issue(client.client_id, code.scopes, code.resource, code.subject);
  }

  /** Refresh tokens rotate: each one works once and comes back with a new one. */
  async exchangeRefreshToken(
    client: OAuthClientInformationFull,
    refreshToken: string,
    scopes?: string[],
    resource?: URL,
  ): Promise<OAuthTokens> {
    const stored = this.tokens.get(key(refreshToken));
    if (!stored || stored.kind !== "refresh" || stored.clientId !== client.client_id || stored.expiresAt < this.now()) {
      throw new InvalidGrantError("Invalid refresh token");
    }
    if (!this.mayUse(stored.subject)) throw new InvalidGrantError("Invalid refresh token");
    if (resource && !sameUrl(resource, stored.resource)) throw new InvalidTargetError("resource does not match");
    if (scopes?.some((s) => !stored.scopes.includes(s))) throw new InvalidGrantError("Can't widen scopes on refresh");
    this.tokens.delete(key(refreshToken));
    return this.issue(client.client_id, scopes ?? stored.scopes, stored.resource, stored.subject);
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const stored = this.tokens.get(key(token));
    if (!stored || stored.kind !== "access" || stored.expiresAt < this.now()) throw new InvalidTokenError("Invalid or expired token");
    if (!this.mayUse(stored.subject)) throw new InvalidTokenError("Invalid or expired token");
    return {
      token,
      clientId: stored.clientId,
      scopes: stored.scopes,
      expiresAt: Math.floor(stored.expiresAt / 1000),
      resource: stored.resource,
      extra: { subject: stored.subject },
    };
  }

  async revokeToken(client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    const stored = this.tokens.get(key(request.token));
    if (stored?.clientId === client.client_id) {
      this.tokens.delete(key(request.token));
      this.save();
    }
  }

  /** Forgets every token and one-time code of a user (a removed person). Returns how many tokens went. */
  revokeUser(subject: string): number {
    let count = 0;
    for (const [k, token] of this.tokens) {
      if (token.subject === subject) {
        this.tokens.delete(k);
        count++;
      }
    }
    for (const [k, code] of this.codes) if (code.subject === subject) this.codes.delete(k);
    this.save();
    return count;
  }

  /** How many saved tokens a user has (tests and the People section). */
  tokenCount(subject: string): number {
    return [...this.tokens.values()].filter((t) => t.subject === subject).length;
  }

  /**
   * Whether a token's user may still get in. Multi-user mode: only users still on the list, so a
   * removed user's tokens stop at once. Off: only the owner, so switching the mode off locks other
   * users out without deleting anything.
   */
  private mayUse(subject: string): boolean {
    const users = this.options.users;
    return users ? users.exists(subject) : subject === OWNER;
  }

  private validCode(client: OAuthClientInformationFull, authorizationCode: string): Code {
    const code = this.codes.get(key(authorizationCode));
    if (!code || code.clientId !== client.client_id || code.expiresAt < this.now()) {
      throw new InvalidGrantError("Invalid or expired authorization code");
    }
    return code;
  }

  private issue(clientId: string, scopes: string[], resource: URL, subject: string): OAuthTokens {
    const access = newSecret();
    const refresh = newSecret();
    const now = this.now();
    this.tokens.set(key(access), { kind: "access", clientId, scopes, resource, subject, expiresAt: now + ACCESS_TOKEN_TTL });
    this.tokens.set(key(refresh), { kind: "refresh", clientId, scopes, resource, subject, expiresAt: now + REFRESH_TOKEN_TTL });
    this.save(); // also covers the refresh token that exchangeRefreshToken just removed
    return {
      access_token: access,
      token_type: "Bearer",
      expires_in: ACCESS_TOKEN_TTL / 1000,
      refresh_token: refresh,
      ...(scopes.length ? { scope: scopes.join(" ") } : {}),
    };
  }

  /** Drop expired entries. Cheap enough to run on every new login page or registration. */
  private sweep() {
    const now = this.now();
    const tokensBefore = this.tokens.size;
    for (const map of [this.pending, this.codes, this.tokens] as Map<string, { expiresAt: number }>[]) {
      for (const [k, v] of map) if (v.expiresAt < now) map.delete(k);
    }
    if (this.tokens.size !== tokensBefore) this.save();
  }

  private load() {
    const state = this.options.state?.load();
    if (!state) return;
    const now = this.now();
    for (const client of state.clients) this.clients.set(client.client_id, client);
    for (const { hash: k, resource, ...token } of state.tokens) {
      if (token.expiresAt >= now) this.tokens.set(k, { ...token, resource: new URL(resource) });
    }
  }

  private save() {
    if (!this.options.state) return;
    this.options.state.save({
      v: 1,
      clients: [...this.clients.values()],
      tokens: [...this.tokens].map(([k, t]) => ({ ...t, hash: k, resource: t.resource.href })),
    });
  }
}

export const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

export function sendLoginPage(
  res: Response,
  page: { id: string; client: OAuthClientInformationFull; redirectUri: string; action: string; error?: string; askName?: boolean },
  status = 200,
) {
  const app = escapeHtml(page.client.client_name || "An app");
  const host = escapeHtml(new URL(page.redirectUri).host);
  const error = page.error ? `<p class="error">${escapeHtml(page.error)}</p>` : "";
  res
    .status(status)
    .set({
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      // No form-action here on purpose: Chrome applies it to the redirect back to the app.
      "Content-Security-Policy": "default-src 'none'; img-src data:; style-src 'unsafe-inline'; frame-ancestors 'none'",
    })
    .send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign in to MCP Account Switcher</title>
<link rel="icon" href="${FAVICON}">
<style>
body{font-family:system-ui,sans-serif;max-width:26rem;margin:4rem auto;padding:0 1rem;line-height:1.5}
input,button{font:inherit;width:100%;padding:.6rem;margin-top:.5rem;box-sizing:border-box}
button{cursor:pointer}.error{color:#b00020}.small{color:#666;font-size:.9rem}
</style></head><body>
<h1>MCP Account Switcher</h1>
<p><strong>${app}</strong> wants to use your gateway. After you sign in you'll go back to <strong>${host}</strong>.</p>
${error}
<form method="post" action="${escapeHtml(page.action)}">
<input type="hidden" name="request" value="${escapeHtml(page.id)}">
${
  page.askName
    ? `<label>Name<input name="name" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="32" required autofocus></label>
<label>Password<input type="password" name="password" autocomplete="current-password" required></label>`
    : `<label>Owner password<input type="password" name="password" autocomplete="current-password" required autofocus></label>`
}
<button type="submit">Allow</button>
</form>
<p class="small">Only continue if you just asked ${app} to connect.</p>
</body></html>`);
}
