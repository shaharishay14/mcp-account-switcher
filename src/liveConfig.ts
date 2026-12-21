import { accountName, ConfigError, validateConfig, type GatewayConfig, type UpstreamConfig } from "./config.js";

/** Where the config is saved between restarts (remote mode: an encrypted file). */
export interface ConfigSaver {
  load(): GatewayConfig | undefined;
  save(config: GatewayConfig): void;
}

/** What changed, so open upstream connections and saved logins can follow. */
export type ConfigChange =
  | { kind: "tool-added"; tool: string }
  | { kind: "tool-removed"; tool: string; accounts: string[] }
  | { kind: "account-added"; tool: string; account: string }
  | { kind: "account-removed"; tool: string; account: string }
  | { kind: "default-changed"; tool: string; account: string }
  | { kind: "account-renamed"; tool: string; from: string; to: string };

/** One rename, tagged with the config version it produced, so account stores can follow it. */
export interface AccountRename {
  version: number;
  tool: string;
  from: string;
  to: string;
}

/**
 * Auth types the page can set up for any URL. Header and env accounts hold secrets, so they stay in the
 * config file, except a store preset's accounts (Shopify), which the page adds with `addCommandTool`.
 */
export const PAGE_AUTH = ["oauth", "none"] as const;
export type PageAuth = (typeof PAGE_AUTH)[number];

const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;

/** Tool and account names: letters, digits, - and _, up to 40 characters, and never "__" (used in tool names). */
export function checkName(kind: "Tool" | "Account", name: string): string {
  const trimmed = name.trim();
  if (!NAME.test(trimmed) || trimmed.includes("__")) {
    throw new ConfigError(`${kind} name "${trimmed}" isn't allowed. Use letters, digits, - and _ (up to 40), no "__".`);
  }
  return trimmed;
}

/** The upstream's address: https, or http only on this machine (for local servers and tests). */
export function checkUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new ConfigError(`"${raw.trim()}" isn't a valid URL.`);
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new ConfigError("The server URL must start with https:// (http:// only for localhost).");
  }
  if (url.username || url.password) throw new ConfigError("Don't put a password in the URL.");
  return url.href;
}

/**
 * The gateway's config, changeable while it runs (M8a). The accounts page adds and removes tools and
 * accounts here instead of in gateway.config.yaml.
 *
 * Everything that reads the config (the upstream pools, each MCP session) holds the same
 * `config.upstreams` object, and this class changes that object in place. `version` goes up on
 * every change, so a session knows to reload its accounts and tool list.
 */
export class LiveConfig {
  readonly config: GatewayConfig;
  private v = 0;
  private readonly renames: AccountRename[] = [];
  private readonly listeners = new Set<(change: ConfigChange) => void | Promise<void>>();

  /**
   * `initial` is the config file's content. With a saver that already holds a config, the saved one
   * wins: the file is only an import for the first start.
   */
  constructor(
    initial: GatewayConfig,
    private readonly saver?: ConfigSaver,
  ) {
    const saved = saver?.load();
    this.config = validateConfig(structuredClone(saved ?? initial));
    this.importedFromFile = !saved;
    if (!saved) saver?.save(this.config);
  }

  /** True when this start copied the config file into the saved config (the first start). */
  readonly importedFromFile: boolean;

  get version(): number {
    return this.v;
  }

  onChange(listener: (change: ConfigChange) => void | Promise<void>): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Add an HTTP MCP server with its first account. */
  async addTool(
    rawTool: string,
    rawUrl: string,
    auth: PageAuth,
    rawAccount: string,
    extras: { write_tools?: string[]; oauth?: { client_id: string; scopes: string[]; params: Record<string, string> } } = {},
  ): Promise<string> {
    const tool = checkName("Tool", rawTool);
    const account = checkName("Account", rawAccount);
    if (!PAGE_AUTH.includes(auth)) throw new ConfigError(`Auth must be one of: ${PAGE_AUTH.join(", ")}.`);
    if (Object.hasOwn(this.config.upstreams, tool)) throw new ConfigError(`There's already a tool called "${tool}".`);
    const upstream = {
      url: checkUrl(rawUrl),
      auth,
      accounts: [account],
      write_tools: extras.write_tools ?? [],
      ...(extras.oauth ? { oauth: extras.oauth } : {}),
    };
    await this.apply((next) => {
      next.upstreams[tool] = upstream as UpstreamConfig;
    }, { kind: "tool-added", tool });
    return tool;
  }

  /**
   * Add a server the gateway runs itself (a store preset), with its first account and that account's
   * keys as environment variables. The keys stay in the saved config, which is encrypted in remote mode.
   */
  async addCommandTool(
    rawTool: string,
    command: { command: string; args: string[] },
    rawAccount: string,
    env: Record<string, string>,
    extras: { write_tools?: string[] } = {},
  ): Promise<string> {
    const tool = checkName("Tool", rawTool);
    const account = checkName("Account", rawAccount);
    if (Object.hasOwn(this.config.upstreams, tool)) throw new ConfigError(`There's already a tool called "${tool}".`);
    const upstream = {
      command: command.command,
      args: [...command.args],
      auth: "env",
      accounts: [{ name: account, env: { ...env } }],
      write_tools: extras.write_tools ?? [],
    };
    await this.apply((next) => {
      next.upstreams[tool] = upstream as UpstreamConfig;
    }, { kind: "tool-added", tool });
    return tool;
  }

