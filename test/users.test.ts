import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { timingSafeEqual } from "node:crypto";
import { OWNER } from "../src/authServer.js";
import { OwnerPassword } from "../src/owner.js";
import { RemoteState } from "../src/remoteState.js";
import { remoteSettings } from "../src/remote.js";
import {
  DEFAULT_MAX_USERS,
  INVITE_TTL_MS,
  multiUserSettings,
  OWNER_ID,
  UserStore,
  type UserListStore,
  type UserRecord,
} from "../src/users.js";

const PASSWORD = "correct horse battery staple";
const OTHER = "a different long password";
const SECRET = "a-test-secret-that-is-long-enough-1234";

// Watch the constant-time compare (it still does the real compare).
vi.mock("node:crypto", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:crypto")>();
  return { ...real, timingSafeEqual: vi.fn(real.timingSafeEqual) };
});

function memoryList(): UserListStore & { users?: UserRecord[] } {
  const store: UserListStore & { users?: UserRecord[] } = {
    load: () => store.users && structuredClone(store.users),
    save: (users) => {
      store.users = structuredClone(users);
    },
  };
  return store;
}

/** A store with a clock the test can move. */
function setup(maxUsers?: number) {
  let time = Date.parse("2026-12-20T10:00:00Z");
  const list = memoryList();
  const users = new UserStore(list, { maxUsers, now: () => time });
  return { users, list, tick: (ms: number) => (time += ms) };
}

