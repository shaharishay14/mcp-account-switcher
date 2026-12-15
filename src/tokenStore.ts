import { homedir } from "node:os";
import { join } from "node:path";
import type { OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";

/** Everything the OAuth flow saves for one (tool, account). */
export interface StoredAuth {
  /** Access and refresh tokens. */
  tokens?: OAuthTokens;
  /** The client registration (from dynamic client registration). */
  client?: OAuthClientInformationMixed;
  /** PKCE verifier, only kept while a login is in progress. */
  codeVerifier?: string;
}

/** Where tokens are kept: the OS keychain, an encrypted file, or memory (tests). See secureStore.ts. */
export interface TokenStore {
  get(tool: string, account: string): StoredAuth | undefined;
  set(tool: string, account: string, value: StoredAuth): void;
  delete(tool: string, account: string): boolean;
  list(): Array<{ tool: string; account: string }>;
}

export const key = (tool: string, account: string) => `${tool}/${account}`;

/** Folder for gateway state: $GATEWAY_HOME, else ~/.mcp-account-switcher. */
export function gatewayHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.GATEWAY_HOME ?? join(homedir(), ".mcp-account-switcher");
}

/** Keeps tokens in memory only. Used by tests. */
export class MemoryTokenStore implements TokenStore {
  protected data: Record<string, StoredAuth> = {};

  get(tool: string, account: string): StoredAuth | undefined {
    const value = this.data[key(tool, account)];
    return value ? structuredClone(value) : undefined;
  }

  set(tool: string, account: string, value: StoredAuth): void {
    this.data[key(tool, account)] = structuredClone(value);
  }

  delete(tool: string, account: string): boolean {
    const had = key(tool, account) in this.data;
    delete this.data[key(tool, account)];
    return had;
  }

  list(): Array<{ tool: string; account: string }> {
    return Object.keys(this.data)
      .sort()
      .map((k) => {
        const [tool, ...rest] = k.split("/");
        return { tool: tool as string, account: rest.join("/") };
      });
  }
}

