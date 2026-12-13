import { describe, expect, it } from "vitest";

import { WaitingSummaryService } from "../src/waiting-summary.js";
import type { DelegationControlApi } from "../src/delegation-types.js";

describe("WaitingSummaryService", () => {
  it("collects questions, pending memories, stopped sources and schedules", async () => {
    const threads: Pick<DelegationControlApi, "list" | "read"> = {
      list: async () => ({
        threads: [
          {
            threadId: "t1",
            harnessId: "codex",
            deepLink: "codex://threads/t1",
            status: "running",
            title: "Needs a choice",
          },
          {
            threadId: "t2",
            harnessId: "codex",
            deepLink: "codex://threads/t2",
            status: "completed",
            title: "Done",
          },
        ],
        nextCursor: null,
      }),
      read: async ({ threadId }) => ({
        threadId,
        harnessId: "codex",
        status: "running",
        turn: null,
        progress: [],
        result: { availability: "available" },
        pendingQuestions:
          threadId === "t1"
            ? [
                {
                  interactionId: "q1",
                  turnId: "turn-1",
                  kind: "requestUserInput",
                  request: { prompt: "Which?" },
                },
              ]
            : [],
      }),
    };
    const waiting = new WaitingSummaryService({
      threads,
      agents: {
        list: async () => [
          {
            id: "reviewer",
            name: "Reviewer",
            description: "",
            instructions: "",
            harnessId: "codex",
            role: "worker",
            memoryEnabled: true,
            createdAt: "2026-12-12T00:00:00.000Z",
            updatedAt: "2026-12-12T00:00:00.000Z",
          },
        ],
        memories: async () => ({
          enabled: true,
          memories: [
            {
              id: "m1",
              agentId: "reviewer",
              project: null,
              text: "Prefer pnpm",
              origin: "agent",
              status: "pending",
              createdAt: "2026-12-12T00:00:00.000Z",
              updatedAt: "2026-12-12T00:00:00.000Z",
            },
          ],
        }),
      },
      sources: {
        inbox: async () => [
          {
            key: "acme/cnc#12",
            provider: "github",
            repo: "acme/cnc",
            number: 12,
            title: "Spindle",
            url: "https://github.com/acme/cnc/issues/12",
            importedAt: "2026-12-12T00:00:00.000Z",
            threadId: "t3",
            status: "stopped",
            stopReason: "Issue was closed on GitHub",
            stoppedAt: "2026-12-12T01:00:00.000Z",
          },
        ],
      },
      schedules: {
        list: async () => [
          {
            id: "s1",
            threadId: "t4",
            message: "later",
            mode: "at",
            sendAt: Date.parse("2026-12-13T00:00:00Z"),
            attempts: 0,
            createdAt: "2026-12-12T00:00:00.000Z",
            status: "pending",
          },
        ],
      },
    });
    const summary = await waiting.list();
    expect(summary.questions).toHaveLength(1);
    expect(summary.questions[0]?.threadId).toBe("t1");
    expect(summary.memories).toEqual([
      expect.objectContaining({ agentId: "reviewer", entryId: "m1" }),
    ]);
    expect(summary.sources[0]?.key).toBe("acme/cnc#12");
    expect(summary.schedules[0]?.id).toBe("s1");
  });
});
