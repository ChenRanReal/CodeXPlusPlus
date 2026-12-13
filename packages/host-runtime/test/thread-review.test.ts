import { describe, expect, it } from "vitest";

import {
  buildCiFailurePrompt,
  buildReviewNotesPrompt,
  ThreadReviewService,
} from "../src/thread-review.js";

describe("buildReviewNotesPrompt", () => {
  it("batches every note into one ask", () => {
    const prompt = buildReviewNotesPrompt([
      { path: "src/a.ts", line: 12, note: "Null check missing" },
      { path: "src/b.ts", line: 4, note: "Prefer early return" },
    ]);
    expect(prompt).toContain("src/a.ts:12 — Null check missing");
    expect(prompt).toContain("src/b.ts:4 — Prefer early return");
    expect(prompt).toContain("Address every note in one reply");
  });
});

describe("buildCiFailurePrompt", () => {
  it("asks for a plan before any edit", () => {
    const prompt = buildCiFailurePrompt([
      { name: "unit", summary: "Expected 1, got 0", url: "https://ci.example/1" },
    ]);
    expect(prompt).toContain("Do not edit files or push commits yet");
    expect(prompt).toContain("unit");
    expect(prompt).toContain("wait for confirmation");
  });
});

describe("ThreadReviewService", () => {
  it("sends the composed prompts to the Thread", async () => {
    const sent: string[] = [];
    const review = new ThreadReviewService({
      send: async (_threadId, text) => {
        sent.push(text);
      },
    });
    await review.notes({
      threadId: "t1",
      notes: [{ path: "a.ts", line: 1, note: "typo" }],
    });
    await review.ci({
      threadId: "t1",
      checks: [{ name: "lint" }],
    });
    expect(sent).toHaveLength(2);
    expect(sent[0]).toContain("a.ts:1 — typo");
    expect(sent[1]).toContain("lint");
  });
});
