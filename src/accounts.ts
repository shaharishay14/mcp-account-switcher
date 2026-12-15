/**
 * Account store: which accounts exist for each tool, and which one is active.
 *
 *   accounts["gmail"]["work"]     -> credentials
 *   accounts["gmail"]["personal"] -> credentials
 *   active["gmail"]               -> "work"
 *
 * M1 keeps everything in memory. M4 fills it from the login flow and
 * M5 moves the secrets into the OS keychain.
 */

/** How the gateway proves who it is to an upstream server. */
export type Credentials =
  | { type: "oauth" } // tokens live in the token store, filled by `mcp-gateway login`
  | { type: "header"; headers: Record<string, string> }
  | { type: "env"; env: Record<string, string> }
  | { type: "none" };

/** What getCredentials hands back: the credentials plus the account they belong to. */
export interface ResolvedAccount {
  tool: string;
  account: string;
  credentials: Credentials;
}

/** Thrown for unknown tools, unknown accounts, or a tool with no active account. */
export class AccountError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AccountError";
  }
}

export class AccountStore {
  private readonly accounts = new Map<string, Map<string, Credentials>>();
  private readonly active = new Map<string, string>();

  /** Add (or replace) an account. The first account added for a tool becomes its active one. */
  addAccount(tool: string, name: string, credentials: Credentials): void {
    let byName = this.accounts.get(tool);
    if (!byName) {
      byName = new Map();
      this.accounts.set(tool, byName);
    }
    byName.set(name, structuredClone(credentials));
    if (!this.active.has(tool)) this.active.set(tool, name);
  }

  /** Remove an account. If it was active, the next remaining account becomes active. */
  removeAccount(tool: string, name: string): void {
    const byName = this.requireAccount(tool, name);
    byName.delete(name);
    if (byName.size === 0) {
      this.accounts.delete(tool);
      this.active.delete(tool);
    } else if (this.active.get(tool) === name) {
      this.active.set(tool, byName.keys().next().value as string);
    }
  }

  /** Tool names that have at least one account, sorted. */
  listTools(): string[] {
    return [...this.accounts.keys()].sort();
  }

  /** Account names for one tool, in the order they were added. */
  listAccounts(tool: string): string[] {
    return [...this.requireTool(tool).keys()];
  }

  /** The active account name for a tool. */
  getActive(tool: string): string {
    this.requireTool(tool);
    const name = this.active.get(tool);
    if (!name) throw new AccountError(`No active account for "${tool}".`);
    return name;
  }

  /** Make `name` the active account for `tool`. This is the "context switcher". */
  switchAccount(tool: string, name: string): void {
    this.requireAccount(tool, name);
    this.active.set(tool, name);
  }

  /**
   * Credentials for a call. Uses `override` if given (a per-call `account` argument),
   * otherwise the active account. An override never changes the active account.
   */
  getCredentials(tool: string, override?: string): ResolvedAccount {
    const account = override ?? this.getActive(tool);
    const credentials = this.requireAccount(tool, account).get(account) as Credentials;
    return { tool, account, credentials: structuredClone(credentials) };
  }

  /**
   * Take the accounts of `fresh` (built from a changed config), keeping this store's active
   * account for each tool where that account still exists.
   */
  syncFrom(fresh: AccountStore, renames: Array<{ tool: string; from: string; to: string }> = []): void {
    const previous = new Map(this.active);
    // An account that was renamed stays active under its new name.
    for (const r of renames) if (previous.get(r.tool) === r.from) previous.set(r.tool, r.to);
    this.accounts.clear();
    this.active.clear();
    for (const tool of fresh.listTools()) {
      for (const name of fresh.listAccounts(tool)) {
        this.addAccount(tool, name, fresh.getCredentials(tool, name).credentials);
      }
      const kept = previous.get(tool);
      this.active.set(tool, kept && this.accounts.get(tool)?.has(kept) ? kept : fresh.getActive(tool));
    }
  }

  private requireTool(tool: string): Map<string, Credentials> {
    const byName = this.accounts.get(tool);
    if (!byName) {
      const known = this.listTools();
      throw new AccountError(
        `Unknown tool "${tool}". Known tools: ${known.length ? known.join(", ") : "(none)"}.`,
      );
    }
    return byName;
  }

  private requireAccount(tool: string, name: string): Map<string, Credentials> {
    const byName = this.requireTool(tool);
    if (!byName.has(name)) {
      throw new AccountError(
        `Unknown account "${name}" for "${tool}". Available: ${[...byName.keys()].join(", ")}.`,
      );
    }
    return byName;
  }
}
