import { describe, expect, it } from "vitest";
import { checkName, checkUrl, LiveConfig } from "../src/liveConfig.js";
import { findPreset, PRESETS, SHOPIFY_MCP_PACKAGE, shopifyAccountEnv, storeDomain, storePresetFor } from "../src/presets.js";
import { isWriteTool } from "../src/writeGuard.js";

describe("presets", () => {
  it("are all valid tools the page can add", () => {
    const ids = PRESETS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const p of PRESETS) {
      expect(checkName("Tool", p.id)).toBe(p.id);
      // Every preset is either a server URL or a command the gateway runs itself, never both.
      expect(Boolean(p.url)).not.toBe(Boolean(p.store));
      if (p.url) expect(checkUrl(p.url)).toMatch(/^https:\/\//);
      expect(p.docs).toMatch(/^https:\/\//);
      for (const w of p.writeTools) expect(w).toMatch(/^[a-z_-]+$/);
    }
  });

  it("marks the servers that need your own OAuth client", () => {
    expect(PRESETS.filter((p) => p.ownClient).map((p) => p.id)).toEqual(["gmail", "gdrive", "gcalendar", "github"]);
    expect(findPreset("gmail")?.ownClient?.scopes[0]).toBe("https://www.googleapis.com/auth/gmail.readonly");
    expect(findPreset("nope")).toBeUndefined();
  });

  it("runs a pinned Shopify Admin MCP server per store, not Shopify's hosted one (it refuses outside clients)", () => {
    const shopify = findPreset("shopify")!;
    expect(shopify.url).toBeUndefined();
    expect(shopify.store).toEqual({ command: "npx", args: ["-y", SHOPIFY_MCP_PACKAGE] });
    expect(SHOPIFY_MCP_PACKAGE).toMatch(/^shopify-mcp@\d+\.\d+\.\d+$/); // an exact version
    expect(storePresetFor({ command: "npx", args: ["-y", SHOPIFY_MCP_PACKAGE] })?.id).toBe("shopify");
    expect(storePresetFor({ command: "npx", args: ["-y", "something-else"] })).toBeUndefined();
    const guard = { write_tools: shopify.writeTools, read_tools: [] };
    const tool = (name: string) => ({ name, inputSchema: { type: "object" as const } });
    for (const w of ["create-product", "update-product", "update-order", "update-customer", "delete-product", "delete-product-variants", "manage-product-variants", "manage-product-options"]) {
      expect(isWriteTool(tool(w), guard)).toBe(true);
    }
    for (const r of ["get-products", "get-orders", "get-customers", "get-order-by-id"]) expect(isWriteTool(tool(r), guard)).toBe(false);
  });

  it("reads a store address in any usual form, and only .myshopify.com", () => {
    expect(storeDomain("acme-main")).toBe("acme-main.myshopify.com");
    expect(storeDomain(" https://Acme-Main.myshopify.com/admin/products ")).toBe("acme-main.myshopify.com");
    for (const bad of ["", "shop.example.com", "evil.com/x.myshopify.com", "a.myshopify.com.evil.com", "${HOME}"]) {
      expect(() => storeDomain(bad)).toThrow(/myshopify\.com/);
    }
  });

  it("builds a store account's keys: client ID and secret, or a token, and reuses a saved secret", () => {
    const fields = { domain: "acme-main", clientId: "client-id-123", clientSecret: "shpss_secret_123", accessToken: "" };
    expect(shopifyAccountEnv(fields)).toEqual({
      MYSHOPIFY_DOMAIN: "acme-main.myshopify.com",
      SHOPIFY_CLIENT_ID: "client-id-123",
      SHOPIFY_CLIENT_SECRET: "shpss_secret_123",
    });
    const saved = [shopifyAccountEnv(fields)];
    expect(shopifyAccountEnv({ ...fields, domain: "client-shop", clientSecret: "" }, saved).SHOPIFY_CLIENT_SECRET).toBe("shpss_secret_123");
    expect(() => shopifyAccountEnv({ ...fields, clientId: "other-client-1", clientSecret: "" }, saved)).toThrow(/client secret/);
    expect(shopifyAccountEnv({ domain: "acme-main", clientId: "", clientSecret: "", accessToken: "shpat_abcdef123456" })).toEqual({
      MYSHOPIFY_DOMAIN: "acme-main.myshopify.com",
      SHOPIFY_ACCESS_TOKEN: "shpat_abcdef123456",
    });
    expect(() => shopifyAccountEnv({ ...fields, accessToken: "shpat_abcdef123456" })).toThrow(/not both/);
    expect(() => shopifyAccountEnv({ ...fields, clientId: "" })).toThrow(/client ID/);
    // "${...}" would be read as an environment variable of the gateway, so it never gets in.
    expect(() => shopifyAccountEnv({ ...fields, clientSecret: "${GATEWAY_SECRET}" })).toThrow(/doesn't look right/);
  });

  it("keeps a preset's write tools when added", async () => {
    const live = new LiveConfig({ upstreams: {} });
    const supabase = findPreset("supabase")!;
    await live.addTool("supabase", supabase.url!, "oauth", "work", { write_tools: supabase.writeTools });
    expect(live.config.upstreams.supabase?.write_tools).toContain("execute_sql");
  });
});
