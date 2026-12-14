import { describe, expect, it, vi } from "vitest";

import { harnessIdSchema } from "@codexplus/shared-contracts";

import { DelegationControlRegistry } from "../src/delegation-control-registry.js";
import { routeDelegationRequest } from "../src/delegation-control-server.js";
import { compactDelegationOutput } from "../src/delegation-cli-output.js";
import { textDelegationOutput } from "../src/delegation-cli-text.js";
import {
  DelegationControlError,
  type DelegationControlRegistration,
  type DelegationThreadSnapshot,
  type DelegationThreadStatus,
} from "../src/delegation-types.js";
import { QuestionInteractions } from "../src/question-interactions.js";

function makeSnapshot(
  threadId: string,
  status: DelegationThreadStatus,
  options: {
    turnId?: string;
    pendingQuestions?: DelegationThreadSnapshot["pendingQuestions"];
    text?: string;
  } = {},
): DelegationThreadSnapshot {
  const turnId = options.turnId ?? `${threadId}-turn-1`;
  return {
    threadId,
    harnessId: "pi",
    status,
    title: threadId,
    turn: { turnId, status },
    result:
      status === "completed"
        ? { availability: "available", text: options.text ?? `done:${threadId}` }
        : { availability: "pending" },
    progress: [],
    pendingQuestions: options.pendingQuestions ?? [],
  };
}

