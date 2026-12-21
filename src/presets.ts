/**
 * Known MCP servers (M8b), so adding one is a pick from a list instead of typing a URL.
 *
 * Every URL here comes from the vendor's own docs (see `docs`), checked Dec 14 2026. A preset fills in
 * the URL and login type, and lists the vendor's write tools so the write guard always asks for an
 * explicit account on them, even when the name alone wouldn't give it away.
 */
import { ConfigError } from "./config.js";

export interface Preset {
  /** Used as the tool name: `supabase` gives `supabase__list_projects`. */
  id: string;
  name: string;
  /** The server's address. Left out for a server the gateway runs itself (`store`). */
  url?: string;
  /** Where the URL and login details come from. */
  docs: string;
  /** Tools that change something (sent to `write_tools`). */
  writeTools: string[];
  /**
   * Set when the server's sign-in has no dynamic client registration, so you create your own OAuth
   * client first (M8c). The scopes are what the gateway asks for when you log in.
   */
  ownClient?: { provider: "google" | "github"; scopes: string[]; params: Record<string, string> };
  /**
   * Set for a server the gateway starts itself (a local command), where each account is one store
   * with its own keys instead of an OAuth login. The keys are kept per account in the saved config.
   */
  store?: { command: string; args: string[] };
}

/** The Shopify Admin MCP server the gateway runs for each store account. Pinned so it can't change under you. */
export const SHOPIFY_MCP_PACKAGE = "shopify-mcp@1.0.8";

const google = (scopes: string[]) => ({
  provider: "google" as const,
  scopes: scopes.map((s) => `https://www.googleapis.com/auth/${s}`),
  // Google only returns a refresh token (so the login lasts) with offline access and a fresh consent.
  params: { access_type: "offline", prompt: "consent" },
});

export const PRESETS: readonly Preset[] = [
  {
    id: "supabase",
    name: "Supabase",
    url: "https://mcp.supabase.com/mcp",
    docs: "https://supabase.com/docs/guides/getting-started/mcp",
    writeTools: [
      "apply_migration",
      "execute_sql",
      "deploy_edge_function",
      "create_project",
      "pause_project",
      "restore_project",
      "create_branch",
      "delete_branch",
      "merge_branch",
      "reset_branch",
      "rebase_branch",
    ],
  },
  {
    id: "notion",
    name: "Notion",
    url: "https://mcp.notion.com/mcp",
    docs: "https://developers.notion.com/docs/get-started-with-mcp",
    writeTools: [],
  },
  {
    id: "linear",
    name: "Linear",
    url: "https://mcp.linear.app/mcp",
    docs: "https://linear.app/docs/mcp",
    writeTools: [],
  },
  {
    id: "sentry",
    name: "Sentry",
    url: "https://mcp.sentry.dev/mcp",
    docs: "https://docs.sentry.io/ai/mcp/",
    writeTools: [],
  },
  {
    id: "atlassian",
    name: "Atlassian (Jira, Confluence)",
    url: "https://mcp.atlassian.com/v1/mcp/authv2",
    docs: "https://community.atlassian.com/forums/Atlassian-Remote-MCP-Server/gh-p/AtlassianMCPServer",
    writeTools: [],
  },
  {
    id: "gmail",
    name: "Gmail",
    url: "https://gmailmcp.googleapis.com/mcp/v1",
    docs: "https://developers.google.com/workspace/guides/configure-mcp-servers",
    writeTools: ["send_message", "reply", "forward", "create_draft", "update_draft", "delete_draft", "trash_message", "trash_thread"],
    ownClient: google(["gmail.readonly", "gmail.compose", "gmail.modify"]),
  },
  {
    id: "gdrive",
    name: "Google Drive",
    url: "https://drivemcp.googleapis.com/mcp/v1",
    docs: "https://developers.google.com/workspace/guides/configure-mcp-servers",
    writeTools: ["create_file", "update_file", "copy_file", "trash_file", "share_file"],
    ownClient: google(["drive.readonly", "drive.file"]),
  },
  {
    id: "gcalendar",
    name: "Google Calendar",
    url: "https://calendarmcp.googleapis.com/mcp/v1",
    docs: "https://developers.google.com/workspace/guides/configure-mcp-servers",
    writeTools: ["create_event", "update_event", "delete_event", "respond_to_event"],
    ownClient: google([
      "calendar.calendarlist.readonly",
      "calendar.events.freebusy",
      "calendar.events.readonly",
      "calendar.events",
    ]),
  },
  {
    // Shopify's hosted server (setup.shopify.com/mcp) only lets in clients Shopify approved, so it refuses
    // the gateway's sign-up ("does not support dynamic client registration"). Instead the gateway runs
    // the open-source Shopify Admin MCP server (github.com/GeLi2001/shopify-mcp) once per store account,
    // with that store's keys from your own Dev Dashboard app. It swaps the keys for a fresh 24-hour
    // Admin API token by itself. "create", "update" and "delete" tools are caught by the write guard
    // already; the two "manage" tools aren't, so they're listed here.
    id: "shopify",
    name: "Shopify",
    docs: "https://shopify.dev/docs/apps/build/dev-dashboard/get-api-access-tokens",
    writeTools: ["manage-product-variants", "manage-product-options"],
    store: { command: "npx", args: ["-y", SHOPIFY_MCP_PACKAGE] },
  },
  {
    id: "github",
    name: "GitHub",
    url: "https://api.githubcopilot.com/mcp/",
    docs: "https://docs.github.com/en/copilot/how-tos/provide-context/use-mcp/set-up-the-github-mcp-server",
    writeTools: [],
    ownClient: { provider: "github", scopes: ["repo", "read:org"], params: {} },
  },
];

