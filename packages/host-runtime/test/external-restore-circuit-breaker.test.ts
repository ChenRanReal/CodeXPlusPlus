import { describe, expect, it } from "vitest";

import { ExternalRestoreCircuitBreaker } from "../src/external-restore-circuit-breaker.js";

describe("ExternalRestoreCircuitBreaker", () => {
  it("opens after consecutive failures, backs off exponentially, and clears on success", () => {
    let clock = 1_000;
    const breaker = new ExternalRestoreCircuitBreaker({
      now: () => clock,
      failureThreshold: 3,
      backoffScheduleMs: [5_000, 15_000, 30_000],
    });

    expect(breaker.recordFailure("t1")).toBe(0);
    expect(breaker.recordFailure("t1")).toBe(0);
    expect(breaker.remainingCooldownMs("t1")).toBe(0);

    // 3rd consecutive failure opens the breaker for 5s.
    expect(breaker.recordFailure("t1")).toBe(5_000);
    expect(breaker.remainingCooldownMs("t1")).toBe(5_000);
    clock += 2_000;
    expect(breaker.remainingCooldownMs("t1")).toBe(3_000);
    clock += 3_000;
    expect(breaker.remainingCooldownMs("t1")).toBe(0);

    // Next failure escalates to 15s, then 30s, then caps at 30s.
    expect(breaker.recordFailure("t1")).toBe(15_000);
    clock += 15_000;
    expect(breaker.recordFailure("t1")).toBe(30_000);
    clock += 30_000;
    expect(breaker.recordFailure("t1")).toBe(30_000);

    // Independent thread is unaffected.
    expect(breaker.remainingCooldownMs("t2")).toBe(0);

    // Success resets consecutive count and cooldown immediately.
    breaker.recordSuccess("t1");
    expect(breaker.consecutiveFailures("t1")).toBe(0);
    expect(breaker.remainingCooldownMs("t1")).toBe(0);
  });
});
