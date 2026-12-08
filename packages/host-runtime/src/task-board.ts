import { randomUUID } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import {
  harnessIdSchema,
  harnessPermissionModeIdSchema,
  taskBoardAgentCatalogSchema,
  taskBoardAgentSchema,
  taskBoardCardSchema,
  taskBoardRequestSchema,
  workflowStageSchema,
  type HarnessPermissionModeId,
  type TaskBoardAgent,
  type TaskBoardCard,
  type TaskBoardSnapshot,
  type WorkflowRun,
  type WorkflowStage,
} from "@codexhost/shared-contracts";
import { z } from "zod";

import { clientOrigin } from "./external-client-origin.js";
import type { DelegationControlApi } from "./delegation-types.js";
import type { DelegationWorkflowApi } from "./delegation-workflow-runner.js";
import { writeJsonAtomically } from "./delegation-workflow-store.js";
import { createWorktree } from "./delegation-worktree.js";

export type TaskBoardPermissions = Record<string, Record<string, HarnessPermissionModeId>>;

type TaskWorkflow = Pick<DelegationWorkflowApi, "list" | "getRun" | "actionRun"> & {
  startTaskRun(
    id: string,
    input: Parameters<DelegationWorkflowApi["startRun"]>[0],
    permissions: TaskBoardPermissions,
  ): Promise<WorkflowRun>;
  restoreTaskRun(run: WorkflowRun): Promise<void>;
  updateTaskRun(id: string, task: string): Promise<void>;
};

const cardsSchema = z.array(taskBoardCardSchema);
const policySchema = z
  .array(
    z.strictObject({
      cwd: z.string(),
      agents: z.array(taskBoardAgentSchema),
      templateId: z.string().optional(),
    }),
  )
  .max(100);
type ProjectPolicy = z.infer<typeof policySchema>[number];
const codex = harnessIdSchema.parse("codex");
const plan = harnessPermissionModeIdSchema.parse("read-only");
const full = harnessPermissionModeIdSchema.parse("danger-full-access");
const legacyWrite = harnessPermissionModeIdSchema.parse("workspace-write");

const standardStages = [
  {
    id: "plan",
    name: "Plan / 规划",
    rolePrompt:
      "Plan the requirement against the repository and report concrete acceptance checks.",
  },
  {
    id: "implement",
    name: "Implement / 实施",
    rolePrompt:
      "Implement the requirement in this task checkout. Run relevant checks and report changes.",
  },
  {
    id: "test",
    name: "Test / 测试",
    rolePrompt: "Run the acceptance checks. Report failed checks and their reproduction steps.",
    reworkTargetStageId: "implement",
    maxReworkRounds: 2,
  },
  {
    id: "review",
    name: "Review / 审查",
    rolePrompt: "Review the working tree diff and test evidence against the requirement.",
    reworkTargetStageId: "implement",
    maxReworkRounds: 2,
  },
];

/** Shared Host storage and task lifecycle used by the board and scoped conversation tools. */
export class TaskBoardService {
  readonly #ready: Promise<TaskBoardCard[]>;
  #queued: Promise<unknown> = Promise.resolve();
  readonly #policyFile: string;
  readonly #policies: Promise<ProjectPolicy[]>;

