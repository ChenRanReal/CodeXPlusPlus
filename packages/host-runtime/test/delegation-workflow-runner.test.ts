import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";

import {
  defaultPlanImplementTestAcceptDraft,
  harnessInspectionSchema,
  taskBoardCardSchema,
  taskBoardSnapshotSchema,
} from "@codexplus/shared-contracts";
import { TaskBoardService } from "../src/task-board.js";
import { describe, expect, it } from "vitest";

import {
  DelegationControlError,
  type DelegationStartInput,
  type DelegationStartResult,
  type DelegationThreadSnapshot,
  type ThreadCancelResult,
  type ThreadReadInput,
  type ThreadSendInput,
  type ThreadSendResult,
} from "../src/delegation-types.js";
import {
  DelegationWorkflowService,
  isQuotaOrAvailabilityFailure,
  parseWorkflowVerdict,
} from "../src/delegation-workflow-runner.js";
import {
  FileDelegationWorkflowStore,
  MemoryDelegationWorkflowStore,
} from "../src/delegation-workflow-store.js";

class FakeDelegationApi {
  readonly started: Array<{ input: DelegationStartInput; threadId: string }> = [];
  readonly sent: ThreadSendInput[] = [];
  readonly cancelled: string[] = [];
  readonly snapshots = new Map<string, DelegationThreadSnapshot>();
  readonly startHooks: Array<(input: DelegationStartInput) => void> = [];
  #seq = 0;

  async start(input: DelegationStartInput): Promise<DelegationStartResult> {
    for (const hook of this.startHooks) hook(input);
    const threadId = `thread-${++this.#seq}`;
    this.started.push({ input, threadId });
    this.snapshots.set(threadId, {
      threadId,
      harnessId: input.harnessId,
      ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
      ...(input.taskName !== undefined ? { title: input.taskName } : {}),
      status: "running",
      turn: { turnId: `turn-${this.#seq}`, status: "running" },
      progress: [],
      result: { availability: "pending" },
      pendingQuestions: [],
    });
    return {
      delegationId: `del-${this.#seq}`,
      threadId,
      turnId: `turn-${this.#seq}`,
      harnessId: input.harnessId,
      status: "running",
      deepLink: `codex://threads/${threadId}`,
      next: { read: "", wait: "" },
      ...(input.parentThreadId ? { parentThreadId: input.parentThreadId } : {}),
    };
  }

  async read(input: ThreadReadInput): Promise<DelegationThreadSnapshot> {
    const snap = this.snapshots.get(input.threadId);
    if (!snap) throw new DelegationControlError("THREAD_NOT_FOUND", `Missing ${input.threadId}`);
    return structuredClone(snap);
  }

  async send(input: ThreadSendInput): Promise<ThreadSendResult> {
    this.sent.push(input);
    return {
      threadId: input.threadId,
      turnId: `notify-${this.sent.length}`,
      harnessId: "codex",
      status: "running",
      next: { read: "", wait: "" },
    };
  }

  async cancel(input: { threadId: string }): Promise<ThreadCancelResult> {
    this.cancelled.push(input.threadId);
    const snap = this.snapshots.get(input.threadId);
    if (snap) {
      snap.status = "interrupted";
      if (snap.turn) snap.turn.status = "interrupted";
    }
    return {
      threadId: input.threadId,
      turnId: snap?.turn?.turnId ?? null,
      harnessId: snap?.harnessId ?? "codex",
      cancelled: true,
    };
  }

  complete(
    threadId: string,
    text: string,
    changes?: DelegationThreadSnapshot["workspaceChanges"],
  ): void {
    const snap = this.snapshots.get(threadId);
    if (!snap) throw new Error(`Unknown thread ${threadId}`);
    snap.status = "completed";
    if (snap.turn) snap.turn.status = "completed";
    snap.pendingQuestions = [];
    snap.result = { availability: "available", text };
    if (changes) snap.workspaceChanges = changes;
  }

  fail(threadId: string, message: string): void {
    const snap = this.snapshots.get(threadId);
    if (!snap) throw new Error(`Unknown thread ${threadId}`);
    snap.status = "failed";
    if (snap.turn) snap.turn.status = "failed";
    snap.result = { availability: "unavailable", message };
  }

  askQuestion(threadId: string, interactionId: string): void {
    const snap = this.snapshots.get(threadId);
    if (!snap) throw new Error(`Unknown thread ${threadId}`);
    snap.pendingQuestions = [
      {
        interactionId,
        kind: "requestUserInput",
        turnId: snap.turn?.turnId ?? "turn-1",
        request: { prompt: "Confirm behavior?" },
      },
    ];
  }
}

