import { describe, expect, it } from "vitest";
import { checkName, checkUrl, LiveConfig } from "../src/liveConfig.js";
import { findPreset, PRESETS } from "../src/presets.js";

describe("presets", () => {
  it("are all valid tools the page can add", () => {
    const ids = PRESETS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const p of PRESETS) {
      expect(checkName("Tool", p.id)).toBe(p.id);
      expect(checkUrl(p.url)).toMatch(/^https:\/\//);
      expect(p.docs).toMatch(/^https:\/\//);
      for (const w of p.writeTools) expect(w).toMatch(/^[a-z_]+$/);
    }
  });

  it("marks the servers that need your own OAuth client", () => {
    expect(PRESETS.filter((p) => p.ownClient).map((p) => p.id)).toEqual(["gmail", "gdrive", "gcalendar", "github"]);
    expect(findPreset("gmail")?.ownClient?.scopes[0]).toBe("https://www.googleapis.com/auth/gmail.readonly");
    expect(findPreset("nope")).toBeUndefined();
  });

  it("keeps a preset's write tools when added", async () => {
    const live = new LiveConfig({ upstreams: {} });
    const supabase = findPreset("supabase")!;
    await live.addTool("supabase", supabase.url, "oauth", "work", { write_tools: supabase.writeTools });
    expect(live.config.upstreams.supabase?.write_tools).toContain("execute_sql");
  });
});
