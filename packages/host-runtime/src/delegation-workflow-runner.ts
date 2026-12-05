import { randomUUID } from "node:crypto";

import type { RoutedHarnessId } from "@codexhost/protocol-core";
import {
  WORKFLOW_RUN_LIMIT,
  WORKFLOW_TEMPLATE_LIMIT,
  workflowRunActionParamsSchema,
  workflowRunStartParamsSchema,
  workflowTemplateDraftSchema,
  type WorkflowFallbackPolicy,
  type WorkflowRun,
  type WorkflowRunActionParams,
  type WorkflowRunStage,
  type WorkflowRunStartParams,
  type WorkflowSnapshot,
  type WorkflowStage,
  type WorkflowStageTarget,
  type WorkflowTemplate,
  type WorkflowTemplateDraft,
  type WorkflowVerdict,
} from "@codexhost/shared-contracts";

import {
  DelegationControlError,
  type DelegationControlApi,
  type DelegationThreadSnapshot,
  type DelegationWorkspaceChanges,
} from "./delegation-types.js";
import type { DelegationWorkflowStore } from "./delegation-workflow-store.js";
import { originClientName } from "./external-client-origin.js";
import type { TaskBoardService } from "./task-board.js";

const DEFAULT_POLL_INTERVAL_MS = 2_000;
const MAX_SUMMARY_CHARS = 3_500;
const MAX_TOTAL_REWORK_ROUNDS = 10;
const NOTIFICATION_RETRY_WINDOW_MS = 30 * 60_000;

const QUOTA_OR_UNAVAILABLE_PATTERNS: readonly RegExp[] = [
  /\bquota\b/iu,
  /\brate[\s_-]*limit/iu,
  /\btoo many requests\b/iu,
  /\b429\b/u,
  /\binsufficient[\s_-]*(?:quota|credits?|balance|funds)\b/iu,
  /\b(?:usage|spending|billing|monthly|daily|token|plan)\s+limit\b/iu,
  /\bcredit(?:s)?\s+(?:exhausted|depleted|exceeded|insufficient)\b/iu,
  /\boverloaded\b/iu,
  /\bcapacity\b/iu,
  /\bnot\s+installed\b/iu,
  /\bunavailable\b/iu,
  /\bauthentication\s+required\b/iu,
  /\bnot\s+logged\s+in\b/iu,
  /\blogin\s+required\b/iu,
  /\brequested approval during unattended\b/iu,
  /额度|配额|限流|余额不足|次数用完|超出限制|未登录|未安装|不可用/u,
];

const QUOTA_OR_UNAVAILABLE_ERROR_CODES = new Set([
  "HARNESS_UNAVAILABLE",
  "HARNESS_NOT_FOUND",
  "UNSUPPORTED",
  "INVALID_STATE",
  "RUNTIME_UNREACHABLE",
]);

interface PendingNotification {
  readonly id: string;
  readonly threadId: string;
  readonly message: string;
  readonly deadline: number;
}

export interface DelegationWorkflowApi {
  taskBoard?: TaskBoardService;
  list(): Promise<WorkflowSnapshot>;
  saveTemplate(draft: WorkflowTemplateDraft): Promise<WorkflowSnapshot>;
  deleteTemplate(id: string): Promise<WorkflowSnapshot>;
  startRun(input: WorkflowRunStartParams): Promise<WorkflowRun>;
  getRun(runId: string): Promise<WorkflowRun>;
  actionRun(input: WorkflowRunActionParams): Promise<WorkflowRun>;
}

/** Detect whether an error/failure text indicates quota, rate limit, auth, or Harness unavailability. */
export function isQuotaOrAvailabilityFailure(
  errorMessage: string | undefined,
  errorCode?: string,
): boolean {
  if (errorCode && QUOTA_OR_UNAVAILABLE_ERROR_CODES.has(errorCode)) return true;
  if (!errorMessage) return false;
  return QUOTA_OR_UNAVAILABLE_PATTERNS.some((pattern) => pattern.test(errorMessage));
}

export function shouldFallbackStageFailure(
  policy: WorkflowFallbackPolicy,
  errorMessage: string | undefined,
  errorCode?: string,
): boolean {
  if (policy === "any_error") return true;
  return isQuotaOrAvailabilityFailure(errorMessage, errorCode);
}

/**
 * Parse a structured verdict emitted by verification / test / acceptance stages:
 *   WORKFLOW_VERDICT: PASS
 *   WORKFLOW_VERDICT: REJECT: <reason>
 */
export function parseWorkflowVerdict(
  text: string | undefined,
): { verdict: WorkflowVerdict; reason?: string } | null {
  if (!text) return null;
  const pattern = /^\s*WORKFLOW_VERDICT\s*:\s*(PASS|REJECT)(?:\s*[:：\-–—]\s*(.*))?$/gimu;
  let last: RegExpExecArray | null = null;
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    last = match;
  }
  if (!last?.[1]) return null;
  const verdict = last[1].toLowerCase() as WorkflowVerdict;
  const reason = last[2]?.trim();
  return reason ? { verdict, reason: truncate(reason, 1_000) } : { verdict };
}

