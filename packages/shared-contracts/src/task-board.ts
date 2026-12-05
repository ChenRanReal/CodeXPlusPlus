import { z } from "zod";

import { workflowRunSchema, workflowTemplateSchema } from "./delegation-workflows.js";
import {
  harnessPermissionModeIdSchema,
  harnessPermissionModeSchema,
} from "./harness-permission-modes.js";
import { harnessIdSchema, hostThreadIdSchema } from "./ids.js";

/** Host-owned task board request. */
export const TASK_BOARD_METHOD = "codexhost/task-board";

const title = z.string().trim().min(1).max(120);
const details = z.string().trim().max(16_000);
const cwd = z.string().trim().min(1).max(1024);
const id = z.string().uuid();
const source = hostThreadIdSchema;
const permission = harnessPermissionModeIdSchema;

/** Available permission modes reported by a ready Harness. */
export const taskBoardAgentCatalogSchema = z.array(
  z.strictObject({
    harnessId: harnessIdSchema,
    permissions: z.array(harnessPermissionModeSchema),
  }),
);

/** The user's authorized native permission modes for one Harness. */
export const taskBoardAgentSchema = z.strictObject({
  harnessId: harnessIdSchema,
  readPermission: permission.optional(),
  writePermission: permission.optional(),
});

/** Durable task data independent of the workflow history window. */
export const taskBoardCardSchema = z.strictObject({
  id,
  title,
  details,
  cwd: cwd.optional(),
  sourceThreadId: source.optional(),
  requestId: id.optional(),
  runId: id.optional(),
  worktree: cwd.optional(),
  result: workflowRunSchema.optional(),
  startError: z.string().max(2000).optional(),
  agents: z.array(taskBoardAgentSchema).max(12).optional(),
  review: z.enum(["open", "accepted", "cancelled"]),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

const cardFields = { title, details, cwd: cwd.optional() };

/** Supported task actions for authenticated Host clients. */
export const taskBoardRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list") }),
  z.strictObject({ action: z.literal("agents"), cwd }),
  z.strictObject({
    action: z.literal("create"),
    ...cardFields,
    sourceThreadId: source.optional(),
    requestId: id.optional(),
    start: z.boolean().optional(),
  }),
  z.strictObject({ action: z.literal("update"), id, ...cardFields }),
  z.strictObject({
    action: z.literal("start"),
    id,
    templateId: z.string().min(1).max(64).optional(),
    agents: z.array(taskBoardAgentSchema).min(1).max(12),
    rememberProject: z.boolean().optional(),
  }),
  z.strictObject({ action: z.literal("revokeProject"), cwd }),
  z.strictObject({ action: z.enum(["accept", "cancel", "retry", "approve"]), id }),
  z.strictObject({ action: z.literal("rework"), id, feedback: details }),
]);

/** Board projection, including activity and available workflow templates. */
export const taskBoardSnapshotSchema = z.strictObject({
  cards: z.array(
    z.strictObject({
      ...taskBoardCardSchema.shape,
      state: z.enum(["pending", "running", "review", "done", "cancelled"]),
      run: workflowRunSchema.optional(),
    }),
  ),
  templates: z.array(workflowTemplateSchema),
  automaticProjects: z.array(cwd),
});

export type TaskBoardAgent = z.infer<typeof taskBoardAgentSchema>;
export type TaskBoardCard = z.infer<typeof taskBoardCardSchema>;
export type TaskBoardRequest = z.infer<typeof taskBoardRequestSchema>;
export type TaskBoardSnapshot = z.infer<typeof taskBoardSnapshotSchema>;