  /** Add an account with its own keys to a tool whose accounts use env (a store preset). */
  async addEnvAccount(tool: string, rawAccount: string, env: Record<string, string>): Promise<string> {
    const upstream = this.require(tool);
    const account = checkName("Account", rawAccount);
    if (upstream.auth !== "env") throw new ConfigError(`"${tool}" accounts don't take keys here.`);
    if (upstream.accounts.map(accountName).includes(account)) {
      throw new ConfigError(`"${tool}" already has an account called "${account}".`);
    }
    await this.apply((next) => {
      next.upstreams[tool]?.accounts.push({ name: account, env: { ...env } });
    }, { kind: "account-added", tool, account });
    return account;
  }

  /** The saved keys of every account of a tool (to reuse a client secret). Never shown on the page. */
  envOf(tool: string): Record<string, string>[] {
    const upstream = this.require(tool);
    return upstream.accounts.flatMap((a) => (typeof a === "object" && a.env ? [a.env] : []));
  }

  async removeTool(tool: string): Promise<void> {
    const upstream = this.require(tool);
    const accounts = upstream.accounts.map(accountName);
    await this.apply((next) => {
      delete next.upstreams[tool];
    }, { kind: "tool-removed", tool, accounts });
  }

  async addAccount(tool: string, rawAccount: string): Promise<string> {
    const upstream = this.require(tool);
    const account = checkName("Account", rawAccount);
    if (!(PAGE_AUTH as readonly string[]).includes(upstream.auth)) {
      throw new ConfigError(`"${tool}" accounts use ${upstream.auth} secrets, so add them in the config file.`);
    }
    if (upstream.accounts.map(accountName).includes(account)) {
      throw new ConfigError(`"${tool}" already has an account called "${account}".`);
    }
    await this.apply((next) => {
      next.upstreams[tool]?.accounts.push(account);
    }, { kind: "account-added", tool, account });
    return account;
  }

  async removeAccount(tool: string, account: string): Promise<void> {
    const upstream = this.require(tool);
    const names = upstream.accounts.map(accountName);
    if (!names.includes(account)) throw new ConfigError(`"${tool}" has no account called "${account}".`);
    if (names.length === 1) throw new ConfigError(`"${account}" is the only account of "${tool}". Remove the tool instead.`);
    await this.apply((next) => {
      const u = next.upstreams[tool] as UpstreamConfig;
      u.accounts = u.accounts.filter((a) => accountName(a) !== account);
      if (u.default === account) delete u.default;
    }, { kind: "account-removed", tool, account });
  }

  async setDefault(tool: string, account: string): Promise<void> {
    const upstream = this.require(tool);
    if (!upstream.accounts.map(accountName).includes(account)) {
      throw new ConfigError(`"${tool}" has no account called "${account}".`);
    }
    await this.apply((next) => {
      (next.upstreams[tool] as UpstreamConfig).default = account;
    }, { kind: "default-changed", tool, account });
  }

  /** Give an account a new name. The page moves its saved login, and open sessions keep it active. */
  async renameAccount(tool: string, from: string, rawTo: string): Promise<string> {
    const upstream = this.require(tool);
    const names = upstream.accounts.map(accountName);
    if (!names.includes(from)) throw new ConfigError(`"${tool}" has no account called "${from}".`);
    const to = checkName("Account", rawTo);
    if (to === from) return to;
    if (names.includes(to)) throw new ConfigError(`"${tool}" already has an account called "${to}".`);
    await this.apply((next) => {
      const u = next.upstreams[tool] as UpstreamConfig;
      u.accounts = u.accounts.map((a) => (accountName(a) !== from ? a : typeof a === "string" ? to : { ...a, name: to }));
      if (u.default === from) u.default = to;
    }, { kind: "account-renamed", tool, from, to }, () => this.renames.push({ version: this.v, tool, from, to }));
    return to;
  }

  /** Renames made after config version `version`, oldest first. */
  renamesSince(version: number): AccountRename[] {
    return this.renames.filter((r) => r.version > version);
  }

  private require(tool: string): UpstreamConfig {
    const upstream = Object.hasOwn(this.config.upstreams, tool) ? this.config.upstreams[tool] : undefined;
    if (!upstream) throw new ConfigError(`There's no tool called "${tool}".`);
    return upstream;
  }

  /** Change a copy, validate it, save it, then swap it into the shared object and tell listeners. */
  private async apply(change: (next: GatewayConfig) => void, event: ConfigChange, record?: () => void): Promise<void> {
    const next = structuredClone(this.config);
    change(next);
    const valid = validateConfig(next);
    this.saver?.save(valid);
    const upstreams = this.config.upstreams;
    for (const key of Object.keys(upstreams)) delete upstreams[key];
    Object.assign(upstreams, valid.upstreams);
    this.v++;
    record?.();
    for (const listener of this.listeners) {
      try {
        await listener(event);
      } catch (err) {
        console.error(`A config change listener failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
}