function truncate(value: string, maxChars: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars - 1)}…`;
}

function slugifyTemplateId(name: string, existingIds: ReadonlySet<string>): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, "-")
      .replace(/^-+|-+$/gu, "")
      .slice(0, 48) || "workflow";
  if (!existingIds.has(base)) return base;
  for (let suffix = 2; suffix < 1_000; suffix += 1) {
    const candidate = `${base.slice(0, 58)}-${suffix}`;
    if (!existingIds.has(candidate)) return candidate;
  }
  return `workflow-${randomUUID().slice(0, 8)}`;
}

function formatWorkspaceChanges(
  changes: DelegationWorkspaceChanges | undefined,
): string | undefined {
  if (!changes?.available) return undefined;
  const parts: string[] = [];
  if (changes.branch) parts.push(`branch=${changes.branch}`);
  if (changes.staged?.length)
    parts.push(`staged(${changes.staged.length}): ${changes.staged.slice(0, 12).join(", ")}`);
  if (changes.modified?.length)
    parts.push(`modified(${changes.modified.length}): ${changes.modified.slice(0, 12).join(", ")}`);
  if (changes.untracked?.length)
    parts.push(
      `untracked(${changes.untracked.length}): ${changes.untracked.slice(0, 12).join(", ")}`,
    );
  if (parts.length === 0) return "clean working tree";
  return truncate(parts.join(" | "), 1_800);
}

function targetAt(stage: WorkflowRunStage, index: number): WorkflowStageTarget | undefined {
  if (index === 0) return stage.target;
  return stage.fallbacks[index - 1];
}

function totalTargets(stage: WorkflowRunStage): number {
  return 1 + stage.fallbacks.length;
}

function errorDetails(error: unknown): { code?: string; message: string } {
  if (error instanceof DelegationControlError) {
    return { code: error.code, message: error.message };
  }
  return { message: error instanceof Error ? error.message : String(error) };
}

function toRunStage(stage: WorkflowStage): WorkflowRunStage {
  return {
    id: stage.id,
    name: stage.name,
    rolePrompt: stage.rolePrompt,
    target: stage.target,
    fallbacks: [...stage.fallbacks],
    fallbackOn: stage.fallbackOn,
    gate: stage.gate,
    ...(stage.reworkTargetStageId ? { reworkTargetStageId: stage.reworkTargetStageId } : {}),
    maxReworkRounds: stage.maxReworkRounds,
    reworkRoundsUsed: 0,
    status: "pending",
    attemptCount: 0,
    activeTargetIndex: 0,
    attempts: [],
  };
}

/** Get a stage for a position already resolved by the workflow state machine. */
function stageAt(run: WorkflowRun, index: number): WorkflowRunStage {
  const stage = run.stages[index];
  if (!stage) throw new DelegationControlError("INVALID_ARGUMENT", "Workflow stage is unavailable");
  return stage;
}

function buildStagePrompt(run: WorkflowRun, stageIndex: number): string {
  const stage = stageAt(run, stageIndex);
  const sections: string[] = [
    `[CodexHost Sequential Workflow]`,
    `Workflow: ${run.name}`,
    `Current Stage: ${stageIndex + 1}/${run.stages.length} — ${stage.name} (id: ${stage.id})`,
  ];
  if (stage.usedFallback && stage.fallbackReason) {
    sections.push(
      `Note: Primary agent failed (${stage.fallbackReason}); running on fallback agent.`,
    );
  }
  sections.push(`\n## Original Request\n${run.task}`);
  if (stage.rolePrompt.trim()) {
    sections.push(`\n## Stage Role & Instructions\n${stage.rolePrompt.trim()}`);
  }
  const previous = run.stages.slice(0, stageIndex).filter((item) => item.status === "completed");
  if (previous.length > 0) {
    const handoffLines = previous.map((item, idx) => {
      const header = `### Previous Stage ${idx + 1}: ${item.name} (${item.activeHarnessId ?? item.target.harnessId})${item.deepLink ? ` — ${item.deepLink}` : ""}`;
      const body = item.summary ? item.summary : "(no text summary recorded)";
      const changes = item.changesSummary ? `\nWorkspace changes: ${item.changesSummary}` : "";
      return `${header}\n${body}${changes}`;
    });
    sections.push(`\n## Previous Stage Outputs\n${handoffLines.join("\n\n")}`);
  }
  if (run.lastReworkFeedback) {
    const fb = run.lastReworkFeedback;
    const isReworkDestination =
      stage.id === run.stages[run.currentStageIndex]?.id &&
      run.stages.some((candidate) => candidate.id === fb.fromStageId);
    if (isReworkDestination) {
      sections.push(
        [
          `\n## Rework Required (Round ${fb.round})`,
          `Rejected by stage "${fb.fromStageName}"${fb.threadId ? ` (codex://threads/${fb.threadId})` : ""}.`,
          `Reason: ${fb.reason}`,
          ...(fb.summary ? [`Details:\n${fb.summary}`] : []),
          `Fix every issue reported above before concluding this stage.`,
        ].join("\n"),
      );
    }
  }
  if (stage.reworkTargetStageId && stage.maxReworkRounds > 0) {
    sections.push(
      [
        `\n## Required Verdict Format`,
        `This is a gated verification stage (rework target: "${stage.reworkTargetStageId}", remaining automatic rework rounds: ${Math.max(0, stage.maxReworkRounds - stage.reworkRoundsUsed)}).`,
        `End your final response with a standalone line in one of these exact forms:`,
        `- WORKFLOW_VERDICT: PASS`,
        `- WORKFLOW_VERDICT: REJECT: <concise blocking defects to fix>`,
      ].join("\n"),
    );
  }
  return sections.join("\n");
}

