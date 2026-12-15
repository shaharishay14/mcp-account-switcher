import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 20_000,
    // Never touch the real ~/.mcp-account-switcher from tests.
    env: { GATEWAY_HOME: mkdtempSync(join(tmpdir(), "gateway-test-")) },
  },
});