async function waitFor(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = 2_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for workflow state transition");
}

describe("delegation workflow helpers", () => {
  it("detects quota, rate-limit, auth, and unattended approval failures for fallback", () => {
    expect(isQuotaOrAvailabilityFailure("HTTP 429 rate limit exceeded")).toBe(true);
    expect(isQuotaOrAvailabilityFailure("Cursor quota exhausted / 额度不足")).toBe(true);
    expect(
      isQuotaOrAvailabilityFailure("Cursor requested approval during unattended full access"),
    ).toBe(true);
    expect(isQuotaOrAvailabilityFailure("SyntaxError in foo.ts", "HARNESS_UNAVAILABLE")).toBe(true);
    expect(isQuotaOrAvailabilityFailure("TypeScript compilation failed on line 12")).toBe(false);
  });

  it("parses the final WORKFLOW_VERDICT line", () => {
    expect(parseWorkflowVerdict("All tests green.\nWORKFLOW_VERDICT: PASS")).toEqual({
      verdict: "pass",
    });
    expect(
      parseWorkflowVerdict("Found bug\nWORKFLOW_VERDICT: REJECT: CSV header missing escaping"),
    ).toEqual({
      verdict: "reject",
      reason: "CSV header missing escaping",
    });
    expect(parseWorkflowVerdict("No explicit marker")).toBeNull();
  });
});

