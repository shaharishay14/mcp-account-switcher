import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { buildAccountStore, parseConfig } from "../src/config.js";
import { startHttpUpstream } from "./fixtures/httpUpstream.js";
import { connectAgent } from "./fixtures/helpers.js";

const tsx = fileURLToPath(new URL("../node_modules/.bin/tsx", import.meta.url));
const stdioUpstream = fileURLToPath(new URL("./fixtures/stdio-upstream.ts", import.meta.url));

// The real connector, real processes, real HTTP. No mocks inside the gateway.
describe("stdio upstream: one process per account", () => {
  it("routes each account to its own server process", async () => {
    const config = parseConfig(`
upstreams:
  notes:
    command: ${JSON.stringify(tsx)}
    args: [${JSON.stringify(stdioUpstream)}]
    auth: env
    accounts:
      - name: work
        env: { MOCK_IDENTITY: "\${WORK_ID}" }
      - name: personal
        env: { MOCK_IDENTITY: "\${PERSONAL_ID}" }
    default: personal
`);
    const store = buildAccountStore(config, { WORK_ID: "alice@work", PERSONAL_ID: "alice@home" });
    const agent = await connectAgent({ config, store });

    expect((await agent.call("notes__whoami")).texts).toEqual(["alice@home", "(notes account: personal)"]);
    expect((await agent.call("notes__whoami", { account: "work" })).texts[0]).toBe("alice@work");
    expect(agent.gateway.pool.size).toBe(2);

    await agent.close();
  });
});

describe("HTTP upstream: one server, a different token per account", () => {
  let upstream: Awaited<ReturnType<typeof startHttpUpstream>>;
  beforeAll(async () => {
    upstream = await startHttpUpstream();
  });
  afterAll(async () => {
    await upstream.close();
  });

  it("sends each account's headers", async () => {
    const config = parseConfig(`
upstreams:
  gmail:
    url: ${upstream.url}
    auth: header
    accounts:
      - name: work
        headers: { Authorization: "Bearer \${GMAIL_WORK}" }
      - name: personal
        headers: { Authorization: "Bearer \${GMAIL_PERSONAL}" }
`);
    const store = buildAccountStore(config, { GMAIL_WORK: "bob-work", GMAIL_PERSONAL: "bob-home" });
    const agent = await connectAgent({ config, store });

    expect((await agent.call("gmail__whoami")).texts[0]).toBe("bob-work");
    await agent.call("accounts_switch", { tool: "gmail", name: "personal" });
    expect((await agent.call("gmail__whoami")).texts[0]).toBe("bob-home");
    expect((await agent.call("gmail__echo", { text: "yo", account: "work" })).texts[0]).toBe(
      "bob-work: yo",
    );

    await agent.close();
  });

  it("refuses an oauth account that hasn't logged in yet", async () => {
    const config = parseConfig(`
upstreams:
  gmail:
    url: ${upstream.url}
    auth: oauth
    accounts: [work]
`);
    const agent = await connectAgent({ config, store: buildAccountStore(config) });
    // Listing can't reach the upstream either, so call the tool name directly.
    const result = await agent.call("gmail__whoami");
    expect(result.isError).toBe(true);
    expect(result.texts[0]).toContain('Account "work" for "gmail" is not logged in yet.');
    await agent.close();
  });
});
