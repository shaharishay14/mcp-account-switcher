import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const MIN_PASSWORD_LENGTH = 12;

interface SavedHash {
  salt: string;
  hash: string;
}

/** Where a chosen password's hash is kept (remote mode: an encrypted file). */
export interface OwnerStore {
  load(): SavedHash | undefined;
  save(saved: SavedHash): void;
}

const scrypt = (password: string, salt: Buffer) => scryptSync(password, salt, 32);

/**
 * The owner password (M8d). Either it comes from GATEWAY_OWNER_PASSWORD (fixed), or the owner picks it
 * on first visit to the accounts page, using the one-time setup code the gateway prints at start.
 * A picked password is kept only as a salted scrypt hash.
 */
export class OwnerPassword {
  private fixed?: Buffer;
  private saved?: SavedHash;
  /** Shown in the gateway's log while no password is set; needed to pick one. */
  readonly setupCode?: string;

  constructor(fromEnv?: string, private readonly store?: OwnerStore) {
    if (fromEnv) {
      if (fromEnv.length < MIN_PASSWORD_LENGTH) {
        throw new Error(`The owner password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      }
      const salt = randomBytes(16);
      this.saved = { salt: salt.toString("base64"), hash: scrypt(fromEnv, salt).toString("base64") };
      this.fixed = Buffer.from("env");
    } else {
      this.saved = store?.load();
      if (!this.saved) this.setupCode = randomBytes(9).toString("base64url");
    }
  }

  isSet(): boolean {
    return Boolean(this.saved);
  }

  /** The salted hash, for copying into the user list (M9). Undefined until a password is set. */
  savedHash(): SavedHash | undefined {
    return this.saved && { ...this.saved };
  }

  check(password: string): boolean {
    if (!this.saved) return false;
    const want = Buffer.from(this.saved.hash, "base64");
    const got = scrypt(password, Buffer.from(this.saved.salt, "base64"));
    return got.length === want.length && timingSafeEqual(got, want);
  }

  /** First-run setup. Returns an error message, or undefined when the password is now set. */
  setup(code: string, password: string, repeat: string): string | undefined {
    if (this.saved || this.fixed) return "The owner password is already set.";
    const want = Buffer.from(this.setupCode ?? "");
    const got = Buffer.from(code.trim());
    if (!want.length || got.length !== want.length || !timingSafeEqual(got, want)) {
      return "That setup code isn't right. It's in the gateway's log (docker compose logs gateway).";
    }
    if (password.length < MIN_PASSWORD_LENGTH) return `Pick a password of at least ${MIN_PASSWORD_LENGTH} characters.`;
    if (password !== repeat) return "The two passwords don't match.";
    const salt = randomBytes(16);
    this.saved = { salt: salt.toString("base64"), hash: scrypt(password, salt).toString("base64") };
    this.store?.save(this.saved);
    return undefined;
  }
}

/**
 * GATEWAY_SECRET, or else a generated one kept in `file` (readable only by this user). Returns the
 * secret and whether it was just made, so the gateway can say so once.
 */
export function secretFromFile(file: string): { secret: string; created: boolean } {
  if (existsSync(file)) return { secret: readFileSync(file, "utf8").trim(), created: false };
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const secret = randomBytes(32).toString("base64url");
  writeFileSync(file, `${secret}\n`, { mode: 0o600, flag: "wx" });
  return { secret, created: true };
}
