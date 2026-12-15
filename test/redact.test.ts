import { describe, expect, it } from "vitest";
import { addSecret, redact } from "../src/redact.js";

describe("redact", () => {
  it("removes values it was told are secret", () => {
    addSecret("sbp_live_0123456789abcdef");
    expect(redact("upstream said: bad key sbp_live_0123456789abcdef")).toBe("upstream said: bad key [redacted]");
  });

  it("removes things that look like tokens", () => {
    expect(redact("Authorization: Bearer abc.def-123")).toBe("Authorization: Bearer [redacted]");
    expect(redact('{"access_token":"at-1","refresh_token":"rt-2"}')).toBe(
      '{"access_token":"[redacted]","refresh_token":"[redacted]"}',
    );
    expect(redact("GET /cb?code=xyz&state=s1")).toBe("GET /cb?code=[redacted]&state=s1");
    expect(redact("token eyJhbGciOiJI.eyJzdWIiOiIx.c2lnbmF0dXJl here")).toBe("token [redacted] here");
  });

  it("leaves normal text alone", () => {
    expect(redact('Account "work" for "gmail" is not logged in yet.')).toBe(
      'Account "work" for "gmail" is not logged in yet.',
    );
  });
});
