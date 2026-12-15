import type { Tool } from "@modelcontextprotocol/sdk/types.js";

/** Words that mean a tool changes something. Matched against the words of its name. */
const WRITE_WORDS = new Set([
  "send", "reply", "forward", "delete", "remove", "trash", "destroy", "drop", "purge",
  "update", "edit", "modify", "patch", "set", "put", "create", "add", "insert", "new",
  "write", "save", "upload", "post", "publish", "share", "invite", "apply", "execute",
  "exec", "run", "deploy", "merge", "rebase", "reset", "restore", "pause", "cancel",
  "archive", "unarchive", "move", "rename", "copy", "duplicate", "label", "unlabel",
  "mark", "approve", "confirm", "revoke", "grant", "transfer", "pay", "book", "schedule",
  "enable", "disable", "start", "stop", "kill", "assign", "comment", "react", "respond",
  "accept", "decline", "import", "migrate", "rollback", "submit", "subscribe", "unsubscribe",
]);

/** "execute_sql" -> [execute, sql]; "createPage" -> [create, page]; "notion-update-page" -> [notion, update, page]. */
export function nameWords(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

export interface GuardConfig {
  write_tools: string[];
  read_tools: string[];
}

/**
 * Is this upstream tool a write (send, delete, update...)? In order:
 * 1. your config: `write_tools` / `read_tools` lists win
 * 2. the server's own hints: readOnlyHint true = read; readOnlyHint false or destructiveHint true = write
 * 3. the tool's name: any write word (send, delete, execute...) = write
 */
export function isWriteTool(tool: Tool, config: GuardConfig): boolean {
  if (config.write_tools.includes(tool.name)) return true;
  if (config.read_tools.includes(tool.name)) return false;
  const hints = tool.annotations;
  if (hints?.readOnlyHint === true) return false;
  if (hints?.readOnlyHint === false || hints?.destructiveHint === true) return true;
  return nameWords(tool.name).some((w) => WRITE_WORDS.has(w));
}
