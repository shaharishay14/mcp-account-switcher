import { describe, expect, it } from "vitest";
import { buildAccountStore, ConfigError, expandEnv, parseConfig } from "../src/config.js";

describe("parseConfig", () => {
  it("reads the plan's example shape", () => {
    const config = parseConfig(`
upstreams:
  gmail:
    url: https://example.com/mcp
    auth: oauth
    accounts: [work, personal]
    default: work
    write_tools_require_account: true
`);
    expect(config.upstreams.gmail).toMatchObject({
      url: "https://example.com/mcp",
      auth: "oauth",
      accounts: ["work", "personal"],
      default: "work",
    });
  });

  it("treats an empty file as no upstreams", () => {
    expect(parseConfig("")).toEqual({ upstreams: {} });
  });

  it("needs exactly one of url or command", () => {
    expect(() => parseConfig("upstreams:\n  x:\n    accounts: [a]\n")).toThrow(/exactly one of/);
    expect(() =>
      parseConfig("upstreams:\n  x:\n    url: https://a.b\n    command: node\n    accounts: [a]\n"),
    ).toThrow(/exactly one of/);
  });

  it("rejects a default that isn't one of the accounts", () => {
    expect(() =>
      parseConfig("upstreams:\n  x:\n    url: https://a.b\n    accounts: [a]\n    default: b\n"),
    ).toThrow(ConfigError);
  });

  it("rejects a tool name with the separator in it", () => {
    expect(() => parseConfig("upstreams:\n  a__b:\n    url: https://a.b\n    accounts: [a]\n")).toThrow(
      /can't contain/,
    );
  });
});

describe("expandEnv", () => {
  it("fills ${NAME} from the environment", () => {
    expect(expandEnv({ Authorization: "Bearer ${TOKEN}" }, { TOKEN: "abc" })).toEqual({
      Authorization: "Bearer abc",
    });
  });

  it("fails loudly on a missing variable instead of sending an empty secret", () => {
    expect(() => expandEnv({ Authorization: "Bearer ${NOPE}" }, {})).toThrow(
      'Environment variable NOPE is not set (used in "Authorization").',
    );
  });
});

describe("buildAccountStore", () => {
  it("adds every account and makes the default active", () => {
    const store = buildAccountStore(
      parseConfig(`
upstreams:
  gmail:
    url: https://a.b
    auth: header
    accounts:
      - name: work
        headers: { Authorization: "Bearer \${W}" }
      - name: personal
        headers: { Authorization: "Bearer \${P}" }
    default: personal
`),
      { W: "w", P: "p" },
    );
    expect(store.listAccounts("gmail")).toEqual(["work", "personal"]);
    expect(store.getCredentials("gmail")).toEqual({
      tool: "gmail",
      account: "personal",
      credentials: { type: "header", headers: { Authorization: "Bearer p" } },
    });
  });

  it("needs headers for auth: header", () => {
    expect(() =>
      buildAccountStore(parseConfig("upstreams:\n  x:\n    url: https://a.b\n    auth: header\n    accounts: [a]\n")),
    ).toThrow(/needs headers/);
  });
});
