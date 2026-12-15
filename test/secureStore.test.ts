import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  EncryptedFileTokenStore,
  KeychainTokenStore,
  NoSecureStore,
  openTokenStore,
  type Keychain,
} from "../src/secureStore.js";

const auth = { tokens: { access_token: "secret-access-token-123", token_type: "Bearer" } };

/** A keychain in memory, standing in for macOS Keychain / Secret Service. */
function fakeKeychain(): Keychain & { entries: Map<string, string> } {
  const entries = new Map<string, string>();
  return {
    entries,
    get: (n) => entries.get(n) ?? null,
    set: (n, v) => void entries.set(n, v),
    delete: (n) => entries.delete(n),
    names: () => [...entries.keys()],
  };
}

const brokenKeychain: Keychain = {
  get: () => {
    throw new Error("Couldn't access platform storage");
  },
  set: () => {},
  delete: () => false,
  names: () => [],
};

const tempHome = () => mkdtempSync(join(tmpdir(), "gw-home-"));

describe("keychain store", () => {
  it("keeps one entry per account", () => {
    const keychain = fakeKeychain();
    const store = new KeychainTokenStore(keychain);
    store.set("supabase", "work", auth);
    store.set("supabase", "personal", auth);

    expect([...keychain.entries.keys()].sort()).toEqual(["supabase/personal", "supabase/work"]);
    expect(store.get("supabase", "work")).toEqual(auth);
    expect(store.list()).toEqual([
      { tool: "supabase", account: "personal" },
      { tool: "supabase", account: "work" },
    ]);
    expect(store.delete("supabase", "work")).toBe(true);
    expect(store.get("supabase", "work")).toBeUndefined();
  });
});

describe("encrypted file store", () => {
  it("round-trips, and the file holds no readable token", () => {
    const path = join(tempHome(), "tokens.enc");
    new EncryptedFileTokenStore("correct horse", path).set("gmail", "work", auth);

    expect(new EncryptedFileTokenStore("correct horse", path).get("gmail", "work")).toEqual(auth);
    expect(readFileSync(path, "utf8")).not.toContain("secret-access-token-123");
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("refuses a wrong passphrase", () => {
    const path = join(tempHome(), "tokens.enc");
    new EncryptedFileTokenStore("right", path).set("gmail", "work", auth);
    expect(() => new EncryptedFileTokenStore("wrong", path)).toThrow(/wrong GATEWAY_PASSPHRASE/);
  });
});

describe("openTokenStore picks a safe place", () => {
  const quiet = () => {};

  it("uses the keychain when it works", () => {
    const store = openTokenStore({ env: { GATEWAY_HOME: tempHome() }, keychain: fakeKeychain(), log: quiet });
    expect(store).toBeInstanceOf(KeychainTokenStore);
  });

  it("falls back to the encrypted file when there is no keychain and a passphrase is set", () => {
    const env = { GATEWAY_HOME: tempHome(), GATEWAY_PASSPHRASE: "pass" };
    expect(openTokenStore({ env, keychain: brokenKeychain, log: quiet })).toBeInstanceOf(EncryptedFileTokenStore);
    expect(openTokenStore({ env, keychain: null, log: quiet })).toBeInstanceOf(EncryptedFileTokenStore);
  });

  it("GATEWAY_TOKEN_STORE=file forces the encrypted file", () => {
    const env = { GATEWAY_HOME: tempHome(), GATEWAY_PASSPHRASE: "pass", GATEWAY_TOKEN_STORE: "file" };
    expect(openTokenStore({ env, keychain: fakeKeychain(), log: quiet })).toBeInstanceOf(EncryptedFileTokenStore);
  });

  it("never falls back to plaintext: with no keychain and no passphrase, saving explains what to do", () => {
    const store = openTokenStore({ env: { GATEWAY_HOME: tempHome() }, keychain: brokenKeychain, log: quiet });
    expect(store).toBeInstanceOf(NoSecureStore);
    expect(store.get("gmail", "work")).toBeUndefined();
    expect(() => store.set("gmail", "work", auth)).toThrow(/Set GATEWAY_PASSPHRASE/);
  });

  it("moves M4's plaintext tokens.json into the keychain and deletes it", () => {
    const home = tempHome();
    const legacy = join(home, "tokens.json");
    writeFileSync(legacy, JSON.stringify({ "supabase/personal": auth, "supabase/acme": auth }));
    const keychain = fakeKeychain();
    const lines: string[] = [];

    const store = openTokenStore({ env: { GATEWAY_HOME: home }, keychain, log: (l) => lines.push(l) });

    expect(store.get("supabase", "acme")).toEqual(auth);
    expect(keychain.entries.size).toBe(2);
    expect(existsSync(legacy)).toBe(false);
    expect(lines[0]).toMatch(/Moved 2 saved login\(s\).*the OS keychain/);
  });

  it("leaves tokens.json alone when there is nowhere safe to move it", () => {
    const home = tempHome();
    writeFileSync(join(home, "tokens.json"), JSON.stringify({ "gmail/work": auth }));
    openTokenStore({ env: { GATEWAY_HOME: home }, keychain: null, log: quiet });
    expect(existsSync(join(home, "tokens.json"))).toBe(true);
  });
});