function formatStageProgressLine(stage: WorkflowRunStage, index: number): string {
  const agent = stage.activeHarnessId ?? stage.target.harnessId;
  const fallbackNote = stage.usedFallback ? ` (fallback from ${stage.target.harnessId})` : "";
  const link = stage.deepLink ? ` ${stage.deepLink}` : "";
  const extra = stage.error
    ? ` — ${stage.error}`
    : stage.verdictReason
      ? ` — ${stage.verdictReason}`
      : "";
  return `${index + 1}. [${stage.status}] ${stage.name} (${agent}${fallbackNote})${link}${extra}`;
}

export class DelegationWorkflowService implements DelegationWorkflowApi {
  readonly #api: Pick<DelegationControlApi, "start" | "read" | "send" | "cancel">;
  readonly #store: DelegationWorkflowStore;
  readonly #pollIntervalMs: number;
  readonly #diagnose: (error: unknown) => void;
  readonly #ready: Promise<void>;
  #templates: WorkflowTemplate[] = [];
  #runs: WorkflowRun[] = [];
  readonly #notifiedQuestions = new Map<string, string>();
  readonly #pendingNotifications: PendingNotification[] = [];
  #writes: Promise<void> = Promise.resolve();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #ticking = false;
  #closed = false;

  constructor(
    api: Pick<DelegationControlApi, "start" | "read" | "send" | "cancel">,
    store: DelegationWorkflowStore,
    options: {
      pollIntervalMs?: number;
      diagnose?: (error: unknown) => void;
    } = {},
  ) {
    this.#api = api;
    this.#store = store;
    this.#pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.#diagnose = options.diagnose ?? (() => undefined);
    this.#ready = this.#restore();
  }

