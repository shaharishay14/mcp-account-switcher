import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { MIN_PASSWORD_LENGTH } from "./owner.js";

/** The owner's user id. Tokens issued before multi-user mode already carry this subject. */
export const OWNER_ID = "owner";
export const DEFAULT_MAX_USERS = 20;
export const INVITE_TTL_MS = 24 * 60 * 60 * 1000;

/** One person who can sign in. Kept in users.enc (remote mode), encrypted like every other file. */
export interface UserRecord {
  /** Random, e.g. "u_3f9c...", never reused. "owner" for the owner. */
  id: string;
  /** What they type at sign-in: lowercase, a-z 0-9 . _ - (see NAME_RULE). Unique. */
  name: string;
  /** scrypt salt (base64). Empty until they pick a password. */
  salt: string;
  /** scrypt(password, salt), 32 bytes (base64). Empty until they pick a password. */
  hash: string;
  createdAt: string;
  /** Set until they pick a password with the invite code. Only the code's sha256 is kept. */
  invite?: { codeHash: string; expiresAt: number };
}

/** What the rest of the gateway may see of a user: never the hash or the invite code. */
export interface UserView {
  id: string;
  name: string;
  createdAt: string;
  invited: boolean;
}

/** Where the user list is kept (remote mode: users.enc). */
export interface UserListStore {
  load(): UserRecord[] | undefined;
  save(users: UserRecord[]): void;
}

/** A name: starts with a letter or digit, then letters, digits, dots, dashes or underscores, 32 at most. */
export const NAME_RULE = /^[a-z0-9][a-z0-9._-]{0,31}$/;

const INVALID_INVITE = "That invite isn't valid. Check the name and code, or ask for a new invite.";

const scrypt = (password: string, salt: Buffer) => scryptSync(password, salt, 32);
const sha256 = (text: string) => createHash("sha256").update(text).digest();
/** Hashed when the name is unknown, so a wrong name takes as long as a wrong password. */
const DUMMY = { salt: randomBytes(16), hash: randomBytes(32) };

/** Names are typed by people: ignore case and spaces around them. */
export const normalizeName = (name: string) => name.trim().toLowerCase();