describe("DelegationWorkflowService", () => {
  it("records scoped chat tasks once, runs in an isolated checkout, and returns failed verification to implementation", async () => {
    const scratch = await mkdtemp(path.join(os.tmpdir(), "codexplus-task-board-"));
    const root = path.join(scratch, "project");
    await mkdir(root);
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", root, ...args], { stdio: "ignore" });
    git("init");
    git(
      "-c",
      "user.name=Task Board Test",
      "-c",
      "user.email=tasks@example.test",
      "commit",
      "--allow-empty",
      "-m",
      "fixture",
    );
    const api = new FakeDelegationApi();
    const runner = new DelegationWorkflowService(api, new MemoryDelegationWorkflowStore(), {
      pollIntervalMs: 10,
    });
    try {
      const board = new TaskBoardService(path.join(root, ".git", "tasks.json"), runner, {
        listHarnesses: async () => ({
          harnesses: ["codex", "claude-code" as DelegationStartInput["harnessId"]],
        }),
        inspect: async ({ harnessId }) => ({
          harnessId,
          inspection: harnessInspectionSchema.parse({
            status: "ready",
            catalog: { models: [], thinkingOptions: [] },
            permissionModes: {
              modes: [{ id: "acceptEdits", label: "Accept edits" }],
              defaultModeId: "acceptEdits",
            },
            capabilities: {
              configuration: {
                selectModel: false,
                selectThinkingOption: false,
                selectPermissionMode: true,
              },
              history: { fork: false, forkAcrossCwd: false, rollbackLastTurn: false },
            },
          }),
        }),
      });
      runner.taskBoard = board;
      const input = {
        action: "create",
        cwd: root,
        title: "Export CSV",
        details: "Preserve Chinese titles",
        requestId: randomUUID(),
        start: true,
      };
      const first = taskBoardCardSchema.parse(await board.request(input, "source-thread"));
      const duplicate = taskBoardCardSchema.parse(await board.request(input, "source-thread"));
      expect(duplicate.id).toBe(first.id);
      expect(first.runId).toBeUndefined();
      await expect(
        board.request(
          { action: "update", id: first.id, title: "Other", details: "Wrong Thread" },
          "another-thread",
        ),
      ).rejects.toThrow("Task not found");
      const read = async () =>
        taskBoardSnapshotSchema
          .parse(await board.request({ action: "list" }))
          .cards.find(({ id }) => id === first.id)!;
      const start = {
        action: "start",
        id: first.id,
        rememberProject: true,
        agents: [
          { harnessId: "claude-code", writePermission: "acceptEdits" },
          { harnessId: "codex", readPermission: "read-only", writePermission: "workspace-write" },
        ],
      };
      await Promise.all([board.request(start), board.request(start)]);
      expect(api.started).toHaveLength(1);
      const firstStage = api.started[0]!;
      expect(firstStage.input.cwd).not.toEqual(root);
      expect(firstStage.input.taskPermissionMode).toEqual("read-only");
      api.complete(firstStage.threadId, "Plan and verification steps");
      await waitFor(() => api.started.length === 2);
      expect(api.started[1]!.input.harnessId).toEqual("claude-code");
      expect(api.started[1]!.input.taskPermissionMode).toEqual("acceptEdits");
      api.complete(api.started[1]!.threadId, "Implemented");
      await waitFor(() => api.started.length === 3);
      api.complete(api.started[2]!.threadId, "WORKFLOW_VERDICT: REJECT: Encoding mismatch");
      await waitFor(() => api.started.length === 4);
      expect(api.started[3]!.input.cwd).toEqual(firstStage.input.cwd);
      expect(api.started[3]!.input.task).toContain("Encoding mismatch");
      api.complete(api.started[3]!.threadId, "Fixed encoding");
      await waitFor(() => api.started.length === 5);
      api.complete(api.started[4]!.threadId, "WORKFLOW_VERDICT: PASS");
      await waitFor(() => api.started.length === 6);
      api.complete(api.started[5]!.threadId, "WORKFLOW_VERDICT: PASS");
      await waitFor(async () => (await read()).state === "review");
      await board.request({ action: "accept", id: first.id });
      expect((await read()).state).toBe("done");
      expect((await read()).sourceThreadId).toBe("source-thread");
      const automatic = taskBoardCardSchema.parse(
        await board.request(
          { ...input, title: "Another authorised task", requestId: randomUUID() },
          "source-thread",
        ),
      );
      expect(automatic.runId).toBe(automatic.id);
      await runner.actionRun({ action: "cancel", runId: automatic.id });
      const cancelled = taskBoardSnapshotSchema.parse(await board.request({ action: "list" }));
      expect(cancelled.cards.find(({ id }) => id === automatic.id)?.state).toBe("cancelled");
      await board.request({ action: "revokeProject", cwd: root });
      const afterRevocation = taskBoardCardSchema.parse(
        await board.request({ ...input, requestId: randomUUID() }, "source-thread"),
      );
      expect(afterRevocation.runId).toBeUndefined();
    } finally {
      runner.close();
      await rm(scratch, { recursive: true, force: true });
    }
  });
  it("runs Codex -> Cursor(fallback WorkBuddy) -> WorkBuddy(rework) -> Antigravity strictly in order", async () => {
    const api = new FakeDelegationApi();
    let cursorAttempts = 0;
    api.startHooks.push((input) => {
      if (input.harnessId === "cursor-cli" && cursorAttempts === 0) {
        cursorAttempts += 1;
        throw new DelegationControlError("RUNTIME_UNREACHABLE", "Cursor 429 quota exceeded");
      }
    });

    const service = new DelegationWorkflowService(api, new MemoryDelegationWorkflowStore(), {
      pollIntervalMs: 15,
    });

    try {
      const preset = defaultPlanImplementTestAcceptDraft("zh-CN");
      await service.saveTemplate(preset);

      const started = await service.startRun({
        templateId: preset.id,
        task: "Add CSV export with permission filtering",
        cwd: "D:\\repo",
        parentThreadId: "parent-thread-1",
      });

      // Only stage 1 (codex) must be launched initially — never parallel fan-out!
      expect(api.started).toHaveLength(1);
      expect(api.started[0]?.input.harnessId).toBe("codex");
      expect(started.status).toBe("running");
      expect(started.currentStageIndex).toBe(0);

      // Stage 1 completes -> pauses at manual gate before starting Stage 2
      api.complete(api.started[0]!.threadId, "Plan: add exportCsv() in src/export.ts");
      service.nudge();
      await waitFor(async () => (await service.getRun(started.id)).status === "awaitingApproval");

      expect(api.started).toHaveLength(1);
      expect(api.sent.at(-1)?.message).toContain("awaiting approval");

      // User approves Stage 1 -> Stage 2 tries cursor-cli (fails with quota) -> auto-switches to fallback workbuddy!
      const afterApprove = await service.actionRun({
        runId: started.id,
        action: "approve",
        feedback: "Looks good, proceed",
      });

      expect(api.started).toHaveLength(2);
      expect(api.started[1]?.input.harnessId).toBe("workbuddy");
      expect(api.started[1]?.input.task).toContain("Plan: add exportCsv() in src/export.ts");
      expect(api.started[1]?.input.task).toContain("Looks good, proceed");
      expect(afterApprove.stages[1]?.usedFallback).toBe(true);
      expect(afterApprove.stages[1]?.fallbackReason).toContain("quota exceeded");
      expect(afterApprove.stages[1]?.activeHarnessId).toBe("workbuddy");
      expect(afterApprove.stages[1]?.attempts).toHaveLength(2);
      expect(afterApprove.stages[1]?.attempts[0]?.fallbackTriggered).toBe(true);

      // Stage 2 completes with Git workspace changes -> Stage 3 (workbuddy test) launches
      api.complete(api.started[1]!.threadId, "Implemented src/export.ts", {
        available: true,
        branch: "main",
        modified: ["src/export.ts"],
      });
      service.nudge();
      await waitFor(() => api.started.length === 3);
      expect(api.started[2]?.input.harnessId).toBe("workbuddy");
      expect(api.started[2]?.input.task).toContain("modified(1): src/export.ts");
      expect(api.started[2]?.input.task).toContain("WORKFLOW_VERDICT: REJECT");

      // Stage 3 (Test) emits REJECT -> MUST NOT launch Antigravity! Instead loops back to Stage 2 (implement)
      api.complete(
        api.started[2]!.threadId,
        "Empty list throws TypeError.\nWORKFLOW_VERDICT: REJECT: Handle empty rows in exportCsv",
      );
      service.nudge();
      await waitFor(() => api.started.length === 4);

      // Rework round 1 starts on Stage 2 (cursor-cli succeeds this time) with rejection feedback
      expect(api.started[3]?.input.harnessId).toBe("cursor-cli");
      expect(api.started[3]?.input.task).toContain("Rework Required (Round 1)");
      expect(api.started[3]?.input.task).toContain("Handle empty rows in exportCsv");
      const duringRework = await service.getRun(started.id);
      expect(duringRework.currentStageIndex).toBe(1);
      expect(duringRework.reworkCount).toBe(1);
      expect(duringRework.stages[3]?.status).toBe("pending");

      // Rework Stage 2 completes -> Stage 3 (Test) re-runs -> emits PASS -> Stage 4 (Antigravity / Gemini) launches!
      api.complete(api.started[3]!.threadId, "Fixed empty rows handling in src/export.ts");
      service.nudge();
      await waitFor(() => api.started.length === 5);
      expect(api.started[4]?.input.harnessId).toBe("workbuddy");

      api.complete(api.started[4]!.threadId, "All 12 tests passing.\nWORKFLOW_VERDICT: PASS");
      service.nudge();
      await waitFor(() => api.started.length === 6);
      expect(api.started[5]?.input.harnessId).toBe("antigravity");

      // Stage 4 (Antigravity / Gemini) accepts -> workflow completes and notifies parent!
      api.complete(api.started[5]!.threadId, "Acceptance approved.\nWORKFLOW_VERDICT: PASS");
      service.nudge();
      await waitFor(async () => (await service.getRun(started.id)).status === "completed");

      const finalRun = await service.getRun(started.id);
      expect(finalRun.status).toBe("completed");
      expect(finalRun.reworkCount).toBe(1);
      expect(finalRun.stages.every((stage) => stage.status === "completed")).toBe(true);
      expect(api.sent.at(-1)?.message).toContain("COMPLETED");
    } finally {
      service.close();
    }
  });

  it("switches to fallback agent when a running Turn fails with quota exhaustion", async () => {
    const api = new FakeDelegationApi();
    const service = new DelegationWorkflowService(api, new MemoryDelegationWorkflowStore(), {
      pollIntervalMs: 15,
    });
    try {
      const run = await service.startRun({
        name: "Fallback runtime failure",
        task: "Implement feature",
        stages: [
          {
            id: "impl",
            name: "Implement",
            rolePrompt: "",
            target: { harnessId: "cursor-cli" as never },
            fallbacks: [{ harnessId: "workbuddy" as never }],
            fallbackOn: "quota_or_unavailable",
            gate: "auto",
            maxReworkRounds: 0,
          },
        ],
      });
      expect(api.started[0]?.input.harnessId).toBe("cursor-cli");
      api.fail(api.started[0]!.threadId, "Your Cursor usage limit has been reached (429)");
      service.nudge();
      await waitFor(() => api.started.length === 2);

      expect(api.started[1]?.input.harnessId).toBe("workbuddy");
      api.complete(api.started[1]!.threadId, "Done via WorkBuddy");
      service.nudge();
      await waitFor(async () => (await service.getRun(run.id)).status === "completed");

      const done = await service.getRun(run.id);
      expect(done.stages[0]?.usedFallback).toBe(true);
      expect(done.stages[0]?.activeHarnessId).toBe("workbuddy");
    } finally {
      service.close();
    }
  });

  it("stops and fails when rework rounds exceed maxReworkRounds without triggering downstream stages", async () => {
    const api = new FakeDelegationApi();
    const service = new DelegationWorkflowService(api, new MemoryDelegationWorkflowStore(), {
      pollIntervalMs: 15,
    });
    try {
      const run = await service.startRun({
        name: "Bounded rework",
        task: "Fix auth",
        stages: [
          {
            id: "impl",
            name: "Impl",
            rolePrompt: "",
            target: { harnessId: "cursor-cli" as never },
            fallbacks: [],
            fallbackOn: "quota_or_unavailable",
            gate: "auto",
            maxReworkRounds: 0,
          },
          {
            id: "test",
            name: "Test",
            rolePrompt: "",
            target: { harnessId: "workbuddy" as never },
            fallbacks: [],
            fallbackOn: "quota_or_unavailable",
            gate: "auto",
            reworkTargetStageId: "impl",
            maxReworkRounds: 1,
          },
          {
            id: "accept",
            name: "Accept",
            rolePrompt: "",
            target: { harnessId: "antigravity" as never },
            fallbacks: [],
            fallbackOn: "quota_or_unavailable",
            gate: "auto",
            maxReworkRounds: 0,
          },
        ],
      });

      // Round 0: impl -> test REJECT -> triggers rework 1
      api.complete(api.started[0]!.threadId, "Impl v1");
      service.nudge();
      await waitFor(() => api.started.length === 2);
      api.complete(api.started[1]!.threadId, "WORKFLOW_VERDICT: REJECT: still failing");
      service.nudge();
      await waitFor(() => api.started.length === 3);

      // Round 1: impl v2 -> test REJECT -> exceeds maxReworkRounds(1) -> FAILS, never calls antigravity!
      api.complete(api.started[2]!.threadId, "Impl v2");
      service.nudge();
      await waitFor(() => api.started.length === 4);
      api.complete(api.started[3]!.threadId, "WORKFLOW_VERDICT: REJECT: still failing again");
      service.nudge();
      await waitFor(async () => (await service.getRun(run.id)).status === "failed");

      expect(api.started.some((entry) => entry.input.harnessId === "antigravity")).toBe(false);
      const failed = await service.getRun(run.id);
      expect(failed.stages[1]?.status).toBe("rejected");
      expect(failed.stages[2]?.status).toBe("pending");
    } finally {
      service.close();
    }
  });

  it("supports fromStage skip, needsInput pause/resume, and FileDelegationWorkflowStore persistence", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "codexplus-workflow-test-"));
    const api = new FakeDelegationApi();
    const service1 = new DelegationWorkflowService(api, new FileDelegationWorkflowStore(dir), {
      pollIntervalMs: 15,
    });
    const preset = defaultPlanImplementTestAcceptDraft("en");
    await service1.saveTemplate(preset);

    const run = await service1.startRun({
      templateId: preset.id,
      task: "Execute agreed plan",
      fromStage: 2,
      parentThreadId: "parent-1",
    });
    expect(run.stages[0]?.status).toBe("skipped");
    expect(api.started).toHaveLength(1);
    expect(api.started[0]?.input.harnessId).toBe("cursor-cli");

    api.askQuestion(api.started[0]!.threadId, "q-1");
    service1.nudge();
    await waitFor(
      async () => (await service1.getRun(run.id)).status === "needsInput" && api.sent.length > 0,
    );
    expect(api.sent.at(-1)?.message).toContain("Waiting for input");

    // Simulate Host restart
    service1.close();

    const service2 = new DelegationWorkflowService(api, new FileDelegationWorkflowStore(dir), {
      pollIntervalMs: 15,
    });
    try {
      const restored = await service2.list();
      expect(restored.templates).toHaveLength(1);
      expect(restored.runs).toHaveLength(1);
      expect(restored.runs[0]?.status).toBe("needsInput");

      // Answering/completing the child resumes the restored workflow and starts stage 3
      api.complete(api.started[0]!.threadId, "Implemented cleanly");
      service2.nudge();
      await waitFor(() => api.started.length === 2);
      expect(api.started[1]?.input.harnessId).toBe("workbuddy");
    } finally {
      service2.close();
    }
  });
});
