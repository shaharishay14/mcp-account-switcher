import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMockUpstream } from "./mockUpstream.js";

/**
 * A fake OAuth-protected MCP server: auth server + MCP endpoint in one.
 * - discovery (RFC 9728 + RFC 8414), dynamic client registration, PKCE (S256 only)
 * - access tokens that can be revoked to force a refresh
 * - the MCP endpoint answers whoami with the user the token belongs to
 *
 * `nextUser` plays the part of "the account you click in the browser".
 */
export async function startOAuthServer(options: { staticClient?: { id: string; secret: string } } = {}) {
  const state = {
    /** Query of the last /authorize request (scope, access_type...). */
    lastAuthorize: {} as Record<string, string>,
    /** client_secret sent with each token request. */
    tokenSecrets: [] as (string | null)[],
    nextUser: "nobody",
    registrations: 0,
    codeExchanges: 0,
    refreshes: 0,
    pkceMethods: [] as string[],
  };
  const clients = new Set<string>(options.staticClient ? [options.staticClient.id] : []);
  const codes = new Map<string, { user: string; challenge: string; redirectUri: string }>();
  const accessTokens = new Map<string, string>(); // token -> user
  const refreshTokens = new Map<string, string>(); // token -> user

  const issue = (user: string) => {
    const access = `at-${randomBytes(8).toString("hex")}`;
    const refresh = `rt-${randomBytes(8).toString("hex")}`;
    accessTokens.set(access, user);
    refreshTokens.set(refresh, user);
    return { access_token: access, token_type: "Bearer", expires_in: 3600, refresh_token: refresh };
  };

  let base = "";
  const http: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", base);
    const json = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    };

    if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
      return json(200, { resource: `${base}/mcp`, authorization_servers: [base] });
    }
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      return json(200, {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        // Like Google: with a static client there is no dynamic registration.
        ...(options.staticClient ? {} : { registration_endpoint: `${base}/register` }),
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: options.staticClient ? ["client_secret_post"] : ["none"],
      });
    }
    if (url.pathname === "/register" && req.method === "POST") {
      const body = JSON.parse(await readBody(req)) as Record<string, unknown>;
      const clientId = `client-${++state.registrations}`;
      clients.add(clientId);
      return json(201, { ...body, client_id: clientId, client_id_issued_at: Date.now() / 1000 });
    }
    if (url.pathname === "/authorize") {
      const p = url.searchParams;
      state.pkceMethods.push(p.get("code_challenge_method") ?? "none");
      state.lastAuthorize = Object.fromEntries(p);
      if (!clients.has(p.get("client_id") ?? "") || p.get("code_challenge_method") !== "S256") {
        return json(400, { error: "invalid_request" });
      }
      const code = `code-${randomBytes(8).toString("hex")}`;
      const redirectUri = p.get("redirect_uri") ?? "";
      codes.set(code, { user: state.nextUser, challenge: p.get("code_challenge") ?? "", redirectUri });
      const back = new URL(redirectUri);
      back.searchParams.set("code", code);
      if (p.get("state")) back.searchParams.set("state", p.get("state") as string);
      res.writeHead(302, { Location: back.href }).end();
      return;
    }
    if (url.pathname === "/token" && req.method === "POST") {
      const form = new URLSearchParams(await readBody(req));
      state.tokenSecrets.push(form.get("client_secret"));
      if (options.staticClient && form.get("client_secret") !== options.staticClient.secret) {
        return json(401, { error: "invalid_client" });
      }
      if (form.get("grant_type") === "authorization_code") {
        const entry = codes.get(form.get("code") ?? "");
        codes.delete(form.get("code") ?? "");
        const verifier = form.get("code_verifier") ?? "";
        const challenge = createHash("sha256").update(verifier).digest("base64url");
        if (!entry || entry.challenge !== challenge || entry.redirectUri !== form.get("redirect_uri")) {
          return json(400, { error: "invalid_grant" });
        }
        state.codeExchanges++;
        return json(200, issue(entry.user));
      }
      if (form.get("grant_type") === "refresh_token") {
        const user = refreshTokens.get(form.get("refresh_token") ?? "");
        if (!user) return json(400, { error: "invalid_grant" });
        state.refreshes++;
        return json(200, issue(user));
      }
      return json(400, { error: "unsupported_grant_type" });
    }
    if (url.pathname === "/mcp") {
      const auth = req.headers.authorization ?? "";
      const user = accessTokens.get(auth.replace(/^Bearer /, ""));
      if (!user) {
        return json(401, { error: "invalid_token" }, {
          "WWW-Authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`,
        });
      }
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      const server = createMockUpstream(user);
      res.on("close", () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res);
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise<void>((done) => http.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;

  return {
    url: `${base}/mcp`,
    state,
    /** Make every access token invalid, as if they all expired. */
    expireAccessTokens: () => accessTokens.clear(),
    /** Make refresh tokens invalid too, as if access was revoked. */
    revokeEverything: () => {
      accessTokens.clear();
      refreshTokens.clear();
    },
    close: () => new Promise<void>((done) => http.close(() => done())),
  };
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((done) => {
    let data = "";
    req.on("data", (chunk) => (data += chunk));
    req.on("end", () => done(data));
  });
}