  constructor(
    readonly file: string,
    readonly workflow: TaskWorkflow,
    readonly delegates: Pick<DelegationControlApi, "inspect" | "listHarnesses">,
  ) {
    this.#ready = readFile(file, "utf8").then(
      (raw) => cardsSchema.parse(JSON.parse(raw)),
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
      },
    );
    this.#policyFile = path.join(path.dirname(file), "task-board-projects.json");
    this.#policies = readFile(this.#policyFile, "utf8").then(
      (raw) => policySchema.parse(JSON.parse(raw)),
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
      },
    );
    void this.#policies.catch(() => undefined);
    void this.#ready.catch(() => undefined);
  }

  /** A serialized request protects lifecycle transitions from simultaneous clients. */
  request(raw: unknown, source?: string): Promise<unknown> {
    const request = taskBoardRequestSchema.parse(raw);
    if (source && request.action !== "create" && request.action !== "update") {
      throw new Error("Conversation tools may only create or update their own tasks");
    }
    if (request.action === "agents") return this.#agents(request.cwd);
    const operation = this.#queued.then(async () => {
      const cards = await this.#ready;
      if (request.action === "list") return this.#snapshot(cards);
      if (request.action === "revokeProject") {
        await this.#savePolicy(await realpath(request.cwd));
        return this.#snapshot(cards);
      }
      if (request.action === "create") {
        const sourceThreadId = source ?? request.sourceThreadId;
        const existing =
          request.requestId &&
          cards.find(
            (card) =>
              card.requestId === request.requestId && card.sourceThreadId === sourceThreadId,
          );
        if (existing) return existing;
        if (cards.length >= 2000) throw new Error("The task board has reached its 2000-task limit");
        const now = new Date().toISOString();
        const card = taskBoardCardSchema.parse({
          id: randomUUID(),
          title: request.title,
          details: request.details,
          ...(request.cwd ? { cwd: request.cwd } : {}),
          ...(sourceThreadId ? { sourceThreadId } : {}),
          ...(request.requestId ? { requestId: request.requestId } : {}),
          review: "open",
          createdAt: now,
          updatedAt: now,
        });
        await this.#save(cards, card);
        if (!source || !request.start || !card.cwd || !path.isAbsolute(card.cwd)) return card;
        try {
          const cwd = await realpath(card.cwd);
          const policy = (await this.#policies).find((entry) => entry.cwd === cwd);
          if (!policy) return card;
          const started = await this.#startTask(cards, card, policy.agents, policy.templateId);
          await this.#save(cards, started);
          return started;
        } catch (error) {
          const failed = {
            ...(cards.find(({ id }) => id === card.id) ?? card),
            startError: (error instanceof Error ? error.message : String(error)).slice(0, 2000),
          };
          await this.#save(cards, failed);
          return failed;
        }
      }

      let card = cards.find(({ id }) => id === request.id);
      if (!card || (source && card.sourceThreadId !== source)) throw new Error("Task not found");
      if (request.action === "update") {
        if (card.review !== "open") throw new Error("This task is closed");
        if (card.runId && request.cwd && request.cwd !== card.cwd)
          throw new Error("The project cannot change after execution starts");
        card = {
          ...card,
          title: request.title,
          details: request.details,
          ...(request.cwd ? { cwd: request.cwd } : {}),
        };
      } else if (card.review !== "open") {
        throw new Error("This task is closed");
      } else if (request.action === "start") {
        if (card.runId) return card;
        if (!card.cwd || !path.isAbsolute(card.cwd))
          throw new Error("Select an absolute path to a Git project");
        const policyCwd = request.rememberProject ? await realpath(card.cwd) : undefined;
        card = await this.#startTask(cards, card, request.agents, request.templateId);
        await this.#save(cards, card);
        if (policyCwd)
          await this.#savePolicy(policyCwd, {
            cwd: policyCwd,
            agents: request.agents,
            ...(request.templateId ? { templateId: request.templateId } : {}),
          });
        return card;
      } else if (request.action === "cancel") {
        if (card.runId) {
          const run = await this.workflow.getRun(card.runId).catch((error: unknown) => {
            if (card?.result) return card.result;
            throw error;
          });
          if (!["failed", "completed", "cancelled"].includes(run.status)) {
            await this.workflow.actionRun({ runId: card.runId, action: "cancel" });
          }
        }
        card = { ...card, review: "cancelled" };
      } else {
        if (!card.runId) throw new Error("Start this task first");
        const run = await this.workflow.getRun(card.runId).catch((error: unknown) => {
          if (card?.result) return card.result;
          throw error;
        });
        if (request.action === "accept") {
          if (run.status !== "completed") throw new Error("This task is not ready for review");
          card = { ...card, review: "accepted", result: run };
        } else if (request.action === "rework") {
          if (run.status !== "completed") throw new Error("Only a submitted task can be returned");
          const target = run.stages.find((stage) => stage.id === "implement") ?? run.stages[0];
          if (!target) throw new Error("This task has no rework stage");
          await this.workflow.restoreTaskRun(run);
          await this.workflow.actionRun({
            runId: card.runId,
            action: "retry",
            targetStageId: target.id,
            feedback: request.feedback,
          });
          card = { ...card };
          delete card.result;
        } else {
          await this.workflow.actionRun({ runId: card.runId, action: request.action });
        }
      }
      card = { ...card, updatedAt: new Date().toISOString() };
      await this.#save(cards, card);
      if (request.action === "update" && card.runId)
        await this.workflow.updateTaskRun(card.runId, `${card.title}\n\n${card.details}`);
      return card;
    });
    this.#queued = operation.catch(() => undefined);
    return operation;
  }

  /** Store terminal evidence even after the workflow history window moves on. */
  captureTerminal(run: WorkflowRun): Promise<void> {
    const operation = this.#queued.then(async () => {
      const cards = await this.#ready;
      const card = cards.find(({ id }) => id === run.id);
      if (!card || card.result?.updatedAt === run.updatedAt) return;
      await this.#save(cards, { ...card, result: run });
    });
    this.#queued = operation.catch(() => undefined);
    return operation;
  }

  async #savePolicy(cwd: string, policy?: ProjectPolicy): Promise<void> {
    const current = await this.#policies;
    const next = policySchema.parse([
      ...(policy ? [policy] : []),
      ...current.filter((entry) => entry.cwd !== cwd),
    ]);
    await writeJsonAtomically(this.#policyFile, next);
    current.splice(0, current.length, ...next);
  }

  async #startTask(
    cards: TaskBoardCard[],
    card: TaskBoardCard,
    agents: TaskBoardAgent[],
    templateId?: string,
  ): Promise<TaskBoardCard> {
    if (!card.cwd || !path.isAbsolute(card.cwd))
      throw new Error("Select an absolute path to a Git project");
    const { stages, permissions } = await this.#plan(card.cwd, agents, templateId);
    let checkout = card.worktree;
    if (!checkout) {
      const worktree = await createWorktree({
        cwd: card.cwd,
        branch: `codex/task-${card.id}`,
        base: undefined,
      });
      checkout = worktree.path;
      card = { ...card, worktree: checkout };
      await this.#save(cards, card);
    }
    const run = await this.workflow.startTaskRun(
      card.id,
      {
        name: card.title,
        task: `${card.title}\n\n${card.details}`,
        cwd: checkout,
        parentThreadId: card.sourceThreadId ?? clientOrigin("Task Board"),
        stages,
      },
      permissions,
    );
    const started = { ...card, runId: run.id, agents };
    delete started.startError;
    return started;
  }

  async #save(cards: TaskBoardCard[], card: TaskBoardCard): Promise<void> {
    const next = [card, ...cards.filter(({ id }) => id !== card.id)];
    await writeJsonAtomically(this.file, next);
    cards.splice(0, cards.length, ...next);
  }

  async #snapshot(cards: TaskBoardCard[]): Promise<TaskBoardSnapshot> {
    const { runs, templates } = await this.workflow.list();
    const byId = new Map(runs.map((run) => [run.id, run]));
    return {
      templates,
      automaticProjects: (await this.#policies).map(({ cwd }) => cwd),
      cards: cards.map((card) => {
        const run = (card.runId ? byId.get(card.runId) : undefined) ?? card.result;
        const state =
          card.review === "accepted"
            ? "done"
            : card.review === "cancelled" || run?.status === "cancelled"
              ? "cancelled"
              : run?.status === "completed"
                ? "review"
                : card.runId
                  ? "running"
                  : "pending";
        return { ...card, state, ...(run ? { run } : {}) };
      }),
    };
  }

  async #agents(cwd: string): Promise<z.infer<typeof taskBoardAgentCatalogSchema>> {
    if (!path.isAbsolute(cwd)) throw new Error("Select an absolute project path");
    const { harnesses } = await this.delegates.listHarnesses();
    const inspected = await Promise.all(
      harnesses
        .filter((id) => id !== codex)
        .map(async (harnessId) => {
          const result = await this.delegates.inspect({ harnessId, cwd }).catch(() => null);
          const modes =
            result?.inspection.status === "ready"
              ? result.inspection.permissionModes?.modes
              : undefined;
          return modes?.some((mode) => !mode.dangerous)
            ? [{ harnessId, permissions: modes.filter((mode) => !mode.dangerous) }]
            : [];
        }),
    );
    return taskBoardAgentCatalogSchema.parse([
      {
        harnessId: codex,
        permissions: [
          {
            id: plan,
            label: "Read only",
            localizations: { en: { label: "Read only" }, "zh-CN": { label: "只读" } },
          },
          {
            id: full,
            label: "Full access",
            localizations: { en: { label: "Full access" }, "zh-CN": { label: "完全访问" } },
          },
        ],
      },
      ...inspected.flat(),
    ]);
  }

  async #plan(
    cwd: string,
    agents: TaskBoardAgent[],
    templateId?: string,
  ): Promise<{ stages: WorkflowStage[]; permissions: TaskBoardPermissions }> {
    const catalog = new Map(
      (await this.#agents(cwd)).map((agent) => [agent.harnessId, agent.permissions]),
    );
    const selected = agents.map((agent) =>
      agent.harnessId === codex && agent.writePermission === legacyWrite
        ? { ...agent, writePermission: full }
        : agent,
    );
    for (const agent of selected) {
      if (
        agent.harnessId === codex &&
        (agent.readPermission === full || agent.writePermission === plan)
      ) {
        throw new Error("Use Codex read-only for review and full access for implementation");
      }
      for (const mode of [agent.readPermission, agent.writePermission]) {
        if (mode && !catalog.get(agent.harnessId)?.some(({ id }) => id === mode)) {
          throw new Error(`Permission '${mode}' is no longer available for ${agent.harnessId}`);
        }
      }
    }
    const approved = new Map(selected.map((entry) => [entry.harnessId, entry]));
    const template =
      templateId && (await this.workflow.list()).templates.find(({ id }) => id === templateId);
    if (templateId && !template) throw new Error("Workflow template not found");
    const permissions: TaskBoardPermissions = {};
    const definitions = template ? template.stages : standardStages;
    const stages = definitions.map((stage, index) => {
      const knownWriter = stage.id === "implement" || stage.id === "test";
      const unknownRole = !["plan", "implement", "test", "review", "accept"].includes(stage.id);
      const mode =
        knownWriter || (unknownRole && index > 0 && !stage.reworkTargetStageId)
          ? "writePermission"
          : "readPermission";
      const configured = "target" in stage ? [stage.target, ...stage.fallbacks] : [];
      const automatic = selected.map((entry) => ({ harnessId: entry.harnessId }));
      const candidates = (configured.length ? configured : automatic).flatMap(
        (target, index, all) => {
          const permission = approved.get(target.harnessId)?.[mode];
          const first = all.findIndex(({ harnessId }) => harnessId === target.harnessId) === index;
          return permission && first ? [{ target, permission }] : [];
        },
      );
      const [primary, ...fallbacks] = candidates;
      if (!primary)
        throw new Error(`Choose an available Agent and permission for stage '${stage.name}'`);
      permissions[stage.id] = Object.fromEntries(
        candidates.map(({ target, permission }) => [target.harnessId, permission]),
      );
      return workflowStageSchema.parse({
        ...stage,
        target: primary.target,
        fallbacks: fallbacks.slice(0, 4).map(({ target }) => target),
      });
    });
    return { stages, permissions };
  }
}
