import { beforeEach, describe, expect, it } from "vitest";
import { AccountError, AccountStore, type Credentials } from "../src/accounts.js";

const work: Credentials = { type: "header", headers: { Authorization: "Bearer work-token" } };
const personal: Credentials = { type: "header", headers: { Authorization: "Bearer personal-token" } };
const driveKey: Credentials = { type: "header", headers: { Authorization: "Bearer drive" } };

let store: AccountStore;

beforeEach(() => {
  store = new AccountStore();
  store.addAccount("gmail", "work", work);
  store.addAccount("gmail", "personal", personal);
  store.addAccount("drive", "work", driveKey);
});

describe("listing", () => {
  it("lists tools and accounts", () => {
    expect(store.listTools()).toEqual(["drive", "gmail"]);
    expect(store.listAccounts("gmail")).toEqual(["work", "personal"]);
  });

  it("makes the first account added the active one", () => {
    expect(store.getActive("gmail")).toBe("work");
    expect(store.getActive("drive")).toBe("work");
  });
});

describe("switching", () => {
  it("switches the active account", () => {
    store.switchAccount("gmail", "personal");
    expect(store.getActive("gmail")).toBe("personal");
    expect(store.getCredentials("gmail")).toEqual({
      tool: "gmail",
      account: "personal",
      credentials: personal,
    });
  });

  it("only switches the tool you asked for", () => {
    store.switchAccount("gmail", "personal");
    expect(store.getActive("drive")).toBe("work");
  });

  it("rejects switching to an unknown account and keeps the old one", () => {
    expect(() => store.switchAccount("gmail", "school")).toThrow(
      'Unknown account "school" for "gmail". Available: work, personal.',
    );
    expect(store.getActive("gmail")).toBe("work");
  });

  it("rejects an unknown tool", () => {
    expect(() => store.switchAccount("slack", "work")).toThrow(AccountError);
    expect(() => store.switchAccount("slack", "work")).toThrow(
      'Unknown tool "slack". Known tools: drive, gmail.',
    );
  });
});

describe("per-call override", () => {
  it("uses the override instead of the active account", () => {
    const resolved = store.getCredentials("gmail", "personal");
    expect(resolved.account).toBe("personal");
    expect(resolved.credentials).toEqual(personal);
  });

  it("does not change the active account", () => {
    store.getCredentials("gmail", "personal");
    expect(store.getActive("gmail")).toBe("work");
  });

  it("rejects an unknown override", () => {
    expect(() => store.getCredentials("gmail", "school")).toThrow(AccountError);
  });
});

describe("adding and removing", () => {
  it("replaces credentials when the same account is added again", () => {
    store.addAccount("gmail", "work", { type: "header", headers: { Authorization: "Bearer new" } });
    expect(store.getCredentials("gmail").credentials).toEqual({
      type: "header",
      headers: { Authorization: "Bearer new" },
    });
  });

  it("moves the active account on when the active one is removed", () => {
    store.removeAccount("gmail", "work");
    expect(store.getActive("gmail")).toBe("personal");
  });

  it("forgets the tool when its last account is removed", () => {
    store.removeAccount("drive", "work");
    expect(store.listTools()).toEqual(["gmail"]);
    expect(() => store.getCredentials("drive")).toThrow(AccountError);
  });
});

describe("safety", () => {
  it("hands out copies, so callers can't change stored credentials", () => {
    const resolved = store.getCredentials("gmail");
    (resolved.credentials as { headers: Record<string, string> }).headers.Authorization = "tampered";
    expect(store.getCredentials("gmail").credentials).toEqual(work);
  });
});
