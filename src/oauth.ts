import { randomBytes } from "node:crypto";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import { AccountError } from "./accounts.js";
import type { StoredAuth, TokenStore } from "./tokenStore.js";
import { addSecret } from "./redact.js";
import type { OwnClient } from "./config.js";

/** The fixed local address the browser comes back to after you approve a login. */
export const DEFAULT_LOGIN_PORT = 33418;
export const redirectUrlFor = (port: number) => `http://127.0.0.1:${port}/callback`;

/**
 * Connects the MCP SDK's OAuth flow to our token store, for one (tool, account).
 * The SDK does the hard parts: discovery, dynamic client registration, PKCE,
 * the token exchange and refreshing. We only say where things are saved.
 *
 * With `onRedirect` (during `mcp-gateway login`) it opens the browser.
 * Without it (inside the running gateway) a needed login is an error, never a surprise popup.
 */
export class GatewayOAuthProvider implements OAuthClientProvider {
  private readonly stateValue = randomBytes(16).toString("hex");

  constructor(
    private readonly tool: string,
    private readonly account: string,
    private readonly store: TokenStore,
    private readonly options: {
      redirectUrl?: string;
      onRedirect?: (url: URL) => void | Promise<void>;
      /** Extra query parameters for the login page, e.g. Google's access_type=offline. */
      authParams?: Record<string, string>;
    } = {},
  ) {}

  get redirectUrl(): string {
    return this.options.redirectUrl ?? redirectUrlFor(DEFAULT_LOGIN_PORT);
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: "mcp-account-switcher",
      redirect_uris: [this.redirectUrl],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
  }

  state(): string {
    return this.stateValue;
  }

  clientInformation(): OAuthClientInformationMixed | undefined {
    return this.load().client;
  }

  saveClientInformation(client: OAuthClientInformationMixed): void {
    this.update({ client });
  }

  tokens(): OAuthTokens | undefined {
    const tokens = this.load().tokens;
    addSecret(tokens?.access_token);
    addSecret(tokens?.refresh_token);
    return tokens;
  }

  saveTokens(tokens: OAuthTokens): void {
    addSecret(tokens.access_token);
    addSecret(tokens.refresh_token);
    this.update({ tokens });
  }

  async redirectToAuthorization(url: URL): Promise<void> {
    if (!this.options.onRedirect) {
      throw new AccountError(
        `Account "${this.account}" for "${this.tool}" needs to log in again. Run: mcp-gateway login ${this.tool} ${this.account}`,
      );
    }
    for (const [key, value] of Object.entries(this.options.authParams ?? {})) url.searchParams.set(key, value);
    await this.options.onRedirect(url);
  }

  saveCodeVerifier(codeVerifier: string): void {
    this.update({ codeVerifier });
  }

  codeVerifier(): string {
    const verifier = this.load().codeVerifier;
    if (!verifier) throw new Error("No PKCE code verifier saved. Start the login again.");
    return verifier;
  }

  invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery"): void {
    if (scope === "all") {
      this.store.delete(this.tool, this.account);
      return;
    }
    const current = this.load();
    if (scope === "client") delete current.client;
    if (scope === "tokens") delete current.tokens;
    if (scope === "verifier") delete current.codeVerifier;
    this.store.set(this.tool, this.account, current);
  }

  private load(): StoredAuth {
    return this.store.get(this.tool, this.account) ?? {};
  }

  private update(patch: Partial<StoredAuth>): void {
    this.store.set(this.tool, this.account, { ...this.load(), ...patch });
  }
}

/**
 * Clear old tokens before a new login. With your own OAuth client it is saved with the login (so
 * refreshes use it too); otherwise a registered client is kept only if it was made for this redirect.
 */
export function prepareLogin(store: TokenStore, tool: string, account: string, redirectUrl: string, own?: OwnClient): void {
  if (own) {
    addSecret(own.client.client_secret);
    store.set(tool, account, { client: own.client });
    return;
  }
  const previous = store.get(tool, account) ?? {};
  const client =
    previous.client && "redirect_uris" in previous.client &&
    (previous.client.redirect_uris as string[] | undefined)?.includes(redirectUrl)
      ? previous.client
      : undefined;
  store.set(tool, account, client ? { client } : {});
}

/** Your own OAuth clients' secrets, by tool (remote mode keeps them in an encrypted file). */
export interface ClientSecrets {
  get(tool: string): string | undefined;
  set(tool: string, secret: string): void;
  delete(tool: string): void;
}

export function memoryClientSecrets(): ClientSecrets {
  const map = new Map<string, string>();
  return { get: (t) => map.get(t), set: (t, v) => void map.set(t, v), delete: (t) => void map.delete(t) };
}
