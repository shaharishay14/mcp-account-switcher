import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AccountStore } from "../src/accounts.js";
import { accountName, buildAccountStore, parseConfig, type GatewayConfig } from "../src/config.js";
import { LiveConfig, type ConfigChange } from "../src/liveConfig.js";
import { RemoteState } from "../src/remoteState.js";

const SECRET = "a-test-secret-that-is-long-enough-1234";
const fileConfig = () =>
  parseConfig(`
upstreams:
  supabase:
    url: https://mcp.supabase.com/mcp
    auth: oauth
    accounts: [personal, acme]
  notes:
    url: https://notes.example/mcp
    auth: header
    accounts:
      - name: me
        headers: { Authorization: "Bearer \${NOTES}" }
`);
const names = (c: GatewayConfig, tool: string) => c.upstreams[tool]?.accounts.map(accountName);

describe("LiveConfig", () => {
  it("adds a tool and accounts, changing the shared object in place", async () => {
    const live = new LiveConfig(fileConfig());
    const upstreams = live.config.upstreams; // what the pools and sessions hold
    const changes: ConfigChange[] = [];
    live.onChange((c) => void changes.push(c));

    await live.addTool("gmail", "https://gmailmcp.example/mcp", "oauth", "work");
    await live.addAccount("gmail", "personal");
    await live.addAccount("supabase", "client");
    await live.setDefault("gmail", "personal");

    expect(upstreams.gmail).toMatchObject({ url: "https://gmailmcp.example/mcp", auth: "oauth", default: "personal" });
    expect(names(live.config, "gmail")).toEqual(["work", "personal"]);
    expect(names(live.config, "supabase")).toEqual(["personal", "acme", "client"]);
    expect(live.version).toBe(4);
    expect(changes.map((c) => c.kind)).toEqual(["tool-added", "account-added", "account-added", "default-changed"]);
  });

  it("removes accounts and tools, and clears a removed default", async () => {
    const live = new LiveConfig(fileConfig());
    await live.setDefault("supabase", "acme");
    await live.removeAccount("supabase", "acme");
    expect(live.config.upstreams.supabase?.default).toBeUndefined();
    await expect(live.removeAccount("supabase", "personal")).rejects.toThrow(/only account.*Remove the tool/);

    const changes: ConfigChange[] = [];
    live.onChange((c) => void changes.push(c));
    await live.removeTool("supabase");
    expect(live.config.upstreams.supabase).toBeUndefined();
    expect(changes).toEqual([{ kind: "tool-removed", tool: "supabase", accounts: ["personal"] }]);
  });

  it("renames an account, keeps its place and default, and logs the rename", async () => {
    const live = new LiveConfig(fileConfig());
    await live.setDefault("supabase", "acme");
    const changes: ConfigChange[] = [];
    live.onChange((c) => void changes.push(c));
    const before = live.version;
    expect(await live.renameAccount("supabase", "acme", " work ")).toBe("work");
    expect(names(live.config, "supabase")).toEqual(["personal", "work"]);
    expect(live.config.upstreams.supabase?.default).toBe("work");
    expect(changes).toEqual([{ kind: "account-renamed", tool: "supabase", from: "acme", to: "work" }]);
    expect(live.renamesSince(before)).toEqual([{ version: before + 1, tool: "supabase", from: "acme", to: "work" }]);
    expect(live.renamesSince(live.version)).toEqual([]);

    await expect(live.renameAccount("supabase", "work", "personal")).rejects.toThrow(/already has/);
    await expect(live.renameAccount("supabase", "nope", "x")).rejects.toThrow(/no account called/);
    await expect(live.renameAccount("supabase", "work", "a__b")).rejects.toThrow(/isn't allowed/);
    expect(await live.renameAccount("supabase", "work", "work")).toBe("work"); // no change, no event
    expect(changes).toHaveLength(1);
  });

  it("refuses bad names, bad URLs, duplicates and secret-holding accounts", async () => {
    const live = new LiveConfig(fileConfig());
    await expect(live.addTool("my__tool", "https://x.example/mcp", "oauth", "a")).rejects.toThrow(/isn't allowed/);
    await expect(live.addTool("x", "https://x.example/mcp", "oauth", "bad name")).rejects.toThrow(/isn't allowed/);
    await expect(live.addTool("x", "http://x.example/mcp", "oauth", "a")).rejects.toThrow(/https/);
    await expect(live.addTool("x", "https://u:p@x.example/mcp", "oauth", "a")).rejects.toThrow(/password/);
    await expect(live.addTool("x", "https://x.example/mcp", "header" as never, "a")).rejects.toThrow(/Auth must be/);
    await expect(live.addTool("supabase", "https://x.example/mcp", "oauth", "a")).rejects.toThrow(/already/);
    await expect(live.addAccount("supabase", "personal")).rejects.toThrow(/already has/);
    await expect(live.addAccount("notes", "other")).rejects.toThrow(/config file/);
    await expect(live.addAccount("nope", "a")).rejects.toThrow(/no tool called/);
    await live.addTool("local", "http://127.0.0.1:9999/mcp", "none", "me"); // http is fine on this machine
    expect(live.version).toBe(1);
  });

  it("imports the config file once, then keeps the saved copy (encrypted)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gw-live-"));
    const first = new LiveConfig(fileConfig(), new RemoteState(SECRET, dir).config);
    expect(first.importedFromFile).toBe(true);
    await first.addAccount("supabase", "client");

    // Restart with the same file: the page's change survives, the file isn't read again.
    const second = new LiveConfig(fileConfig(), new RemoteState(SECRET, dir).config);
    expect(second.importedFromFile).toBe(false);
    expect(names(second.config, "supabase")).toEqual(["personal", "acme", "client"]);
  });
});

describe("AccountStore.syncFrom", () => {
  it("takes the new accounts and keeps the active account when it still exists", () => {
    const store = new AccountStore();
    store.addAccount("supabase", "personal", { type: "oauth" });
    store.addAccount("supabase", "acme", { type: "oauth" });
    store.addAccount("old", "x", { type: "none" });
    store.switchAccount("supabase", "acme");

    const live = new LiveConfig(fileConfig());
    const env = { NOTES: "t" };
    store.syncFrom(buildAccountStore(live.config, env));
    expect(store.getActive("supabase")).toBe("acme");
    expect(store.listTools()).toEqual(["notes", "supabase"]);

    store.syncFrom(
      buildAccountStore(
        parseConfig(`
upstreams:
  supabase:
    url: https://mcp.supabase.com/mcp
    auth: oauth
    accounts: [personal]
`),
      ),
    );
    expect(store.getActive("supabase")).toBe("personal");
  });
  it("keeps a renamed account active under its new name", () => {
    const store = new AccountStore();
    store.addAccount("supabase", "personal", { type: "oauth" });
    store.addAccount("supabase", "acme", { type: "oauth" });
    store.switchAccount("supabase", "acme");
    const fresh = new AccountStore();
    fresh.addAccount("supabase", "personal", { type: "oauth" });
    fresh.addAccount("supabase", "work", { type: "oauth" });
    store.syncFrom(fresh, [{ tool: "supabase", from: "acme", to: "work" }]);
    expect(store.getActive("supabase")).toBe("work");
  });
});
