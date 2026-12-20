import { describe, expect, it } from "vitest";
import { FIRST_WAIT, FREE_TRIES, MAX_WAIT, NameLimiter } from "../src/nameLimit.js";

describe("per-name sign-in limit", () => {
  it("allows five wrong tries, then a 1 minute wait that doubles with each further wrong try", () => {
    let clock = 0;
    const limit = new NameLimiter(() => clock);
    for (let i = 1; i < FREE_TRIES; i++) limit.failed("alex");
    expect(limit.waitFor("alex")).toBe(0);
    limit.failed("alex");
    expect(limit.waitFor("alex")).toBe(FIRST_WAIT);
    clock += FIRST_WAIT;
    expect(limit.waitFor("alex")).toBe(0);
    limit.failed("alex");
    expect(limit.waitFor("alex")).toBe(2 * FIRST_WAIT);
    clock += 2 * FIRST_WAIT;
    limit.failed("alex");
    expect(limit.waitFor("alex")).toBe(4 * FIRST_WAIT);
  });

  it("never waits longer than an hour", () => {
    const limit = new NameLimiter(() => 0);
    for (let i = 0; i < 40; i++) limit.failed("alex");
    expect(limit.waitFor("alex")).toBe(MAX_WAIT);
  });

  it("counts each name on its own and starts over after a right try", () => {
    const limit = new NameLimiter(() => 0);
    for (let i = 0; i < FREE_TRIES; i++) limit.failed("alex");
    expect(limit.waitFor("sam")).toBe(0);
    limit.succeeded("alex");
    expect(limit.waitFor("alex")).toBe(0);
  });
});
