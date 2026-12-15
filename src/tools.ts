import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import { AccountError } from "./accounts.js";

/** One tool the gateway exposes: its MCP description plus the function that runs it. */
export interface GatewayTool {
  name: string;
  description: string;
  inputSchema: Tool["inputSchema"];
  /** Passed through from the upstream, so clients can tell reads from writes (readOnlyHint, destructiveHint). */
  annotations?: Tool["annotations"];
  title?: string;
  outputSchema?: Tool["outputSchema"];
  handler: (args: Record<string, unknown>) => Promise<CallToolResult>;
}

/** A result carrying some data as pretty JSON text. */
export function ok(data: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

/** A tool error the agent can read and react to (not a protocol crash). */
export function toolError(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

/** Account mistakes become tool errors. Anything else is a real bug, so rethrow it. */
export function fail(err: unknown): CallToolResult {
  if (err instanceof AccountError) return toolError(err.message);
  throw err;
}
