import { createHash } from "node:crypto";
import { join } from "node:path";
import type { AuthState, AuthStateStore } from "./authServer.js";
import type { GatewayConfig } from "./config.js";
import { EncryptedJsonFile } from "./encryptedJson.js";
import type { ConfigSaver } from "./liveConfig.js";
import type { ClientSecrets } from "./oauth.js";
import type { OwnerStore } from "./owner.js";
import { EncryptedFileTokenStore } from "./secureStore.js";
import { gatewayHome, type TokenStore } from "./tokenStore.js";
import type { UserListStore, UserRecord } from "./users.js";

export const MIN_SECRET_LENGTH = 32;
const SECRET_NAME = "GATEWAY_SECRET";

/**
 * Everything remote mode keeps on disk, all encrypted with a key from GATEWAY_SECRET:
 *
 *   <GATEWAY_HOME>/remote/auth.enc                   apps that connected, and their tokens (hashed)
 *   <GATEWAY_HOME>/remote/config.enc                 tools and accounts, as edited on the accounts page
 *   <GATEWAY_HOME>/remote/users.enc                  who can sign in when multi-user mode is on (M9)
 *   <GATEWAY_HOME>/remote/users/<user id>/tokens.enc  that user's upstream logins (Supabase, Gmail, ...)
 *
 * Each user has their own file, so one user's logins are never in another's.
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
    const clientsFile = new EncryptedJsonFile<Record<string, string>>(secret, join(this.dir, "clients.enc"), SECRET_NAME);
    const clients = () => clientsFile.read() ?? {};
    this.clients = {
      get: (tool) => (Object.hasOwn(clients(), tool) ? clients()[tool] : undefined),
      set: (tool, value) => clientsFile.write({ ...clients(), [tool]: value }),
      delete: (tool) => {
        const rest = clients();
        delete rest[tool];
        clientsFile.write(rest);
      },
    };
  }

  /** The upstream logins of one signed-in user. */
  tokensFor(user: string): TokenStore {
    if (!user) throw new Error("No user given for the token store.");
    let store = this.users.get(user);
    if (!store) {
      store = new EncryptedFileTokenStore(this.secret, join(this.dir, "users", userDir(user), "tokens.enc"), SECRET_NAME);
      this.users.set(user, store);
    }
    return store;
  }
}

/** A folder name for a user id that is always safe on disk, whatever characters the id has. */
const userDir = (user: string) => createHash("sha256").update(user).digest("hex").slice(0, 32);