  async list(): Promise<WorkflowSnapshot> {
    await this.#ready;
    return {
      templates: structuredClone(this.#templates),
      runs: structuredClone(this.#runs),
    };
  }

  async saveTemplate(rawDraft: WorkflowTemplateDraft): Promise<WorkflowSnapshot> {
    await this.#ready;
    const draft = workflowTemplateDraftSchema.parse(rawDraft);
    const existingIds = new Set(this.#templates.map((template) => template.id));
    const id = draft.id ?? slugifyTemplateId(draft.name, existingIds);
    const now = new Date().toISOString();
    const saved: WorkflowTemplate = {
      id,
      name: draft.name,
      description: draft.description,
      stages: draft.stages,
      updatedAt: now,
    };
    const index = this.#templates.findIndex((template) => template.id === id);
    if (index >= 0) {
      this.#templates[index] = saved;
    } else {
      if (this.#templates.length >= WORKFLOW_TEMPLATE_LIMIT) {
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          `At most ${WORKFLOW_TEMPLATE_LIMIT} workflow templates are supported`,
        );
      }
      this.#templates.unshift(saved);
    }
    await this.#persistTemplates();
    return this.list();
  }

  async deleteTemplate(id: string): Promise<WorkflowSnapshot> {
    await this.#ready;
    this.#templates = this.#templates.filter((template) => template.id !== id);
    await this.#persistTemplates();
    return this.list();
  }

  async getRun(runId: string): Promise<WorkflowRun> {
    await this.#ready;
    const run = this.#runs.find((candidate) => candidate.id === runId);
    if (!run)
      throw new DelegationControlError("THREAD_NOT_FOUND", `Workflow run '${runId}' not found`);
    return structuredClone(run);
  }

  taskBoard?: TaskBoardService;

  /** Start one task using its durable identifier and approved permissions. */
  async startTaskRun(
    id: string,
    input: WorkflowRunStartParams,
    permissions: NonNullable<WorkflowRun["taskBoardPermissions"]>,
  ): Promise<WorkflowRun> {
    await this.#ready;
    const existing = this.#runs.find((run) => run.id === id);
    return existing ? structuredClone(existing) : this.#startRun(input, { id, permissions });
  }

  /** Restore terminal task evidence before restarting a run outside the recent window. */
  async restoreTaskRun(run: WorkflowRun): Promise<void> {
    await this.#ready;
    if (!run.taskBoardPermissions || run.status !== "completed") return;
    if (!this.#runs.some(({ id }) => id === run.id)) this.#runs.unshift(structuredClone(run));
  }

  /** Refresh what future stages receive after a user updates the task. */
  async updateTaskRun(id: string, task: string): Promise<void> {
    await this.#ready;
    const run = this.#runs.find((entry) => entry.id === id && entry.taskBoardPermissions);
    if (!run || run.task === task) return;
    run.task = task;
    await this.#persistRuns();
  }

  async startRun(input: WorkflowRunStartParams): Promise<WorkflowRun> {
    return this.#startRun(input);
  }

  async #startRun(
    rawInput: WorkflowRunStartParams,
    task?: { id: string; permissions: NonNullable<WorkflowRun["taskBoardPermissions"]> },
  ): Promise<WorkflowRun> {
    await this.#ready;
    if (this.#closed) throw new DelegationControlError("INTERNAL_ERROR", "Host Runtime is closing");
    const input = workflowRunStartParamsSchema.parse(rawInput);

    let stages: WorkflowStage[];
    let resolvedName = input.name;
    let templateId = input.templateId;
    if (input.stages && input.stages.length > 0) {
      stages = input.stages;
    } else {
      const template = this.#templates.find((candidate) => candidate.id === input.templateId);
      if (!template) {
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          `Workflow template '${input.templateId}' not found`,
        );
      }
      stages = template.stages;
      resolvedName ??= template.name;
      templateId = template.id;
    }

    let startIndex = 0;
    if (input.fromStage !== undefined) {
      if (typeof input.fromStage === "number") {
        startIndex = input.fromStage - 1;
        if (startIndex < 0 || startIndex >= stages.length) {
          throw new DelegationControlError(
            "INVALID_ARGUMENT",
            `fromStage ${input.fromStage} is out of range (1..${stages.length})`,
          );
        }
      } else {
        startIndex = stages.findIndex((stage) => stage.id === input.fromStage);
        if (startIndex < 0) {
          throw new DelegationControlError(
            "INVALID_ARGUMENT",
            `Stage '${input.fromStage}' does not exist in this workflow`,
          );
        }
      }
    }

    const now = new Date().toISOString();
    const runStages = stages.map(toRunStage);
    for (const stage of runStages.slice(0, startIndex)) {
      stage.status = "skipped";
    }

    const run: WorkflowRun = {
      id: task?.id ?? randomUUID(),
      ...(task ? { taskBoardPermissions: task.permissions } : {}),
      ...(templateId ? { templateId } : {}),
      name: resolvedName ?? `Workflow (${stages.map((s) => s.name).join(" → ")})`,
      task: input.task,
      ...(input.cwd ? { cwd: input.cwd } : {}),
      ...(input.parentThreadId ? { parentThreadId: input.parentThreadId } : {}),
      status: "running",
      currentStageIndex: startIndex,
      reworkCount: 0,
      createdAt: now,
      updatedAt: now,
      stages: runStages,
    };

    this.#runs.unshift(run);
    if (this.#runs.length > WORKFLOW_RUN_LIMIT) {
      this.#trimRuns();
    }
    await this.#persistRuns();
    await this.#launchStage(run, startIndex, 0);
    this.#schedule();
    return structuredClone(run);
  }

  async actionRun(rawInput: WorkflowRunActionParams): Promise<WorkflowRun> {
    await this.#ready;
    if (this.#closed) throw new DelegationControlError("INTERNAL_ERROR", "Host Runtime is closing");
    const input = workflowRunActionParamsSchema.parse(rawInput);
    const run = this.#runs.find((candidate) => candidate.id === input.runId);
    if (!run) {
      throw new DelegationControlError(
        "THREAD_NOT_FOUND",
        `Workflow run '${input.runId}' not found`,
      );
    }
    const stage = run.stages[run.currentStageIndex];
    if (!stage) {
      throw new DelegationControlError("INVALID_ARGUMENT", "Workflow has no active stage");
    }

    if (input.action === "cancel") {
      if (stage.threadId && (stage.status === "running" || stage.status === "needsInput")) {
        const cancellation = this.#api.cancel({ threadId: stage.threadId });
        if (run.taskBoardPermissions) await cancellation;
        else await cancellation.catch(() => undefined);
      }
      const now = new Date().toISOString();
      if (stage.status !== "completed") stage.status = "cancelled";
      stage.completedAt = now;
      run.status = "cancelled";
      run.completedAt = now;
      run.updatedAt = now;
      await this.#persistRuns();
      return structuredClone(run);
    }

    if (input.action === "approve") {
      if (run.status !== "awaitingApproval") {
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          `Workflow run '${run.id}' is not awaiting approval (status: ${run.status})`,
        );
      }
      const now = new Date().toISOString();
      stage.status = "completed";
      stage.completedAt = now;
      if (input.feedback) {
        stage.summary = stage.summary
          ? truncate(
              `${stage.summary}\n\n[User approval note]: ${input.feedback}`,
              MAX_SUMMARY_CHARS,
            )
          : truncate(`[User approval note]: ${input.feedback}`, MAX_SUMMARY_CHARS);
      }
      await this.#advanceAfterStageCompleted(run, run.currentStageIndex, { bypassGate: true });
      this.#schedule();
      return structuredClone(run);
    }

    if (input.action === "reject") {
      if (
        run.status !== "awaitingApproval" &&
        run.status !== "failed" &&
        run.status !== "running" &&
        run.status !== "needsInput"
      ) {
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          `Cannot reject workflow in status '${run.status}'`,
        );
      }
      if (stage.threadId && (stage.status === "running" || stage.status === "needsInput")) {
        await this.#api.cancel({ threadId: stage.threadId }).catch(() => undefined);
      }
      const destinationId = input.targetStageId ?? stage.reworkTargetStageId ?? stage.id;
      const targetIndex = run.stages.findIndex((candidate) => candidate.id === destinationId);
      if (targetIndex < 0 || targetIndex > run.currentStageIndex) {
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          `Invalid reject target stage '${destinationId}'`,
        );
      }
      const reason = input.feedback?.trim() || "Rejected by user; rework requested";
      await this.#loopBackToStage(run, run.currentStageIndex, targetIndex, reason, stage.summary);
      this.#schedule();
      return structuredClone(run);
    }

    // action === "retry"
    if (
      run.status !== "failed" &&
      run.status !== "cancelled" &&
      run.status !== "awaitingApproval" &&
      !(run.status === "completed" && run.taskBoardPermissions && input.targetStageId)
    ) {
      throw new DelegationControlError(
        "INVALID_ARGUMENT",
        `Cannot retry workflow in status '${run.status}'`,
      );
    }
    let targetIndex = run.currentStageIndex;
    if (input.targetStageId) {
      const idx = run.stages.findIndex((candidate) => candidate.id === input.targetStageId);
      if (idx < 0) {
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          `Stage '${input.targetStageId}' not found`,
        );
      }
      targetIndex = idx;
    }
    if (input.feedback?.trim()) {
      run.lastReworkFeedback = {
        fromStageId: stage.id,
        fromStageName: stage.name,
        reason: input.feedback.trim(),
        ...(stage.threadId ? { threadId: stage.threadId } : {}),
        round: run.reworkCount + 1,
      };
    }
    this.#resetStagesFrom(run, targetIndex);
    delete run.error;
    delete run.completedAt;
    run.status = "running";
    run.currentStageIndex = targetIndex;
    run.updatedAt = new Date().toISOString();
    await this.#persistRuns();
    await this.#launchStage(run, targetIndex, 0);
    this.#schedule();
    return structuredClone(run);
  }

  /** Trigger an immediate observation cycle (e.g., when a child Thread becomes idle). */
  nudge(): void {
    if (this.#closed) return;
    if (!this.#hasActiveWork()) return;
    if (this.#ticking) return;
    if (this.#timer) {
      clearTimeout(this.#timer);
      this.#timer = undefined;
    }
    this.#schedule(0);
  }

  close(): void {
    this.#closed = true;
    if (this.#timer) {
      clearTimeout(this.#timer);
      this.#timer = undefined;
    }
  }

  async #restore(): Promise<void> {
    try {
      this.#templates = await this.#store.loadTemplates();
      this.#runs = await this.#store.loadRuns();
    } catch (error) {
      this.#diagnose(error);
      return;
    }
    let mutated = false;
    const now = new Date().toISOString();
    for (const run of this.#runs) {
      if (run.status !== "running" && run.status !== "needsInput") continue;
      const stage = run.stages[run.currentStageIndex];
      if (!stage || !stage.threadId) {
        if (stage) {
          stage.status = "failed";
          stage.error = "Host Runtime restarted before this stage finished starting";
          stage.completedAt = now;
        }
        run.status = "failed";
        run.error = "Host Runtime restarted before active stage started";
        run.updatedAt = now;
        run.completedAt = now;
        mutated = true;
      }
    }
    if (mutated) await this.#persistRuns();
    if (this.#hasActiveWork()) this.#schedule();
  }

  #hasActiveWork(): boolean {
    return (
      this.#pendingNotifications.length > 0 ||
      this.#runs.some((run) => run.status === "running" || run.status === "needsInput")
    );
  }

  #schedule(delayMs = this.#pollIntervalMs): void {
    if (this.#closed || this.#timer || !this.#hasActiveWork()) return;
    this.#timer = setTimeout(() => {
      this.#ticking = true;
      void this.#tick()
        .catch((error: unknown) => this.#diagnose(error))
        .finally(() => {
          this.#ticking = false;
          this.#timer = undefined;
          this.#schedule(this.#pollIntervalMs);
        });
    }, delayMs);
    this.#timer.unref?.();
  }

  async #tick(): Promise<void> {
    for (const run of [...this.#runs]) {
      if (this.#closed) return;
      if (run.status !== "running" && run.status !== "needsInput") continue;
      await this.#observeRun(run);
    }
    await this.#flushNotifications();
  }

  async #launchStage(run: WorkflowRun, stageIndex: number, targetIndex: number): Promise<void> {
    const stage = stageAt(run, stageIndex);
    const target = targetAt(stage, targetIndex);
    if (!target) {
      await this.#failStage(run, stageIndex, "No available agent target for this stage");
      return;
    }

    const now = new Date().toISOString();
    stage.status = "running";
    stage.activeTargetIndex = targetIndex;
    stage.activeHarnessId = target.harnessId;
    stage.attemptCount += 1;
    stage.startedAt = now;
    delete stage.completedAt;
    delete stage.error;
    delete stage.verdict;
    delete stage.verdictReason;
    delete stage.threadId;
    delete stage.deepLink;
    run.status = "running";
    run.currentStageIndex = stageIndex;
    run.updatedAt = now;

    const attemptNumber = stage.attemptCount;
    const prompt = buildStagePrompt(run, stageIndex);
    const taskName = `[${stageIndex + 1}/${run.stages.length} ${stage.name}] ${truncate(run.name, 70)}`;

    try {
      const mode = run.taskBoardPermissions?.[stage.id]?.[target.harnessId];
      if (run.taskBoardPermissions && !mode)
        throw new Error("No authorized task permission for this stage");
      const started = await this.#api.start({
        harnessId: target.harnessId as RoutedHarnessId,
        ...(mode
          ? { taskPermissionMode: mode, requestId: `task:${run.id}:${stage.id}:${attemptNumber}` }
          : {}),
        task: prompt,
        taskName,
        ...(run.cwd ? { cwd: run.cwd } : {}),
        ...(run.parentThreadId ? { parentThreadId: run.parentThreadId } : {}),
        ...(target.model ? { model: target.model } : {}),
        ...(target.thinkingOptionId ? { thinkingOptionId: target.thinkingOptionId } : {}),
      });
      stage.threadId = started.threadId;
      stage.deepLink = started.deepLink;
      stage.attempts.push({
        attempt: attemptNumber,
        harnessId: target.harnessId,
        targetIndex,
        threadId: started.threadId,
        deepLink: started.deepLink,
        status: "running",
        startedAt: now,
      });
      run.updatedAt = new Date().toISOString();
      await this.#persistRuns();
    } catch (error) {
      const { code, message } = errorDetails(error);
      const canFallback =
        targetIndex + 1 < totalTargets(stage) &&
        shouldFallbackStageFailure(stage.fallbackOn, message, code);
      stage.attempts.push({
        attempt: attemptNumber,
        harnessId: target.harnessId,
        targetIndex,
        status: "failed",
        error: truncate(message, 2_000),
        ...(canFallback
          ? { fallbackTriggered: true, fallbackReason: truncate(message, 1_000) }
          : {}),
        startedAt: now,
        completedAt: new Date().toISOString(),
      });
      if (canFallback) {
        stage.usedFallback = true;
        stage.fallbackReason = truncate(message, 1_000);
        await this.#persistRuns();
        await this.#launchStage(run, stageIndex, targetIndex + 1);
        return;
      }
      await this.#failStage(run, stageIndex, message);
    }
  }

  async #observeRun(run: WorkflowRun): Promise<void> {
    const stageIndex = run.currentStageIndex;
    const stage = run.stages[stageIndex];
    if (!stage?.threadId) return;

    let snapshot: DelegationThreadSnapshot;
    try {
      snapshot = await this.#api.read({
        threadId: stage.threadId,
        view: "result",
        includeChanges: true,
      });
    } catch (error) {
      const { code, message } = errorDetails(error);
      if (code === "THREAD_NOT_FOUND") {
        await this.#failStage(run, stageIndex, `Stage Thread disappeared: ${message}`);
      }
      return;
    }

    const pendingQuestion = snapshot.pendingQuestions?.[0];
    if (pendingQuestion && snapshot.status === "running") {
      const key = `${run.id}:${stage.threadId}`;
      if (this.#notifiedQuestions.get(key) !== pendingQuestion.interactionId) {
        this.#notifiedQuestions.set(key, pendingQuestion.interactionId);
        stage.status = "needsInput";
        run.status = "needsInput";
        run.updatedAt = new Date().toISOString();
        await this.#persistRuns();
        this.#queueNotification(
          run,
          [
            `[CodexHost Workflow] Waiting for input in stage ${stageIndex + 1}/${run.stages.length} "${stage.name}" (${stage.activeHarnessId ?? stage.target.harnessId}).`,
            `Thread: ${stage.deepLink ?? `codex://threads/${stage.threadId}`}`,
            `Open the child Thread or run \`codexhost thread read ${stage.threadId}\` and \`codexhost thread answer\` to continue the workflow.`,
          ].join("\n"),
        );
      }
      return;
    }

    if (snapshot.status === "running" || snapshot.status === "creating") {
      if (stage.status === "needsInput") {
        stage.status = "running";
        run.status = "running";
        run.updatedAt = new Date().toISOString();
        await this.#persistRuns();
      }
      return;
    }

    const now = new Date().toISOString();
    const lastAttempt = stage.attempts.at(-1);
    const changesSummary = formatWorkspaceChanges(snapshot.workspaceChanges);
    if (changesSummary) stage.changesSummary = changesSummary;

    if (snapshot.status === "completed") {
      const resultText = snapshot.result.text?.trim() ?? "";
      if (resultText) stage.summary = truncate(resultText, MAX_SUMMARY_CHARS);
      if (lastAttempt) {
        lastAttempt.status = "completed";
        lastAttempt.completedAt = now;
      }

      // Check verification verdict if this stage can loop back for rework.
      if (stage.reworkTargetStageId && stage.maxReworkRounds > 0) {
        const parsed = parseWorkflowVerdict(resultText);
        if (parsed) {
          stage.verdict = parsed.verdict;
          if (parsed.reason) stage.verdictReason = parsed.reason;
        }
        if (run.taskBoardPermissions && !parsed) {
          stage.status = "failed";
          stage.error = "The stage ended without an explicit verification result";
          run.status = "failed";
          run.error = stage.error;
          run.updatedAt = now;
          run.completedAt = now;
          await this.#persistRuns();
          return;
        }
        if (parsed?.verdict === "reject") {
          const targetIndex = run.stages.findIndex((item) => item.id === stage.reworkTargetStageId);
          if (
            targetIndex >= 0 &&
            targetIndex < stageIndex &&
            stage.reworkRoundsUsed < stage.maxReworkRounds &&
            run.reworkCount < MAX_TOTAL_REWORK_ROUNDS
          ) {
            stage.reworkRoundsUsed += 1;
            const reason = parsed.reason ?? `Rejected by stage "${stage.name}"`;
            await this.#loopBackToStage(run, stageIndex, targetIndex, reason, stage.summary);
            return;
          }
          const limitReason = `Stage "${stage.name}" rejected (${parsed.reason ?? "no reason"}) after ${stage.reworkRoundsUsed}/${stage.maxReworkRounds} automatic rework round(s)`;
          stage.status = "rejected";
          stage.error = truncate(limitReason, 2_000);
          stage.completedAt = now;
          run.status = "failed";
          run.error = stage.error;
          run.updatedAt = now;
          run.completedAt = now;
          await this.#persistRuns();
          this.#queueNotification(run, this.#formatTerminalSummary(run));
          return;
        }
      }

      await this.#advanceAfterStageCompleted(run, stageIndex, { bypassGate: false });
      return;
    }

    // Failed or interrupted
    const failureMessage =
      snapshot.result.message?.trim() ||
      snapshot.result.text?.trim() ||
      `Stage ended with status '${snapshot.status}'`;

    const canFallback =
      snapshot.status === "failed" &&
      stage.activeTargetIndex + 1 < totalTargets(stage) &&
      shouldFallbackStageFailure(stage.fallbackOn, failureMessage);

    if (lastAttempt) {
      lastAttempt.status = snapshot.status === "interrupted" ? "cancelled" : "failed";
      lastAttempt.error = truncate(failureMessage, 2_000);
      lastAttempt.completedAt = now;
      if (canFallback) {
        lastAttempt.fallbackTriggered = true;
        lastAttempt.fallbackReason = truncate(failureMessage, 1_000);
      }
    }

    if (canFallback) {
      stage.usedFallback = true;
      stage.fallbackReason = truncate(failureMessage, 1_000);
      await this.#persistRuns();
      await this.#launchStage(run, stageIndex, stage.activeTargetIndex + 1);
      return;
    }

    await this.#failStage(run, stageIndex, failureMessage);
  }

  async #advanceAfterStageCompleted(
    run: WorkflowRun,
    stageIndex: number,
    options: { bypassGate: boolean },
  ): Promise<void> {
    const stage = stageAt(run, stageIndex);
    const now = new Date().toISOString();
    const isLastStage = stageIndex + 1 >= run.stages.length;

    if (!options.bypassGate && stage.gate === "manual" && !isLastStage) {
      stage.status = "awaitingApproval";
      stage.completedAt = now;
      run.status = "awaitingApproval";
      run.updatedAt = now;
      await this.#persistRuns();
      const nextStage = stageAt(run, stageIndex + 1);
      this.#queueNotification(
        run,
        [
          `[CodexHost Workflow] Stage ${stageIndex + 1}/${run.stages.length} "${stage.name}" completed and is awaiting approval before starting "${nextStage.name}" (${nextStage.target.harnessId}).`,
          `Run ID: ${run.id}`,
          ...(stage.deepLink ? [`Stage Thread: ${stage.deepLink}`] : []),
          ...(stage.summary ? [`\nSummary:\n${truncate(stage.summary, 1_200)}`] : []),
          `\nApprove to continue: \`codexhost workflow approve ${run.id}\` (or approve/reject in Settings → Delegation).`,
        ].join("\n"),
      );
      return;
    }

    stage.status = "completed";
    stage.completedAt = now;

    if (isLastStage) {
      run.status = "completed";
      run.updatedAt = now;
      run.completedAt = now;
      await this.#persistRuns();
      this.#queueNotification(run, this.#formatTerminalSummary(run));
      return;
    }

    run.currentStageIndex = stageIndex + 1;
    run.updatedAt = now;
    await this.#persistRuns();
    await this.#launchStage(run, stageIndex + 1, 0);
  }

  async #loopBackToStage(
    run: WorkflowRun,
    fromStageIndex: number,
    targetStageIndex: number,
    reason: string,
    summary?: string,
  ): Promise<void> {
    const fromStage = stageAt(run, fromStageIndex);
    run.reworkCount += 1;
    run.lastReworkFeedback = {
      fromStageId: fromStage.id,
      fromStageName: fromStage.name,
      reason: truncate(reason, 2_000),
      ...(summary ? { summary: truncate(summary, 3_000) } : {}),
      ...(fromStage.threadId ? { threadId: fromStage.threadId } : {}),
      round: run.reworkCount,
    };
    this.#resetStagesFrom(run, targetStageIndex);
    delete run.error;
    delete run.completedAt;
    run.status = "running";
    run.currentStageIndex = targetStageIndex;
    run.updatedAt = new Date().toISOString();
    await this.#persistRuns();
    await this.#launchStage(run, targetStageIndex, 0);
  }

  #resetStagesFrom(run: WorkflowRun, startIndex: number): void {
    for (const stage of run.stages.slice(startIndex)) {
      stage.status = "pending";
      stage.activeTargetIndex = 0;
      delete stage.usedFallback;
      delete stage.fallbackReason;
      delete stage.error;
      delete stage.verdict;
      delete stage.verdictReason;
      delete stage.completedAt;
    }
  }

  async #failStage(run: WorkflowRun, stageIndex: number, message: string): Promise<void> {
    const now = new Date().toISOString();
    const stage = run.stages[stageIndex];
    if (stage) {
      stage.status = "failed";
      stage.error = truncate(message, 2_000);
      stage.completedAt = now;
    }
    run.status = "failed";
    run.error = truncate(message, 2_000);
    run.updatedAt = now;
    run.completedAt = now;
    await this.#persistRuns();
    this.#queueNotification(run, this.#formatTerminalSummary(run));
  }

  #formatTerminalSummary(run: WorkflowRun): string {
    const lines = [
      `[CodexHost Workflow] ${run.name} — ${run.status.toUpperCase()} (run ${run.id})`,
      ...(run.reworkCount > 0 ? [`Rework rounds executed: ${run.reworkCount}`] : []),
      ...(run.error ? [`Error: ${run.error}`] : []),
      "",
      "Stages:",
      ...run.stages.map((stage, index) => formatStageProgressLine(stage, index)),
    ];
    const lastCompleted = [...run.stages].reverse().find((stage) => stage.summary);
    if (lastCompleted?.summary) {
      lines.push(
        "",
        `Latest Output (${lastCompleted.name}):`,
        truncate(lastCompleted.summary, 1_500),
      );
    }
    return lines.join("\n");
  }

  #queueNotification(run: WorkflowRun, message: string): void {
    const target = run.parentThreadId;
    if (!target || originClientName(target) !== undefined) return;
    this.#pendingNotifications.push({
      id: randomUUID(),
      threadId: target,
      message,
      deadline: Date.now() + NOTIFICATION_RETRY_WINDOW_MS,
    });
    void this.#flushNotifications();
  }

  async #flushNotifications(): Promise<void> {
    if (this.#closed || this.#pendingNotifications.length === 0) return;
    const batch = this.#pendingNotifications.splice(0, this.#pendingNotifications.length);
    const retryLater: PendingNotification[] = [];
    const now = Date.now();
    for (const item of batch) {
      if (now >= item.deadline) continue;
      try {
        await this.#api.send({ threadId: item.threadId, message: item.message });
      } catch (error) {
        if (error instanceof DelegationControlError && error.code === "THREAD_BUSY") {
          retryLater.push(item);
        } else {
          this.#diagnose(error);
        }
      }
    }
    if (retryLater.length > 0) {
      this.#pendingNotifications.push(...retryLater);
    }
  }

  #trimRuns(): void {
    const active = this.#runs.filter(
      (run) =>
        run.status === "running" ||
        run.status === "awaitingApproval" ||
        run.status === "needsInput",
    );
    const finished = this.#runs.filter(
      (run) =>
        run.status !== "running" &&
        run.status !== "awaitingApproval" &&
        run.status !== "needsInput",
    );
    const keepFinished = Math.max(0, WORKFLOW_RUN_LIMIT - active.length);
    this.#runs = [...active, ...finished.slice(0, keepFinished)];
  }

  #persistTemplates(): Promise<void> {
    const snapshot = structuredClone(this.#templates);
    const next = this.#writes.then(() => this.#store.saveTemplates(snapshot));
    this.#writes = next.catch((error: unknown) => this.#diagnose(error));
    return next;
  }

  #persistRuns(): Promise<void> {
    const snapshot = structuredClone(this.#runs);
    if (this.taskBoard) {
      for (const run of snapshot) {
        if (
          run.taskBoardPermissions &&
          (run.status === "completed" || run.status === "failed" || run.status === "cancelled")
        ) {
          void this.taskBoard.captureTerminal(run).catch(this.#diagnose);
        }
      }
    }
    const next = this.#writes.then(() => this.#store.saveRuns(snapshot));
    this.#writes = next.catch((error: unknown) => this.#diagnose(error));
    return next;
  }
}