function sameBytes(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

/** GATEWAY_MULTI_USER (default off) and GATEWAY_MAX_USERS (default 20). */
export function multiUserSettings(env: NodeJS.ProcessEnv): { multiUser: boolean; maxUsers: number } {
  const flag = (env.GATEWAY_MULTI_USER ?? "").trim().toLowerCase();
  let multiUser: boolean;
  if (["", "0", "false", "no", "off"].includes(flag)) multiUser = false;
  else if (["1", "true", "yes", "on"].includes(flag)) multiUser = true;
  else throw new Error(`GATEWAY_MULTI_USER must be 1 or 0, not "${env.GATEWAY_MULTI_USER}".`);

  const rawMax = (env.GATEWAY_MAX_USERS ?? "").trim();
  const maxUsers = rawMax ? Number(rawMax) : DEFAULT_MAX_USERS;
  if (!Number.isInteger(maxUsers) || maxUsers < 1 || maxUsers > 1000) {
    throw new Error(`GATEWAY_MAX_USERS must be a whole number from 1 to 1000, not "${rawMax}".`);
  }
  return { multiUser, maxUsers };
}

/**
 * The people who can sign in to a shared gateway (M9). The owner adds a person by name and gets a
 * one-time invite code; the person uses it to pick their own password. Passwords are kept only as
 * salted scrypt hashes, invite codes only as sha256 hashes. The owner manages people on the accounts page.
 */
export class UserStore {
  private readonly maxUsers: number;
  private readonly now: () => number;

  constructor(
    private readonly store: UserListStore,
    options: { maxUsers?: number; now?: () => number } = {},
  ) {
    this.maxUsers = options.maxUsers ?? DEFAULT_MAX_USERS;
    this.now = options.now ?? Date.now;
  }

  /**
   * Makes or updates the owner's record from the owner password (owner.enc, or GATEWAY_OWNER_PASSWORD).
   * Run at start: the owner's password stays in one place, and this list only copies its hash.
   * Does nothing while the owner hasn't picked a password yet.
   */
  syncOwner(saved: { salt: string; hash: string } | undefined): void {
    if (!saved) return;
    const users = this.all();
    const owner = users.find((u) => u.id === OWNER_ID);
    if (owner) {
      if (owner.salt === saved.salt && owner.hash === saved.hash) return;
      owner.salt = saved.salt;
      owner.hash = saved.hash;
    } else {
      const taken = users.some((u) => u.name === OWNER_ID);
      if (taken) throw new Error(`A user is already called "${OWNER_ID}"; that name is kept for the owner.`);
      users.unshift({ id: OWNER_ID, name: OWNER_ID, ...saved, createdAt: new Date(this.now()).toISOString() });
    }
    this.store.save(users);
  }

  /** Adds a person and returns their one-time invite code (shown once, valid 24 hours). */
  add(name: string): { user: UserView; code: string } {
    const clean = normalizeName(name);
    if (!NAME_RULE.test(clean)) {
      throw new Error("A name is 1 to 32 characters: letters, digits, dots, dashes or underscores, starting with a letter or digit.");
    }
    const users = this.all();
    if (clean === OWNER_ID || users.some((u) => u.name === clean)) throw new Error(`The name "${clean}" is already taken.`);
    if (users.length >= this.maxUsers) throw new Error(`This gateway already has ${this.maxUsers} people, its limit (GATEWAY_MAX_USERS).`);

    const code = randomBytes(12).toString("base64url");
    const user: UserRecord = {
      id: `u_${randomBytes(12).toString("hex")}`,
      name: clean,
      salt: "",
      hash: "",
      createdAt: new Date(this.now()).toISOString(),
      invite: { codeHash: sha256(code).toString("base64"), expiresAt: this.now() + INVITE_TTL_MS },
    };
    users.push(user);
    this.store.save(users);
    return { user: view(user), code };
  }

  /**
   * The person picks their password with their invite code. Returns an error message, or undefined
   * when the password is set. The invite works once, for 24 hours, and only for the name it was made for.
   */
  acceptInvite(name: string, code: string, password: string, repeat: string): string | undefined {
    const users = this.all();
    const user = users.find((u) => u.name === normalizeName(name));
    const got = sha256(code.trim());
    const want = user?.invite ? Buffer.from(user.invite.codeHash, "base64") : sha256(randomBytes(16).toString("hex"));
    const codeOk = sameBytes(got, want); // compared either way, so a wrong name looks like a wrong code
    if (!user?.invite || !codeOk || this.now() > user.invite.expiresAt) return INVALID_INVITE;
    if (password.length < MIN_PASSWORD_LENGTH) return `Pick a password of at least ${MIN_PASSWORD_LENGTH} characters.`;
    if (password !== repeat) return "The two passwords don't match.";

    const salt = randomBytes(16);
    user.salt = salt.toString("base64");
    user.hash = scrypt(password, salt).toString("base64");
    delete user.invite;
    this.store.save(users);
    return undefined;
  }

  /**
   * The user with this name and password, or undefined. Same work and same answer whether the name
   * is unknown, still waiting on its invite, or the password is wrong.
   */
  check(name: string, password: string): UserView | undefined {
    const user = this.all().find((u) => u.name === normalizeName(name) && u.hash);
    const salt = user ? Buffer.from(user.salt, "base64") : DUMMY.salt;
    const want = user ? Buffer.from(user.hash, "base64") : DUMMY.hash;
    const ok = sameBytes(scrypt(password, salt), want);
    return user && ok ? view(user) : undefined;
  }

  /**
   * A new one-time invite for someone who forgot their password (or never used theirs). Their old
   * password stops working at once; the new code is shown once and lasts 24 hours.
   */
  reinvite(id: string): string {
    if (id === OWNER_ID) throw new Error("The owner's password is reset with GATEWAY_OWNER_PASSWORD, not an invite.");
    const users = this.all();
    const user = users.find((u) => u.id === id);
    if (!user) throw new Error("That person isn't on this gateway.");
    const code = randomBytes(12).toString("base64url");
    user.salt = "";
    user.hash = "";
    user.invite = { codeHash: sha256(code).toString("base64"), expiresAt: this.now() + INVITE_TTL_MS };
    this.store.save(users);
    return code;
  }

  /** Removes a person. The owner can't be removed. Returns whether someone was removed. */
  remove(id: string): boolean {
    if (id === OWNER_ID) throw new Error("The owner can't be removed.");
    const users = this.all();
    const rest = users.filter((u) => u.id !== id);
    if (rest.length === users.length) return false;
    this.store.save(rest);
    return true;
  }

  get(id: string): UserView | undefined {
    const user = this.all().find((u) => u.id === id);
    return user && view(user);
  }

  list(): UserView[] {
    return this.all().map(view);
  }

  private all(): UserRecord[] {
    return this.store.load() ?? [];
  }
}

function view(user: UserRecord): UserView {
  return { id: user.id, name: user.name, createdAt: user.createdAt, invited: Boolean(user.invite) };
}
