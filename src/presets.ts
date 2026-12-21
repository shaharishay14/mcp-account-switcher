/**
 * Known MCP servers (M8b), so adding one is a pick from a list instead of typing a URL.
 *
 * Every URL here comes from the vendor's own docs (see `docs`), checked Dec 14 2026. A preset fills in
 * the URL and login type, and lists the vendor's write tools so the write guard always asks for an
 * explicit account on them, even when the name alone wouldn't give it away.
 */
export interface Preset {
  /** Used as the tool name: `supabase` gives `supabase__list_projects`. */
  id: string;
  name: string;
  url: string;
  /** Where the URL and login details come from. */
  docs: string;
  /** Tools that change something (sent to `write_tools`). */
  writeTools: string[];
  /**
   * Set when the server's sign-in has no dynamic client registration, so you create your own OAuth
   * client first (M8c). The scopes are what the gateway asks for when you log in.
   */
  ownClient?: { provider: "google" | "github"; scopes: string[]; params: Record<string, string> };
}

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
    // Shopify's own remote server for running a store (the one behind its Claude and ChatGPT apps).
    // One login = one store, so give each store its own account. The tools with "create", "update",
    // "set", "add" or "upload" in their names are caught by the write guard already; graphql_mutation
    // isn't, so it's listed here. switch-shop is listed too: it moves a login to another store, so it
    // always needs an explicit account.
    id: "shopify",
    name: "Shopify",
    url: "https://setup.shopify.com/mcp",
    docs: "https://shopify.dev/docs/apps/build/ai-toolkit",
    writeTools: ["graphql_mutation", "switch-shop"],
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
