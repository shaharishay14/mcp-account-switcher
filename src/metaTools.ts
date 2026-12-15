import { z } from "zod";
import type { AccountStore } from "./accounts.js";
import { fail, ok, toolError, type GatewayTool } from "./tools.js";

const toolFilter = z.object({ tool: z.string().optional() });
const switchArgs = z.object({ tool: z.string(), name: z.string() });

const toolFilterSchema = {
  type: "object" as const,
  properties: { tool: { type: "string", description: "Only this tool, e.g. gmail" } },
};

/** Tools to pick, either one tool or all of them. */
function pick(store: AccountStore, tool?: string): string[] {
  return tool ? [tool] : store.listTools();
}

/**
 * The three meta tools that let an agent see and change accounts at runtime.
 * They only ever show account names, never credentials.
 */
export function metaTools(store: AccountStore): GatewayTool[] {
  return [
    {
      name: "accounts_list",
      description:
        "List the accounts the gateway holds for each tool, and which one is active. Never shows credentials.",
      inputSchema: toolFilterSchema,
      annotations: { readOnlyHint: true },
      handler: async (args) => {
        const parsed = toolFilter.safeParse(args);
        if (!parsed.success) return toolError("Expected { tool?: string }.");
        try {
          return ok(
            pick(store, parsed.data.tool).map((t) => ({
              tool: t,
              accounts: store.listAccounts(t),
              active: store.getActive(t),
            })),
          );
        } catch (err) {
          return fail(err);
        }
      },
    },
    {
      name: "accounts_current",
      description: "Show the active account for each tool (or for one tool).",
      inputSchema: toolFilterSchema,
      annotations: { readOnlyHint: true },
      handler: async (args) => {
        const parsed = toolFilter.safeParse(args);
        if (!parsed.success) return toolError("Expected { tool?: string }.");
        try {
          return ok(
            Object.fromEntries(pick(store, parsed.data.tool).map((t) => [t, store.getActive(t)])),
          );
        } catch (err) {
          return fail(err);
        }
      },
    },
    {
      name: "accounts_switch",
      description:
        "Make another account the active one for a tool, for this session only. Later calls to that tool use it until you switch again. Other agents connected to the gateway keep their own active account.",
      // Changes only this session's gateway state, nothing in any upstream app.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        type: "object",
        properties: {
          tool: { type: "string", description: "The tool, e.g. gmail" },
          name: { type: "string", description: "The account name, e.g. personal" },
        },
        required: ["tool", "name"],
      },
      handler: async (args) => {
        const parsed = switchArgs.safeParse(args);
        if (!parsed.success) return toolError("Expected { tool: string, name: string }.");
        const { tool, name } = parsed.data;
        try {
          const previous = store.getActive(tool);
          store.switchAccount(tool, name);
          return ok({ tool, active: name, previous });
        } catch (err) {
          return fail(err);
        }
      },
    },
  ];
}
