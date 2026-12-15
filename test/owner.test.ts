import { describe, expect, it } from "vitest";
import { OwnerPassword, type OwnerStore } from "../src/owner.js";

const PASSWORD = "correct horse battery staple";

function memoryStore(): OwnerStore & { saved?: { salt: string; hash: string } } {
  const store: OwnerStore & { saved?: { salt: string; hash: string } } = {
    load: () => store.saved,
    save: (saved) => {
      store.saved = saved;
    },
  };
  return store;
}

describe("owner password", () => {
  it("uses the password from the environment and needs no setup", () => {
    const owner = new OwnerPassword(PASSWORD);
    expect(owner.isSet()).toBe(true);
    expect(owner.setupCode).toBeUndefined();
    expect(owner.check(PASSWORD)).toBe(true);
    expect(owner.check("wrong password here")).toBe(false);
    expect(owner.setup("x", PASSWORD, PASSWORD)).toMatch(/already set/);
    expect(() => new OwnerPassword("short")).toThrow(/12 characters/);
  });

  it("is picked once with the setup code, kept only as a salted hash, and remembered", () => {
    const store = memoryStore();
    const owner = new OwnerPassword(undefined, store);
    expect(owner.isSet()).toBe(false);
    expect(owner.check(PASSWORD)).toBe(false);
    const code = owner.setupCode!;
    expect(code.length).toBeGreaterThanOrEqual(12);

    expect(owner.setup("wrong-code", PASSWORD, PASSWORD)).toMatch(/setup code/);
    expect(owner.setup(code, "short", "short")).toMatch(/12 characters/);
    expect(owner.setup(code, PASSWORD, `${PASSWORD}!`)).toMatch(/don't match/);
    expect(owner.isSet()).toBe(false);

    expect(owner.setup(` ${code} `, PASSWORD, PASSWORD)).toBeUndefined();
    expect(owner.check(PASSWORD)).toBe(true);
    expect(JSON.stringify(store.saved)).not.toContain(PASSWORD);
    expect(owner.setup(code, "another long password", "another long password")).toMatch(/already set/);

    const later = new OwnerPassword(undefined, store);
    expect(later.isSet()).toBe(true);
    expect(later.setupCode).toBeUndefined();
    expect(later.check(PASSWORD)).toBe(true);
  });
});
