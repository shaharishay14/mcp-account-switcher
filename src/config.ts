import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { z } from "zod";
import { AccountStore, type Credentials } from "./accounts.js";

/** `${NAME}` in a config value is replaced with the environment variable NAME. */
const stringMap = z.record(z.string(), z.string());

const accountSchema = z.union([
  z.string(),
  z.object({
    name: z.string(),
    headers: stringMap.optional(),
    env: stringMap.optional(),
  }),
]);

const upstreamSchema = z
  .object({
    url: z.string().url().optional(),
    command: z.string().optional(),
    args: z.array(z.string()).default([]),
    env: stringMap.default({}),
    auth: z.enum(["oauth", "header", "env", "none"]).default("none"),
    accounts: z.array(accountSchema).min(1),
    default: z.string().optional(),
    write_tools_require_account: z.boolean().default(true),
    /** Upstream tool names to always treat as writes / as reads, when the guess is wrong. */
    write_tools: z.array(z.string()).default([]),
    read_tools: z.array(z.string()).default([]),
    /**
     * For OAuth servers without dynamic client registration (Google, GitHub): your own OAuth client,
     * the scopes to ask for, and extra login parameters. `client_secret` may be `${ENV_NAME}`; the
     * accounts page keeps it in its own encrypted file instead.
     */
    oauth: z
      .object({
        client_id: z.string().min(1).optional(),
        client_secret: z.string().optional(),
        scopes: z.array(z.string()).default([]),
        params: stringMap.default({}),
      })
      .optional(),
  })
  .refine((u) => Boolean(u.url) !== Boolean(u.command), {
    message: "Give exactly one of `url` (HTTP server) or `command` (stdio server).",
  });

const configSchema = z.object({
  upstreams: z.record(z.string(), upstreamSchema).default({}),
});

export type AccountConfig = z.infer<typeof accountSchema>;
export type UpstreamConfig = z.infer<typeof upstreamSchema>;
export type GatewayConfig = z.infer<typeof configSchema>;

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

/** Parse and validate config text (YAML). */
export function parseConfig(text: string): GatewayConfig {
  return validateConfig(parse(text) ?? {});
}

/** Validate a config object (from YAML, or the copy the accounts page saves). */
export function validateConfig(value: unknown): GatewayConfig {
  const result = configSchema.safeParse(value);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `  ${i.path.join(".") || "(root)"}: ${i.message}`);
    throw new ConfigError(`Invalid gateway config:\n${issues.join("\n")}`);
  }
  for (const [tool, upstream] of Object.entries(result.data.upstreams)) {
    if (tool.includes("__")) throw new ConfigError(`Tool name "${tool}" can't contain "__".`);
    const names = upstream.accounts.map(accountName);
    if (upstream.default && !names.includes(upstream.default)) {
      throw new ConfigError(
        `upstreams.${tool}.default is "${upstream.default}", but its accounts are: ${names.join(", ")}.`,
      );
    }
  }
  return result.data;
}

export function loadConfigFile(path: string): GatewayConfig {
  return parseConfig(readFileSync(path, "utf8"));
}

export function accountName(account: AccountConfig): string {
  return typeof account === "string" ? account : account.name;
}

/** Replace `${NAME}` with process.env.NAME. A missing variable is an error, never an empty secret. */
export function expandEnv(
  values: Record<string, string>,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => [
      key,
      value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name: string) => {
        const found = env[name];
        if (found === undefined) {
          throw new ConfigError(`Environment variable ${name} is not set (used in "${key}").`);
        }
        return found;
      }),
    ]),
  );
}

/** Build the credentials for one account from its config. */
function credentialsFor(
  tool: string,
  upstream: UpstreamConfig,
  account: AccountConfig,
  env: NodeJS.ProcessEnv,
): Credentials {
  const name = accountName(account);
  const extra: { headers?: Record<string, string>; env?: Record<string, string> } =
    typeof account === "string" ? {} : account;
  switch (upstream.auth) {
    case "none":
      return { type: "none" };
    case "oauth":
      // Tokens come from `mcp-gateway login` and live in the token store.
      return { type: "oauth" };
    case "header":
      if (!extra.headers) throw new ConfigError(`upstreams.${tool}: account "${name}" needs headers.`);
      return { type: "header", headers: expandEnv(extra.headers, env) };
    case "env":
      if (!extra.env) throw new ConfigError(`upstreams.${tool}: account "${name}" needs env.`);
      return { type: "env", env: expandEnv(extra.env, env) };
  }
}

/** Fill an account store from config. `default` (or else the first account) becomes active. */
export function buildAccountStore(
  config: GatewayConfig,
  env: NodeJS.ProcessEnv = process.env,
): AccountStore {
  const store = new AccountStore();
  for (const [tool, upstream] of Object.entries(config.upstreams)) {
    for (const account of upstream.accounts) {
      store.addAccount(tool, accountName(account), credentialsFor(tool, upstream, account, env));
    }
    if (upstream.default) store.switchAccount(tool, upstream.default);
  }
  return store;
}

/** The OAuth client, scopes and login parameters to use for one upstream, when it has its own client. */
export interface OwnClient {
  client: { client_id: string; client_secret?: string };
  scope?: string;
  params: Record<string, string>;
}

/**
 * Resolve an upstream's own OAuth client. The secret comes from `savedSecret` (the accounts page's
 * encrypted file) or else from the config (with `${ENV}` expanded). Undefined: use dynamic registration.
 */
export function ownClientFor(
  upstream: UpstreamConfig,
  savedSecret?: string,
  env: NodeJS.ProcessEnv = process.env,
): OwnClient | undefined {
  const o = upstream.oauth;
  if (!o?.client_id) return undefined;
  const fromConfig = o.client_secret ? expandEnv({ client_secret: o.client_secret }, env).client_secret : undefined;
  const secret = savedSecret ?? fromConfig;
  return {
    client: secret ? { client_id: o.client_id, client_secret: secret } : { client_id: o.client_id },
    scope: o.scopes.length ? o.scopes.join(" ") : undefined,
    params: o.params,
  };
}
