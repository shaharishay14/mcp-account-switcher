import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Entry, findCredentials } from "@napi-rs/keyring";
import { EncryptedJsonFile } from "./encryptedJson.js";
import { gatewayHome, key, type StoredAuth, type TokenStore } from "./tokenStore.js";

/** The keychain entries are filed under this service name. */
const KEYCHAIN_SERVICE = "mcp-account-switcher";

/** The few things we need from a keychain. Tests pass a fake one. */
export interface Keychain {
  get(name: string): string | null;
  set(name: string, value: string): void;
  delete(name: string): boolean;
  names(): string[];
}

/** The real OS keychain: Keychain on Mac, Credential Manager on Windows, Secret Service on Linux. */
function osKeychain(service = KEYCHAIN_SERVICE): Keychain {
  return {
    get: (name) => new Entry(service, name).getPassword(),
    set: (name, value) => new Entry(service, name).setPassword(value),
    delete: (name) => new Entry(service, name).deletePassword(),
    names: () => findCredentials(service).map((c) => c.account),
  };
}

const splitKey = (k: string) => {
  const [tool, ...rest] = k.split("/");
  return { tool: tool as string, account: rest.join("/") };
};

/**
 * One keychain entry per account: name "gmail/work", secret = the JSON of its tokens.
 * Nothing is cached, so a `login` in your terminal is seen at once by a running gateway.
 */
export class KeychainTokenStore implements TokenStore {
  readonly kind = "the OS keychain";
  constructor(private readonly keychain: Keychain = osKeychain()) {}

  get(tool: string, account: string): StoredAuth | undefined {
    const raw = this.keychain.get(key(tool, account));
    return raw ? (JSON.parse(raw) as StoredAuth) : undefined;
  }

  set(tool: string, account: string, value: StoredAuth): void {
    this.keychain.set(key(tool, account), JSON.stringify(value));
  }

  delete(tool: string, account: string): boolean {
    return this.keychain.delete(key(tool, account));
  }

  list(): Array<{ tool: string; account: string }> {
    return this.keychain.names().filter((n) => n.includes("/")).sort().map(splitKey);
  }
}

/**
 * The fallback when there is no keychain (servers, containers): one file, encrypted with
 * AES-256-GCM. The key comes from your passphrase (GATEWAY_PASSPHRASE) through scrypt.
 * The passphrase itself is never saved. Remote mode uses one of these per user, keyed by GATEWAY_SECRET.
 */
export class EncryptedFileTokenStore implements TokenStore {
  readonly kind = "the encrypted token file";
  private readonly file: EncryptedJsonFile<Record<string, StoredAuth>>;

  constructor(
    passphrase: string,
    readonly path: string = join(gatewayHome(), "tokens.enc"),
    secretName = "GATEWAY_PASSPHRASE",
  ) {
    if (!passphrase) throw new Error("The encrypted token file needs a passphrase.");
    this.file = new EncryptedJsonFile(passphrase, path, secretName);
  }

  get(tool: string, account: string): StoredAuth | undefined {
    return this.readAll()[key(tool, account)];
  }

  set(tool: string, account: string, value: StoredAuth): void {
    this.file.write({ ...this.readAll(), [key(tool, account)]: value });
  }

  delete(tool: string, account: string): boolean {
    const all = this.readAll();
    if (!(key(tool, account) in all)) return false;
    delete all[key(tool, account)];
    this.file.write(all);
    return true;
  }

  list(): Array<{ tool: string; account: string }> {
    return Object.keys(this.readAll()).sort().map(splitKey);
  }

  private readAll(): Record<string, StoredAuth> {
    return this.file.read() ?? {};
  }
}

/** Used when there is neither a keychain nor a passphrase: reads find nothing, saving explains what to do. */
export class NoSecureStore implements TokenStore {
  readonly kind = "nowhere";
  constructor(readonly reason: string) {}
  get(): StoredAuth | undefined {
    return undefined;
  }
  set(): void {
    throw new Error(
      `Can't save tokens: ${this.reason}. Set GATEWAY_PASSPHRASE to keep them in an encrypted file instead.`,
    );
  }
  delete(): boolean {
    return false;
  }
  list(): Array<{ tool: string; account: string }> {
    return [];
  }
}

export interface OpenOptions {
  env?: NodeJS.ProcessEnv;
  /** The keychain to try. Defaults to the OS one. `null` means "no keychain here" (tests). */
  keychain?: Keychain | null;
  /** Where to print notes. Defaults to stderr, which never mixes with MCP messages. */
  log?: (line: string) => void;
}

/**
 * Pick where tokens live:
 * 1. the OS keychain, if it works here (unless GATEWAY_TOKEN_STORE=file)
 * 2. else an encrypted file, if GATEWAY_PASSPHRASE is set
 * 3. else nowhere: logins fail with a message saying how to fix it
 * Never a plaintext file. Logins saved by M4 in plaintext tokens.json are moved over, then the file is deleted.
 */
export function openTokenStore(options: OpenOptions = {}): TokenStore & { kind: string } {
  const env = options.env ?? process.env;
  const log = options.log ?? ((line: string) => console.error(line));
  const home = gatewayHome(env);
  const keychain = options.keychain === undefined ? osKeychain() : options.keychain;

  let store: (TokenStore & { kind: string }) | undefined;
  let keychainProblem = "no OS keychain is available";
  if (keychain && env.GATEWAY_TOKEN_STORE !== "file") {
    try {
      // A full write/read/delete, because some systems allow a read but refuse a write.
      keychain.set("__probe__", "ok");
      const ok = keychain.get("__probe__") === "ok";
      keychain.delete("__probe__");
      if (!ok) throw new Error("it didn't keep a test value");
      store = new KeychainTokenStore(keychain);
    } catch (err) {
      keychainProblem = `the OS keychain isn't available (${err instanceof Error ? err.message : String(err)})`;
    }
  }
  if (!store && env.GATEWAY_PASSPHRASE) {
    store = new EncryptedFileTokenStore(env.GATEWAY_PASSPHRASE, join(home, "tokens.enc"));
  }
  if (!store) return new NoSecureStore(keychainProblem);

  migratePlaintextFile(join(home, "tokens.json"), store, log);
  return store;
}

/** Move logins from M4's plaintext tokens.json into the secure store, then delete the file. */
function migratePlaintextFile(
  path: string,
  store: TokenStore & { kind: string },
  log: (line: string) => void,
): number {
  if (!existsSync(path)) return 0;
  const entries = Object.entries(JSON.parse(readFileSync(path, "utf8")) as Record<string, StoredAuth>);
  for (const [k, value] of entries) {
    const { tool, account } = splitKey(k);
    store.set(tool, account, value);
  }
  rmSync(path); // only after every login was saved
  log(`Moved ${entries.length} saved login(s) from ${path} into ${store.kind} and deleted the plaintext file.`);
  return entries.length;
}
