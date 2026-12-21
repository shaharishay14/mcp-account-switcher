import { createHash, hkdfSync } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { AuthState, AuthStateStore } from "./authServer.js";
import type { GatewayConfig } from "./config.js";
import { EncryptedJsonFile } from "./encryptedJson.js";
import type { ConfigSaver } from "./liveConfig.js";
import type { ClientSecrets } from "./oauth.js";
import type { OwnerStore } from "./owner.js";
import { EncryptedFileTokenStore } from "./secureStore.js";
import { gatewayHome, type TokenStore } from "./tokenStore.js";
import { OWNER_ID, type UserListStore, type UserRecord } from "./users.js";

export const MIN_SECRET_LENGTH = 32;
const SECRET_NAME = "GATEWAY_SECRET";

/**
 * Everything remote mode keeps on disk, all encrypted with a key from GATEWAY_SECRET:
 *
 *   <GATEWAY_HOME>/remote/auth.enc                   apps that connected, and their tokens (hashed)
 *   <GATEWAY_HOME>/remote/config.enc                 tools and accounts, as edited on the accounts page (and Shopify store keys)
 *   <GATEWAY_HOME>/remote/users.enc                  who can sign in when multi-user mode is on (M9)
 *   <GATEWAY_HOME>/remote/users/<user id>/tokens.enc  that user's upstream logins (Supabase, Gmail, ...)
 *   <GATEWAY_HOME>/remote/users/<user id>/config.enc  that user's tools and accounts (M9c, not the owner)
 *   <GATEWAY_HOME>/remote/users/<user id>/clients.enc that user's own OAuth client secrets (M9c, not the owner)
 *
 * Each user has their own files, so one user's logins are never in another's. The owner keeps the
 * files it had before multi-user mode (config.enc, clients.enc at the top), so nothing moves.
 *
 * Keys: the owner's files use GATEWAY_SECRET as before. Every other user's files use a key made with
 * HKDF-SHA256 from GATEWAY_SECRET and the user id, so a file copied into another user's folder fails
 * to open.
 */
export class RemoteState {
  readonly dir: string;
  readonly auth: AuthStateStore;
  readonly config: ConfigSaver;
  readonly clients: ClientSecrets;
  readonly owner: OwnerStore;
  readonly userList: UserListStore;
  private readonly users = new Map<string, EncryptedFileTokenStore>();

  constructor(
    private readonly secret: string,
    dir?: string,
  ) {
    if (secret.length < MIN_SECRET_LENGTH) {
      throw new Error(`${SECRET_NAME} must be at least ${MIN_SECRET_LENGTH} characters.`);
    }
    this.dir = dir ?? join(gatewayHome(), "remote");
    const file = new EncryptedJsonFile<AuthState>(secret, join(this.dir, "auth.enc"), SECRET_NAME);
    this.auth = { load: () => file.read(), save: (state) => file.write(state) };
    const configFile = new EncryptedJsonFile<GatewayConfig>(secret, join(this.dir, "config.enc"), SECRET_NAME);
    this.config = { load: () => configFile.read(), save: (config) => configFile.write(config) };
    const ownerFile = new EncryptedJsonFile<{ salt: string; hash: string }>(secret, join(this.dir, "owner.enc"), SECRET_NAME);
    this.owner = { load: () => ownerFile.read(), save: (saved) => ownerFile.write(saved) };
    const usersFile = new EncryptedJsonFile<UserRecord[]>(secret, join(this.dir, "users.enc"), SECRET_NAME);
    this.userList = { load: () => usersFile.read(), save: (users) => usersFile.write(users) };
    this.clients = clientSecretsFile(new EncryptedJsonFile<Record<string, string>>(secret, join(this.dir, "clients.enc"), SECRET_NAME));
  }

  /** The upstream logins of one signed-in user. */
  tokensFor(user: string): TokenStore {
    if (!user) throw new Error("No user given for the token store.");
    let store = this.users.get(user);
    if (!store) {
      store = new EncryptedFileTokenStore(this.keyFor(user), join(this.userFolder(user), "tokens.enc"), SECRET_NAME);
      this.users.set(user, store);
    }
    return store;
  }

  /**
   * A user's own tools, accounts and OAuth client secrets (M9c). The owner gets the files at the top
   * (config.enc, clients.enc), exactly as before multi-user mode.
   */
  workspaceFor(user: string): { config: ConfigSaver; clients: ClientSecrets } {
    if (!user) throw new Error("No user given for the workspace.");
    if (user === OWNER_ID) return { config: this.config, clients: this.clients };
    const key = this.keyFor(user);
    const configFile = new EncryptedJsonFile<GatewayConfig>(key, join(this.userFolder(user), "config.enc"), SECRET_NAME);
    return {
      config: { load: () => configFile.read(), save: (config) => configFile.write(config) },
      clients: clientSecretsFile(new EncryptedJsonFile<Record<string, string>>(key, join(this.userFolder(user), "clients.enc"), SECRET_NAME)),
    };
  }

  /** Deletes everything kept for a removed user: their folder with logins, tools and client secrets. */
  removeUser(user: string): void {
    if (!user || user === OWNER_ID) throw new Error("The owner's files can't be removed.");
    this.users.delete(user);
    rmSync(this.userFolder(user), { recursive: true, force: true });
  }

  /** Folder of one user's files. */
  userFolder(user: string): string {
    return join(this.dir, "users", userDir(user));
  }

  /** The owner keeps GATEWAY_SECRET (so today's files still open); everyone else gets their own key. */
  private keyFor(user: string): string {
    if (user === OWNER_ID) return this.secret;
    return Buffer.from(hkdfSync("sha256", this.secret, HKDF_SALT, `user:${user}`, 32)).toString("base64");
  }
}

const HKDF_SALT = "mcp-account-switcher/user-files/v1";

/** OAuth client secrets by tool, in one encrypted file. */
function clientSecretsFile(file: EncryptedJsonFile<Record<string, string>>): ClientSecrets {
  const clients = () => file.read() ?? {};
  return {
    get: (tool) => (Object.hasOwn(clients(), tool) ? clients()[tool] : undefined),
    set: (tool, value) => file.write({ ...clients(), [tool]: value }),
    delete: (tool) => {
      const rest = clients();
      delete rest[tool];
      file.write(rest);
    },
  };
}

/** A folder name for a user id that is always safe on disk, whatever characters the id has. */
const userDir = (user: string) => createHash("sha256").update(user).digest("hex").slice(0, 32);
