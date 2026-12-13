import { describe, expect, it } from "vitest";

import {
  formatQuotaAdvice,
  quotaAdvice,
  windowPace,
  type QuotaPaceWindow,
} from "../src/quota-pace.js";

const HOUR = 60 * 60_000;

function window(
  overrides: Partial<QuotaPaceWindow> & Pick<QuotaPaceWindow, "label">,
): QuotaPaceWindow {
  return {
    usedPercent: 50,
    resetsAt: Date.parse("2026-12-12T18:00:00Z"),
    windowMinutes: 5 * 60,
    ...overrides,
  };
}

describe("windowPace", () => {
  it("reports exhausted and early before enough of the window has elapsed", () => {
    const now = Date.parse("2026-12-12T13:10:00Z");
    expect(windowPace(window({ usedPercent: 100, resetsAt: now + HOUR }), now)?.pace).toBe(
      "exhausted",
    );
    expect(
      windowPace(
        window({ usedPercent: 20, resetsAt: now + 4.8 * HOUR, windowMinutes: 5 * 60 }),
        now,
      )?.pace,
    ).toBe("early");
  });

  it("flags over when the projected finish exceeds the cap with margin", () => {
    const now = Date.parse("2026-12-12T15:00:00Z");
    const pace = windowPace(
      window({ usedPercent: 80, resetsAt: now + 2 * HOUR, windowMinutes: 5 * 60 }),
      now,
    );
    expect(pace?.pace).toBe("over");
    expect(pace?.runsOutAt).toBeTypeOf("number");
  });

  it("flags under near reset when much quota would be wasted", () => {
    const now = Date.parse("2026-12-12T17:00:00Z");
    const pace = windowPace(
      window({
        usedPercent: 20,
        resetsAt: now + HOUR,
        windowMinutes: 7 * 24 * 60,
      }),
      now,
    );
    expect(pace?.pace).toBe("under");
    expect(pace?.wastePercent).toBeGreaterThan(25);
  });
});

describe("quotaAdvice", () => {
  it("prefers wait-reset for a tight short window and never invents reset cards", () => {
    const now = Date.parse("2026-12-12T16:00:00Z");
    const advice = quotaAdvice(
      [
        window({
          label: "5h",
          usedPercent: 95,
          resetsAt: now + HOUR,
          windowMinutes: 5 * 60,
        }),
        window({
          label: "weekly",
          usedPercent: 10,
          resetsAt: now + 2 * 24 * HOUR,
          windowMinutes: 7 * 24 * 60,
        }),
      ],
      now,
    );
    expect(advice.map((item) => item.kind)).toEqual(["wait-reset"]);
    expect(formatQuotaAdvice(advice[0]!)).toMatch(/偏紧|wait/u);
  });

  it("suggests use-more on a long window that would otherwise waste quota", () => {
    const now = Date.parse("2026-12-12T17:00:00Z");
    const advice = quotaAdvice(
      [
        window({
          label: "weekly",
          usedPercent: 15,
          resetsAt: now + HOUR,
          windowMinutes: 7 * 24 * 60,
        }),
      ],
      now,
    );
    expect(advice.map((item) => item.kind)).toEqual(["use-more"]);
  });
});