describe("UserStore", () => {
  it("adds a person with an invite, lets them pick a password, checks it, and removes them", () => {
    const { users, list } = setup();
    const { user, code } = users.add("Alex");
    expect(user).toMatchObject({ name: "alex", invited: true });
    expect(user.id).toMatch(/^u_[0-9a-f]{24}$/);
    expect(code.length).toBeGreaterThanOrEqual(16);

    // Only the code's hash is saved, and no password yet
    const saved = list.users![0];
    expect(JSON.stringify(saved)).not.toContain(code);
    expect(saved.hash).toBe("");
    expect(users.check("alex", PASSWORD)).toBeUndefined();

    expect(users.acceptInvite("alex", code, PASSWORD, PASSWORD)).toBeUndefined();
    expect(users.get(user.id)).toMatchObject({ name: "alex", invited: false });
    expect(list.users![0].invite).toBeUndefined();
    expect(JSON.stringify(list.users)).not.toContain(PASSWORD);

    expect(users.check("alex", PASSWORD)).toMatchObject({ id: user.id, name: "alex" });
    expect(users.check("  ALEX ", PASSWORD)?.id).toBe(user.id); // case and spaces don't matter
    expect(users.check("alex", OTHER)).toBeUndefined();
    expect(users.check("sam", PASSWORD)).toBeUndefined();

    expect(users.remove(user.id)).toBe(true);
    expect(users.remove(user.id)).toBe(false);
    expect(users.check("alex", PASSWORD)).toBeUndefined();
    expect(users.list()).toEqual([]);
  });

  it("never hands out the hash or the invite", () => {
    const { users } = setup();
    users.add("alex");
    for (const view of users.list()) expect(Object.keys(view).sort()).toEqual(["createdAt", "id", "invited", "name"]);
  });

  it("refuses a wrong code, a code for another name, an expired code and a used code, with one message", () => {
    const { users, tick } = setup();
    const alex = users.add("alex");
    const sam = users.add("sam");

    const wrongCode = users.acceptInvite("alex", "not-the-code", PASSWORD, PASSWORD);
    const otherName = users.acceptInvite("alex", sam.code, PASSWORD, PASSWORD);
    const noSuchName = users.acceptInvite("nobody", alex.code, PASSWORD, PASSWORD);
    expect(wrongCode).toMatch(/invite isn't valid/);
    expect(otherName).toBe(wrongCode);
    expect(noSuchName).toBe(wrongCode);

    // Used: works once
    expect(users.acceptInvite("alex", alex.code, PASSWORD, PASSWORD)).toBeUndefined();
    expect(users.acceptInvite("alex", alex.code, OTHER, OTHER)).toBe(wrongCode);
    expect(users.check("alex", PASSWORD)).toBeDefined(); // the second try changed nothing

    // Expired: 24 hours
    tick(INVITE_TTL_MS + 1);
    expect(users.acceptInvite("sam", sam.code, PASSWORD, PASSWORD)).toBe(wrongCode);
    expect(users.check("sam", PASSWORD)).toBeUndefined();
  });

  it("asks for a long password, typed twice the same", () => {
    const { users } = setup();
    const { code } = users.add("alex");
    expect(users.acceptInvite("alex", code, "short", "short")).toMatch(/12 characters/);
    expect(users.acceptInvite("alex", code, PASSWORD, `${PASSWORD}!`)).toMatch(/don't match/);
    expect(users.acceptInvite(" Alex ", ` ${code} `, PASSWORD, PASSWORD)).toBeUndefined(); // the invite was still good
  });

  it("keeps names simple and unique", () => {
    const { users } = setup();
    for (const ok of ["alex", "a", "sam.k", "client_2", "acme-ops", "x".repeat(32)]) expect(users.add(ok).user.name).toBe(ok);
    for (const bad of ["", "   ", ".alex", "-alex", "al ex", "alex@acme", "álex", "x".repeat(33), "a/b"]) {
      expect(() => users.add(bad), bad).toThrow(/1 to 32 characters/);
    }
    expect(() => users.add("ALEX")).toThrow(/already taken/);
    expect(() => users.add("owner")).toThrow(/already taken/); // kept for the owner
  });

  it("stops at the user cap, counting the owner and open invites", () => {
    const { users } = setup(3);
    users.syncOwner({ salt: "c2FsdA==", hash: "aGFzaA==" });
    users.add("alex");
    const sam = users.add("sam");
    expect(() => users.add("kim")).toThrow(/3 people/);
    users.remove(sam.user.id);
    expect(users.add("kim").user.name).toBe("kim");
    expect(DEFAULT_MAX_USERS).toBe(20);
  });

  it("compares passwords and codes in constant time, and hashes even for an unknown name", () => {
    const { users } = setup();
    const { code } = users.add("alex");
    users.acceptInvite("alex", code, PASSWORD, PASSWORD);
    const safe = vi.mocked(timingSafeEqual);
    safe.mockClear();
    users.check("alex", OTHER);
    users.check("nobody", OTHER);
    users.acceptInvite("nobody", "a-code", PASSWORD, PASSWORD);
    expect(safe).toHaveBeenCalledTimes(3);
  });

  it("does the same scrypt work whether the name is unknown, invited or wrong", () => {
    // The work is one scrypt in every case: check() always hashes, with a dummy salt when needed.
    const { users } = setup();
    users.add("waiting");
    const time = (name: string) => {
      const start = process.hrtime.bigint();
      for (let i = 0; i < 5; i++) users.check(name, OTHER);
      return Number(process.hrtime.bigint() - start);
    };
    const unknown = time("nobody");
    const invited = time("waiting");
    expect(invited / unknown).toBeGreaterThan(0.3);
    expect(invited / unknown).toBeLessThan(3);
  });

  it("can't remove the owner", () => {
    const { users } = setup();
    users.syncOwner({ salt: "c2FsdA==", hash: "aGFzaA==" });
    expect(() => users.remove(OWNER_ID)).toThrow(/owner/);
  });
});

describe("owner bootstrap", () => {
  it("copies the owner's hash from owner.enc into users.enc, as the user 'owner'", () => {
    const dir = mkdtempSync(join(tmpdir(), "gw-users-"));
    const state = new RemoteState(SECRET, dir);
    const owner = new OwnerPassword(undefined, state.owner);
    expect(owner.setup(owner.setupCode!, PASSWORD, PASSWORD)).toBeUndefined();

    const users = new UserStore(state.userList);
    users.syncOwner(state.owner.load());
    expect(users.list()).toEqual([expect.objectContaining({ id: "owner", name: "owner", invited: false })]);
    expect(users.check("owner", PASSWORD)?.id).toBe("owner");
    expect(users.check("owner", OTHER)).toBeUndefined();

    // Saved encrypted, and read back after a restart
    expect(readFileSync(join(dir, "users.enc"), "utf8")).not.toContain("owner");
    const again = new UserStore(new RemoteState(SECRET, dir).userList);
    expect(again.check("owner", PASSWORD)?.id).toBe("owner");
  });

  it("uses the same id as today's tokens, so existing connections keep working", () => {
    expect(OWNER_ID).toBe(OWNER);
  });

  it("waits while the owner hasn't picked a password, and follows a changed one", () => {
    const { users, list } = setup();
    users.syncOwner(undefined);
    expect(list.users).toBeUndefined();

    const first = new OwnerPassword(PASSWORD);
    users.syncOwner(first.savedHash());
    expect(users.check("owner", PASSWORD)?.id).toBe("owner");

    // GATEWAY_OWNER_PASSWORD changed between starts: the list follows it, and the record stays one
    users.add("alex");
    users.syncOwner(new OwnerPassword(OTHER).savedHash());
    expect(users.check("owner", OTHER)?.id).toBe("owner");
    expect(users.check("owner", PASSWORD)).toBeUndefined();
    expect(users.list().map((u) => u.name)).toEqual(["owner", "alex"]);
  });

  it("does nothing on start when nothing changed", () => {
    const { users, list } = setup();
    const hash = { salt: "c2FsdA==", hash: "aGFzaA==" };
    users.syncOwner(hash);
    const save = vi.spyOn(list, "save");
    users.syncOwner(hash);
    expect(save).not.toHaveBeenCalled();
  });
});

describe("multi-user settings", () => {
  it("is off by default with a cap of 20", () => {
    expect(multiUserSettings({})).toEqual({ multiUser: false, maxUsers: 20 });
    expect(multiUserSettings({ GATEWAY_MULTI_USER: "0" }).multiUser).toBe(false);
  });

  it("reads GATEWAY_MULTI_USER and GATEWAY_MAX_USERS", () => {
    expect(multiUserSettings({ GATEWAY_MULTI_USER: "1", GATEWAY_MAX_USERS: "5" })).toEqual({ multiUser: true, maxUsers: 5 });
    expect(multiUserSettings({ GATEWAY_MULTI_USER: " true " }).multiUser).toBe(true);
  });

  it("refuses values it can't read, so a typo doesn't quietly leave it off", () => {
    expect(() => multiUserSettings({ GATEWAY_MULTI_USER: "maybe" })).toThrow(/GATEWAY_MULTI_USER/);
    for (const bad of ["0", "-3", "2.5", "lots", "5000"]) {
      expect(() => multiUserSettings({ GATEWAY_MAX_USERS: bad }), bad).toThrow(/GATEWAY_MAX_USERS/);
    }
  });

  it("is checked when remote mode starts", () => {
    const base = { GATEWAY_PUBLIC_URL: "http://localhost:8080", GATEWAY_SECRET: SECRET, GATEWAY_HOME: mkdtempSync(join(tmpdir(), "gw-users-")) };
    expect(remoteSettings(base)).toMatchObject({ multiUser: false, maxUsers: 20 });
    expect(remoteSettings({ ...base, GATEWAY_MULTI_USER: "1" })).toMatchObject({ multiUser: true });
    expect(() => remoteSettings({ ...base, GATEWAY_MULTI_USER: "yes please" })).toThrow(/GATEWAY_MULTI_USER/);
  });
});