export function findPreset(id: string): Preset | undefined {
  return PRESETS.find((p) => p.id === id);
}

/** Short steps for creating your own OAuth client, shown on the accounts page. */
export function clientSteps(provider: "google" | "github", redirectUrl: string): string[] {
  if (provider === "google") {
    return [
      "Open Google Cloud console, pick or create a project.",
      "APIs & Services > Library: enable the MCP API for this tool (for Gmail: Gmail MCP API, gmailmcp.googleapis.com) and the product API (Gmail API).",
      "APIs & Services > OAuth consent screen: set it up (External, add yourself as a test user).",
      "Credentials > Create credentials > OAuth client ID > Web application, and tick \"Use this client for an AI-powered agent\".",
      `Authorized redirect URI: ${redirectUrl}`,
      "Copy the client ID and client secret here.",
    ];
  }
  return [
    "GitHub > Settings > Developer settings > OAuth Apps > New OAuth App.",
    `Authorization callback URL: ${redirectUrl}`,
    "Register it, generate a client secret, and copy the client ID and secret here.",
  ];
}

/** What you type on the accounts page for one store. */
export interface StoreFields {
  domain: string;
  clientId: string;
  clientSecret: string;
  accessToken: string;
}

const STORE_DOMAIN = /^[a-z0-9][a-z0-9-]{0,62}\.myshopify\.com$/;
// Shopify's client IDs, secrets and tokens are letters, digits, "_" and "-". Nothing else gets through,
// so a value can never hold "${...}" (which the config would read as an environment variable).
const KEY = /^[A-Za-z0-9_-]{8,300}$/;

/** "acme", "acme.myshopify.com" or "https://acme.myshopify.com/admin" all become "acme.myshopify.com". */
export function storeDomain(raw: string): string {
  let host = raw.trim().toLowerCase().replace(/^https?:\/\//, "").split(/[/?#]/)[0] ?? "";
  if (host && !host.includes(".")) host = `${host}.myshopify.com`;
  if (!STORE_DOMAIN.test(host)) {
    throw new ConfigError("Give the store's .myshopify.com address, like acme-main.myshopify.com (not its own domain).");
  }
  return host;
}

/**
 * The environment one Shopify store account runs with: its .myshopify.com address and either your
 * app's client ID and secret, or an Admin API access token. A blank secret reuses the one already
 * saved for the same client ID (`saved`), so a second store of the same app only needs its address.
 */
export function shopifyAccountEnv(fields: StoreFields, saved: Record<string, string>[] = []): Record<string, string> {
  const domain = storeDomain(fields.domain);
  const clientId = fields.clientId.trim();
  const token = fields.accessToken.trim();
  let secret = fields.clientSecret.trim();
  if (token) {
    if (clientId || secret) throw new ConfigError("Give either the client ID and secret, or an access token, not both.");
    if (!KEY.test(token)) throw new ConfigError("That access token doesn't look right. Copy it again from Shopify.");
    return { MYSHOPIFY_DOMAIN: domain, SHOPIFY_ACCESS_TOKEN: token };
  }
  if (!clientId) throw new ConfigError("Fill in your Shopify app's client ID and secret (steps below the form).");
  if (!secret) secret = saved.find((env) => env.SHOPIFY_CLIENT_ID === clientId)?.SHOPIFY_CLIENT_SECRET ?? "";
  if (!secret) throw new ConfigError("Fill in the client secret too. It's next to the client ID in your app's Settings.");
  if (!KEY.test(clientId) || !KEY.test(secret)) {
    throw new ConfigError("That client ID or secret doesn't look right. Copy them again from your app's Settings.");
  }
  return { MYSHOPIFY_DOMAIN: domain, SHOPIFY_CLIENT_ID: clientId, SHOPIFY_CLIENT_SECRET: secret };
}

/** The preset a tool was added from, when it's one the gateway runs itself (matched by its command). */
export function storePresetFor(upstream: { command?: string; args?: string[] }): Preset | undefined {
  return PRESETS.find((p) => p.store && p.store.command === upstream.command && p.store.args.join(" ") === (upstream.args ?? []).join(" "));
}

/** Short steps for making a Shopify app and finding its keys, shown on the accounts page. */
export function storeSteps(): string[] {
  return [
    "Open dev.shopify.com/dashboard, signed in to the Shopify organization that owns the store, and create an app.",
    "In the app's version, pick the Admin API access scopes the agent may use (for example read_products, write_products, read_orders, read_customers) and release it.",
    "Install the app on each store of that organization you want here.",
    "Open the app's Settings and copy the client ID and client secret here, with the store's .myshopify.com address.",
    "For another store of the same app: add an account with its address and the same client ID. You can leave the secret blank.",
    "A store in another organization (a client's) needs an app made in that organization, or an Admin API access token from its owner.",
  ];
}