function makeRegistry(initial: Record<string, DelegationThreadSnapshot>) {
  const states = new Map<string, DelegationThreadSnapshot>(Object.entries(initial));
  const listeners = new Set<(threadId: string) => void>();
  const readCounts = new Map<string, number>();

  const registration: DelegationControlRegistration = {
    listHarnesses: vi.fn(async () => ({
      harnesses: [harnessIdSchema.parse("codex"), harnessIdSchema.parse("pi")],
    })),
    inspect: vi.fn(),
    start: vi.fn(),
    send: vi.fn(async ({ threadId }) => ({
      threadId,
      turnId: `${threadId}-turn-next`,
      harnessId: "pi" as const,
      status: "running" as const,
      next: { read: "", wait: "" },
    })),
    cancel: vi.fn(async ({ threadId }) => ({
      threadId,
      turnId: states.get(threadId)?.turn?.turnId ?? null,
      harnessId: "pi" as const,
      cancelled: true,
    })),
    read: vi.fn(async ({ threadId }) => {
      readCounts.set(threadId, (readCounts.get(threadId) ?? 0) + 1);
      const snapshot = states.get(threadId);
      if (!snapshot) throw new DelegationControlError("THREAD_NOT_FOUND", `Missing ${threadId}`);
      return snapshot;
    }),
    wait: vi.fn(),
    answer: vi.fn(),
    list: vi.fn(async () => ({ threads: [], nextCursor: null })),
    canHandleStart: () => true,
    ownsThread: (threadId) => states.has(threadId),
    onThreadIdle: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  // Use a very long fallback poll to prove event-driven wakeups drive completion.
  const registry = new DelegationControlRegistry({ waitFallbackPollMs: 60_000 });
  registry.register(registration);

  const wake = (threadId: string) => {
    for (const listener of listeners) listener(threadId);
  };

  return { registry, registration, states, readCounts, wake };
}

describe("event-driven multi-thread wait and question wakeups", () => {
  it("wakes waitMany(any) immediately on event without polling and formats compact/text", async () => {
    const { registry, states, readCounts, wake } = makeRegistry({
      t1: makeSnapshot("t1", "running"),
      t2: makeSnapshot("t2", "running"),
    });

    const pending = routeDelegationRequest(
      { api: registry, watchApi: registry },
      "/v1/thread/wait",
      {
        threadIds: ["t1", "t2"],
        when: "any",
        view: "result",
        timeoutMs: 30_000,
      },
    );

    await new Promise((resolve) => setTimeout(resolve, 15));
    states.set("t2", makeSnapshot("t2", "completed", { text: "t2 finished" }));
    wake("t2");

    const result = await pending;
    expect(result).toMatchObject({
      when: "any",
      timedOut: false,
      readyThreadIds: ["t2"],
    });
    // Only t2 was re-read after the wake event; t1 stayed at its initial read.
    expect(readCounts.get("t1")).toBe(1);
    expect(readCounts.get("t2")).toBe(2);

    expect(compactDelegationOutput("thread wait", result, "result")).toMatchObject({
      when: "any",
      timedOut: false,
      ready: ["codex://threads/t2"],
      threads: [
        { thread: "codex://threads/t1", status: "running" },
        { thread: "codex://threads/t2", status: "completed" },
      ],
    });
    const text = textDelegationOutput("thread wait", result, "result");
    expect(text).toContain("when: any   timedOut: false   ready: 1/2");
    expect(text).toContain("t2 finished");
    registry.close();
  });

  it("wakes waitMany(all) when every Thread finishes or asks a Question, and returns timedOut on expiry", async () => {
    const { registry, states, wake } = makeRegistry({
      a: makeSnapshot("a", "running"),
      b: makeSnapshot("b", "running"),
    });

    const pendingAll = registry.waitMany({
      threadIds: ["a", "b"],
      when: "all",
      view: "result",
      timeoutMs: 30_000,
    });

    await new Promise((resolve) => setTimeout(resolve, 15));
    states.set("a", makeSnapshot("a", "completed"));
    wake("a");

    await new Promise((resolve) => setTimeout(resolve, 15));
    states.set(
      "b",
      makeSnapshot("b", "running", {
        pendingQuestions: [
          {
            interactionId: "q-1",
            kind: "requestUserInput",
            turnId: "b-turn-1",
            request: { questions: [] },
          },
        ],
      }),
    );
    wake("b");

    const allDone = await pendingAll;
    expect(allDone).toMatchObject({
      when: "all",
      timedOut: false,
      readyThreadIds: ["a", "b"],
    });

    states.set("b", makeSnapshot("b", "running"));
    const timedOut = await registry.waitMany({
      threadIds: ["a", "b"],
      when: "all",
      view: "result",
      timeoutMs: 30,
    });
    expect(timedOut).toMatchObject({
      when: "all",
      timedOut: true,
      readyThreadIds: ["a"],
    });
    registry.close();
  });

  it("rejects invalid waitMany payloads (duplicate, empty, or mutually exclusive threadId)", async () => {
    const { registry } = makeRegistry({ t1: makeSnapshot("t1", "completed") });
    for (const body of [
      { threadId: "t1", threadIds: ["t1"], when: "any", view: "result", timeoutMs: 1000 },
      { threadIds: [], when: "any", view: "result", timeoutMs: 1000 },
      { threadIds: ["t1", "t1"], when: "any", view: "result", timeoutMs: 1000 },
      { threadIds: ["t1"], when: "invalid", view: "result", timeoutMs: 1000 },
    ]) {
      await expect(
        routeDelegationRequest({ api: registry, watchApi: registry }, "/v1/thread/wait", body),
      ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    }
    registry.close();
  });

  it("nudges watch immediately when QuestionInteractions registers a pending Question", async () => {
    const { registry, registration, states, wake } = makeRegistry({
      child: makeSnapshot("child", "running"),
      parent: makeSnapshot("parent", "completed"),
    });
    const questions = new QuestionInteractions({
      run: async (_threadId, op) => op(),
      resolved: async () => undefined,
      registered: (threadId) => wake(threadId),
      diagnose: () => undefined,
    });

    await registry.watch({ threadId: "child", notifyThreadId: "parent", timeoutMs: 60_000 });
    expect(registration.send).not.toHaveBeenCalled();

    states.set(
      "child",
      makeSnapshot("child", "running", {
        pendingQuestions: [
          {
            interactionId: "q-live",
            kind: "requestUserInput",
            turnId: "child-turn-1",
            request: { questions: [] },
          },
        ],
      }),
    );
    questions.register({
      requestId: "req-1",
      threadId: "child",
      turnId: "child-turn-1",
      harnessId: "pi",
      request: { questions: [] },
      respond: async () => undefined,
    });

    // Well below the 2000ms fallback poll interval: proves immediate nudge delivery.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(registration.send).toHaveBeenCalledOnce();
    expect(vi.mocked(registration.send).mock.calls[0]?.[0]).toMatchObject({
      threadId: "parent",
      message: expect.stringContaining("q-live"),
    });
    registry.close();
  });

  it("rejects thread send --interrupt with STALE_THREAD_STATE before cancelling when expectedTurnId mismatches", async () => {
    const { registry, registration } = makeRegistry({
      target: makeSnapshot("target", "running", { turnId: "turn-2" }),
    });

    await expect(
      registry.send({
        threadId: "target",
        message: "steer old",
        interrupt: true,
        expectedTurnId: "turn-1",
      }),
    ).rejects.toMatchObject({
      code: "STALE_THREAD_STATE",
      details: { expectedTurnId: "turn-1", currentTurnId: "turn-2", notStarted: true },
    });
    expect(registration.cancel).not.toHaveBeenCalled();
    expect(registration.send).not.toHaveBeenCalled();
    registry.close();
  });
});
