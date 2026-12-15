import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { AccountStore } from "./accounts.js";
import type { UpstreamConfig } from "./config.js";
import { safeMessage } from "./redact.js";
import type { UpstreamPool } from "./upstreams.js";
import { isWriteTool } from "./writeGuard.js";
import { fail, toolError, type GatewayTool } from "./tools.js";

/** The separator between the tool name and the upstream's own tool name: gmail__search_threads. */
const SEPARATOR = "__";

/** Where the account used is recorded in a result's `_meta`. */
const ACCOUNT_META_KEY = "mcp-account-switcher/account";

/**
 * Fetch the upstream's tool list (using the active account) and re-export each tool
 * as `<tool>__<name>`, with an optional `account` argument added.
 */
export type GuardSettings = Pick<UpstreamConfig, "write_tools_require_account" | "write_tools" | "read_tools">;

const SAFE_DEFAULTS: GuardSettings = { write_tools_require_account: true, write_tools: [], read_tools: [] };

export async function proxiedTools(
  tool: string,
  store: AccountStore,
  pool: UpstreamPool,
  guard: GuardSettings = SAFE_DEFAULTS,
): Promise<GatewayTool[]> {
  const active = store.getCredentials(tool);
  const client = await pool.getClient(tool, active.account, active.credentials);
  const { tools } = await client.listTools();
  return tools.map((upstreamTool) =>
    wrap(tool, upstreamTool, store, pool, guard.write_tools_require_account && isWriteTool(upstreamTool, guard)),
  );
}

function wrap(
  tool: string,
  upstreamTool: Tool,
  store: AccountStore,
  pool: UpstreamPool,
  needsAccount: boolean,
): GatewayTool {
  const accounts = store.listAccounts(tool);
  const name = `${tool}${SEPARATOR}${upstreamTool.name}`;
  return {
    name,
    ...(upstreamTool.title !== undefined && { title: upstreamTool.title }),
    ...(upstreamTool.annotations !== undefined && { annotations: upstreamTool.annotations }),
    ...(upstreamTool.outputSchema !== undefined && { outputSchema: upstreamTool.outputSchema }),
    description: needsAccount
      ? `[${tool}] [write: always pass account] ${upstreamTool.description ?? upstreamTool.name}`
      : `[${tool}] ${upstreamTool.description ?? upstreamTool.name}`,
    inputSchema: {
      ...upstreamTool.inputSchema,
      properties: {
        ...upstreamTool.inputSchema.properties,
        account: {
          type: "string",
          enum: accounts,
          description: needsAccount
            ? `Required: which ${tool} account does this. This tool changes data, so the active account is never used by default.`
            : `Which ${tool} account to use for this call. Leave out to use the active one.`,
        },
      },
      ...(needsAccount && {
        required: [...new Set([...(upstreamTool.inputSchema.required ?? []), "account"])],
      }),
    },
    handler: async (args) => {
      const { account: override, ...rest } = args;
      if (override !== undefined && typeof override !== "string") {
        return toolError("`account` must be a string.");
      }
      // The write guard: a send/delete/update never falls back to the active account.
      if (needsAccount && override === undefined) {
        return toolError(
          `${name} changes data, so it needs an explicit account. ` +
            `Call it again with "account" set to one of: ${accounts.join(", ")}. ` +
            `(The active account is "${store.getActive(tool)}", but write tools never use it by default.)`,
        );
      }
      let resolved;
      try {
        resolved = store.getCredentials(tool, override);
      } catch (err) {
        return fail(err);
      }

      let result: CallToolResult;
      try {
        const client = await pool.getClient(tool, resolved.account, resolved.credentials);
        result = (await client.callTool({ name: upstreamTool.name, arguments: rest })) as CallToolResult;
      } catch (err) {
        return withAccount(
          toolError(`Call to ${tool} as "${resolved.account}" failed: ${safeMessage(err)}`),
          tool,
          resolved.account,
        );
      }
      return withAccount(result, tool, resolved.account);
    },
  };
}

/** Say which account acted: a line the agent reads, plus a machine-readable `_meta` entry. */
function withAccount(result: CallToolResult, tool: string, account: string): CallToolResult {
  return {
    ...result,
    content: [...(result.content ?? []), { type: "text", text: `(${tool} account: ${account})` }],
    _meta: { ...result._meta, [ACCOUNT_META_KEY]: `${tool}/${account}` },
  };
}
