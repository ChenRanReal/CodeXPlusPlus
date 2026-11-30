import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { CodexTurnProjector, MAX_PROJECTED_COMMAND_OUTPUT_CHARS } from "@codexhost/protocol-core";
import {
  hostItemIdSchema,
  hostThreadIdSchema,
  hostTurnIdSchema,
} from "@codexhost/shared-contracts";
import { afterEach, describe, expect, it } from "vitest";

import { projectDelegationThreadSnapshot } from "../src/delegation-snapshot.js";
import { MAX_WAIT_MANY_THREADS, validateWaitManyInput } from "../src/delegation-wait-many.js";
import { FileDelegationWatchStore } from "../src/delegation-watch-store.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("delegation and projection transfer budgets", () => {
  it("strips raw tool outputs, command logs, diffs, and reasoning from delegation read snapshots", () => {
    const giantOutput = "x".repeat(200_000);
    const snapshot = projectDelegationThreadSnapshot({
      threadId: "thread-budget",
      harnessId: "codex",
      thread: { name: "Budget check", status: { type: "idle" } },
      running: false,
      view: "result",
      turns: [
        {
          id: "turn-1",
          status: "completed",
          items: [
            { id: "u1", type: "userMessage", content: [{ type: "text", text: "run tests" }] },
            { id: "r1", type: "reasoning", text: giantOutput },
            {
              id: "c1",
              type: "commandExecution",
              command: "npm test",
              aggregatedOutput: giantOutput,
            },
            { id: "f1", type: "fileChange", changes: [{ path: "a.ts", diff: giantOutput }] },
            { id: "a1", type: "agentMessage", phase: "commentary", text: "working..." },
            { id: "a2", type: "agentMessage", phase: "final", text: "All tests passed." },
          ],
        },
      ],
    });
    const wireBytes = Buffer.byteLength(JSON.stringify(snapshot), "utf8");
    expect(wireBytes).toBeLessThan(2_048);
    expect(snapshot.result).toEqual({ availability: "available", text: "All tests passed." });
  });

  it("enforces bounded Turn ranges (max 50) and bounded multi-thread waits (max 16)", () => {
    const turns = Array.from({ length: 60 }, (_, index) => ({
      id: `turn-${index + 1}`,
      status: "completed",
      items: [
        { id: `u-${index}`, type: "userMessage", content: [{ type: "text", text: `q${index}` }] },
        { id: `a-${index}`, type: "agentMessage", phase: "final", text: `a${index}` },
      ],
    }));
    expect(() =>
      projectDelegationThreadSnapshot({
        threadId: "thread-turns",
        harnessId: "pi",
        thread: { status: { type: "idle" } },
        running: false,
        view: "messages",
        from: 1,
        to: 51,
        turns,
      }),
    ).toThrow(/at most 50 Turns/u);

    expect(() =>
      validateWaitManyInput({
        threadIds: Array.from({ length: MAX_WAIT_MANY_THREADS + 1 }, (_, i) => `t-${i}`),
        when: "all",
        view: "result",
        timeoutMs: 1_000,
      }),
    ).toThrow(/At most 16 Threads/u);
  });

  it("keeps persisted watch records metadata-only and under 1 KiB", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "codexhost-watch-budget-"));
    tempDirs.push(dir);
    const store = new FileDelegationWatchStore(dir);
    await store.save({
      id: "w-1",
      threadId: "child-thread",
      notifyThreadId: "parent-thread",
      state: "watching",
      registeredAt: "2026-11-30T00:00:00.000Z",
      timeoutMs: 60_000,
      deadline: Date.now() + 60_000,
      title: "Short subtask",
    });
    const raw = await readFile(path.join(dir, "w-1.json"), "utf8");
    expect(Buffer.byteLength(raw, "utf8")).toBeLessThan(1_024);
  });

  it("bounds projected in-memory commandExecution output to 512 KiB while preserving the tail", () => {
    const turnId = hostTurnIdSchema.parse("turn-cmd");
    const projector = new CodexTurnProjector({
      threadId: hostThreadIdSchema.parse("thread-cmd"),
      turnId,
      cwd: "/workspace",
      startedAtMs: Date.now(),
      initialInput: [{ type: "text", text: "build" }],
    });
    const itemId = hostItemIdSchema.parse("cmd-1");
    projector.project({ type: "turn.started", turnId });
    projector.project({
      type: "item.started",
      turnId,
      item: { type: "commandExecution", itemId, command: "npm run build", output: "" },
    });
    const chunk = "A".repeat(200_000);
    for (let i = 0; i < 4; i += 1) {
      projector.project({
        type: "item.updated",
        turnId,
        itemId,
        update: { type: "output.append", text: chunk },
      });
    }
    const tailMarker = "BUILD_SUCCEEDED_TAIL_MARKER";
    const projected = projector.project({
      type: "item.updated",
      turnId,
      itemId,
      update: { type: "output.append", text: tailMarker },
    });
    // Live streaming delta is still emitted verbatim.
    expect(projected.messages).toEqual([
      expect.objectContaining({
        method: "item/commandExecution/outputDelta",
        params: expect.objectContaining({ delta: tailMarker }),
      }),
    ]);

    const snapshot = projector.snapshotTurn() as {
      items?: Array<{ type?: string; aggregatedOutput?: string | null }>;
    };
    const commandItem = snapshot.items?.find((item) => item.type === "commandExecution");
    expect(commandItem?.aggregatedOutput).toBeDefined();
    expect(commandItem?.aggregatedOutput?.length).toBeLessThanOrEqual(
      MAX_PROJECTED_COMMAND_OUTPUT_CHARS,
    );
    expect(commandItem?.aggregatedOutput).toContain("earlier command output truncated");
    expect(commandItem?.aggregatedOutput?.endsWith(tailMarker)).toBe(true);
  });
});
