import { z } from "zod";

import { harnessModelRefSchema, harnessThinkingOptionIdSchema } from "./harness-models.js";
import { harnessIdSchema } from "./ids.js";
import { harnessPermissionModeIdSchema } from "./harness-permission-modes.js";

export const WORKFLOWS_LIST_METHOD = "codexplus/workflows/list";
export const WORKFLOW_TEMPLATE_SAVE_METHOD = "codexplus/workflows/template/save";
export const WORKFLOW_TEMPLATE_DELETE_METHOD = "codexplus/workflows/template/delete";
export const WORKFLOW_RUN_START_METHOD = "codexplus/workflows/run/start";
export const WORKFLOW_RUN_ACTION_METHOD = "codexplus/workflows/run/action";

export const WORKFLOW_METHODS = Object.freeze([
  WORKFLOWS_LIST_METHOD,
  WORKFLOW_TEMPLATE_SAVE_METHOD,
  WORKFLOW_TEMPLATE_DELETE_METHOD,
  WORKFLOW_RUN_START_METHOD,
  WORKFLOW_RUN_ACTION_METHOD,
] as const);

export function isWorkflowMethod(method: string): boolean {
  return (WORKFLOW_METHODS as readonly string[]).includes(method);
}

export const WORKFLOW_TEMPLATE_LIMIT = 32;
export const WORKFLOW_RUN_LIMIT = 40;
export const WORKFLOW_STAGE_LIMIT = 12;
export const WORKFLOW_FALLBACK_LIMIT = 4;

export const workflowTemplateIdSchema = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9-]{0,63}$/u, "Workflow ID must be lowercase letters, digits, or hyphens");

export const workflowStageIdSchema = z
  .string()
  .trim()
  .regex(
    /^[a-z0-9][a-z0-9_-]{0,63}$/u,
    "Stage ID must be lowercase letters, digits, hyphens, or underscores",
  );

export const workflowStageTargetSchema = z.strictObject({
  harnessId: harnessIdSchema,
  model: harnessModelRefSchema.optional(),
  thinkingOptionId: harnessThinkingOptionIdSchema.optional(),
});

export const workflowFallbackPolicySchema = z.enum(["quota_or_unavailable", "any_error"]);
export const workflowGateModeSchema = z.enum(["auto", "manual"]);

export const workflowStageSchema = z.strictObject({
  id: workflowStageIdSchema,
  name: z.string().trim().min(1).max(60),
  rolePrompt: z.string().trim().max(8_000).default(""),
  target: workflowStageTargetSchema,
  fallbacks: z.array(workflowStageTargetSchema).max(WORKFLOW_FALLBACK_LIMIT).default([]),
  fallbackOn: workflowFallbackPolicySchema.default("quota_or_unavailable"),
  gate: workflowGateModeSchema.default("auto"),
  reworkTargetStageId: workflowStageIdSchema.optional(),
  maxReworkRounds: z.number().int().min(0).max(5).default(0),
});

function validateStagesIntegrity(
  stages: readonly z.infer<typeof workflowStageSchema>[],
  context: z.RefinementCtx,
): void {
  const indexById = new Map<string, number>();
  for (let index = 0; index < stages.length; index += 1) {
    const stage = stages[index];
    if (!stage) continue;
    if (indexById.has(stage.id)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Duplicate stage id '${stage.id}'`,
        path: ["stages", index, "id"],
      });
      continue;
    }
    indexById.set(stage.id, index);
  }
  for (let index = 0; index < stages.length; index += 1) {
    const stage = stages[index];
    if (!stage) continue;
    if (!stage.reworkTargetStageId) continue;
    const targetIndex = indexById.get(stage.reworkTargetStageId);
    if (targetIndex === undefined || targetIndex >= index) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: `reworkTargetStageId '${stage.reworkTargetStageId}' must reference an earlier stage`,
        path: ["stages", index, "reworkTargetStageId"],
      });
    }
  }
}

const workflowTemplateBaseSchema = z.strictObject({
  id: workflowTemplateIdSchema,
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(240).default(""),
  stages: z.array(workflowStageSchema).min(1).max(WORKFLOW_STAGE_LIMIT),
  updatedAt: z.string().datetime(),
});

export const workflowTemplateSchema = workflowTemplateBaseSchema.superRefine(
  (template, context) => {
    validateStagesIntegrity(template.stages, context);
  },
);

export const workflowTemplateDraftSchema = workflowTemplateBaseSchema
  .omit({ updatedAt: true })
  .extend({ id: workflowTemplateIdSchema.optional() })
  .superRefine((draft, context) => {
    validateStagesIntegrity(draft.stages, context);
  });

export const workflowTemplateIdParamsSchema = z.strictObject({
  id: workflowTemplateIdSchema,
});

export const workflowStageStatusSchema = z.enum([
  "pending",
  "running",
  "awaitingApproval",
  "needsInput",
  "completed",
  "rejected",
  "failed",
  "skipped",
  "cancelled",
]);

export const workflowRunStatusSchema = z.enum([
  "running",
  "awaitingApproval",
  "needsInput",
  "completed",
  "failed",
  "cancelled",
]);

export const workflowVerdictSchema = z.enum(["pass", "reject"]);

export const workflowStageAttemptSchema = z.strictObject({
  attempt: z.number().int().positive(),
  harnessId: harnessIdSchema,
  targetIndex: z.number().int().nonnegative(),
  threadId: z.string().min(1).max(200).optional(),
  deepLink: z.string().min(1).max(240).optional(),
  status: workflowStageStatusSchema,
  error: z.string().max(2_000).optional(),
  fallbackTriggered: z.boolean().optional(),
  fallbackReason: z.string().max(1_000).optional(),
  startedAt: z.string().datetime(),
  completedAt: z.string().datetime().optional(),
});

export const workflowRunStageSchema = z.strictObject({
  id: workflowStageIdSchema,
  name: z.string().trim().min(1).max(60),
  rolePrompt: z.string().max(8_000).default(""),
  target: workflowStageTargetSchema,
  fallbacks: z.array(workflowStageTargetSchema).max(WORKFLOW_FALLBACK_LIMIT).default([]),
  fallbackOn: workflowFallbackPolicySchema.default("quota_or_unavailable"),
  gate: workflowGateModeSchema.default("auto"),
  reworkTargetStageId: workflowStageIdSchema.optional(),
  maxReworkRounds: z.number().int().min(0).max(5).default(0),
  reworkRoundsUsed: z.number().int().min(0).default(0),
  status: workflowStageStatusSchema,
  attemptCount: z.number().int().min(0).default(0),
  activeTargetIndex: z.number().int().min(0).default(0),
  activeHarnessId: harnessIdSchema.optional(),
  usedFallback: z.boolean().optional(),
  fallbackReason: z.string().max(1_000).optional(),
  threadId: z.string().min(1).max(200).optional(),
  deepLink: z.string().min(1).max(240).optional(),
  startedAt: z.string().datetime().optional(),
  completedAt: z.string().datetime().optional(),
  summary: z.string().max(4_000).optional(),
  verdict: workflowVerdictSchema.optional(),
  verdictReason: z.string().max(1_000).optional(),
  changesSummary: z.string().max(2_000).optional(),
  error: z.string().max(2_000).optional(),
  attempts: z.array(workflowStageAttemptSchema).max(32).default([]),
});

export const workflowReworkFeedbackSchema = z.strictObject({
  fromStageId: workflowStageIdSchema,
  fromStageName: z.string().min(1).max(60),
  reason: z.string().max(2_000),
  summary: z.string().max(4_000).optional(),
  threadId: z.string().min(1).max(200).optional(),
  round: z.number().int().positive(),
});

export const workflowRunSchema = z.strictObject({
  id: z.string().uuid(),
  templateId: workflowTemplateIdSchema.optional(),
  name: z.string().trim().min(1).max(120),
  task: z.string().trim().min(1).max(262_144),
  cwd: z.string().trim().min(1).max(1_024).optional(),
  parentThreadId: z.string().min(1).max(240).optional(),
  status: workflowRunStatusSchema,
  currentStageIndex: z.number().int().min(0),
  taskBoardPermissions: z
    .record(z.string(), z.record(z.string(), harnessPermissionModeIdSchema))
    .optional(),
  reworkCount: z.number().int().min(0).default(0),
  lastReworkFeedback: workflowReworkFeedbackSchema.optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  completedAt: z.string().datetime().optional(),
  error: z.string().max(2_000).optional(),
  stages: z.array(workflowRunStageSchema).min(1).max(WORKFLOW_STAGE_LIMIT),
});

export const workflowRunStartParamsSchema = z
  .strictObject({
    templateId: workflowTemplateIdSchema.optional(),
    name: z.string().trim().min(1).max(120).optional(),
    task: z.string().trim().min(1).max(262_144),
    cwd: z.string().trim().min(1).max(1_024).optional(),
    parentThreadId: z.string().min(1).max(240).optional(),
    fromStage: z
      .union([z.number().int().min(1).max(WORKFLOW_STAGE_LIMIT), workflowStageIdSchema])
      .optional(),
    stages: z.array(workflowStageSchema).min(1).max(WORKFLOW_STAGE_LIMIT).optional(),
  })
  .superRefine((input, context) => {
    if (!input.templateId && (!input.stages || input.stages.length === 0)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Either templateId or stages is required",
        path: ["templateId"],
      });
    }
    if (input.stages) {
      validateStagesIntegrity(input.stages, context);
    }
  });

export const workflowRunActionParamsSchema = z.strictObject({
  runId: z.string().uuid(),
  action: z.enum(["approve", "reject", "retry", "cancel"]),
  feedback: z.string().trim().max(8_000).optional(),
  targetStageId: workflowStageIdSchema.optional(),
});

export const workflowSnapshotSchema = z.strictObject({
  templates: z.array(workflowTemplateSchema).max(WORKFLOW_TEMPLATE_LIMIT),
  runs: z.array(workflowRunSchema).max(WORKFLOW_RUN_LIMIT),
});

export type WorkflowStageTarget = z.infer<typeof workflowStageTargetSchema>;
export type WorkflowFallbackPolicy = z.infer<typeof workflowFallbackPolicySchema>;
export type WorkflowGateMode = z.infer<typeof workflowGateModeSchema>;
export type WorkflowStage = z.infer<typeof workflowStageSchema>;
export type WorkflowTemplate = z.infer<typeof workflowTemplateSchema>;
export type WorkflowTemplateDraft = z.infer<typeof workflowTemplateDraftSchema>;
export type WorkflowStageStatus = z.infer<typeof workflowStageStatusSchema>;
export type WorkflowRunStatus = z.infer<typeof workflowRunStatusSchema>;
export type WorkflowVerdict = z.infer<typeof workflowVerdictSchema>;
export type WorkflowStageAttempt = z.infer<typeof workflowStageAttemptSchema>;
export type WorkflowRunStage = z.infer<typeof workflowRunStageSchema>;
export type WorkflowReworkFeedback = z.infer<typeof workflowReworkFeedbackSchema>;
export type WorkflowRun = z.infer<typeof workflowRunSchema>;
export type WorkflowRunStartParams = z.infer<typeof workflowRunStartParamsSchema>;
export type WorkflowRunActionParams = z.infer<typeof workflowRunActionParamsSchema>;
export type WorkflowSnapshot = z.infer<typeof workflowSnapshotSchema>;

/** Create a built-in example template matching the Plan -> Implement -> Test -> Accept pipeline. */
export function defaultPlanImplementTestAcceptDraft(
  locale: "en" | "zh-CN" = "zh-CN",
): WorkflowTemplateDraft {
  const zh = locale === "zh-CN";
  return workflowTemplateDraftSchema.parse({
    id: "plan-implement-test-accept",
    name: zh ? "规划 → 实施 → 测试 → 验收" : "Plan → Implement → Test → Accept",
    description: zh
      ? "Codex 规划（人工确认）→ Cursor 实施（备选 WorkBuddy）→ WorkBuddy 测试（失败自动打回实施）→ Antigravity(Gemini) 验收"
      : "Codex plans (manual gate) → Cursor implements (fallback WorkBuddy) → WorkBuddy tests (auto-rework) → Antigravity (Gemini) accepts",
    stages: [
      {
        id: "plan",
        name: zh ? "规划" : "Plan",
        rolePrompt: zh
          ? "只读分析代码库并输出清晰的实施方案（涉及文件、关键设计、边界条件与测试计划），不要直接修改代码。"
          : "Inspect the codebase read-only and produce a clear implementation plan (affected files, key design, edge cases, and test plan) without editing files.",
        target: { harnessId: "codex" },
        fallbacks: [],
        fallbackOn: "quota_or_unavailable",
        gate: "manual",
        maxReworkRounds: 0,
      },
      {
        id: "implement",
        name: zh ? "实施" : "Implement",
        rolePrompt: zh
          ? "严格按照上一阶段的规划方案完成代码实现；若本次是测试或验收打回后的返工，请优先修复所有指出的缺陷并列出变更文件。"
          : "Implement the code strictly following the previous stage's plan. If this is a rework round after test or acceptance rejection, address every reported defect and summarize modified files.",
        target: { harnessId: "cursor-cli" },
        fallbacks: [{ harnessId: "workbuddy" }],
        fallbackOn: "quota_or_unavailable",
        gate: "auto",
        maxReworkRounds: 0,
      },
      {
        id: "test",
        name: zh ? "测试" : "Test",
        rolePrompt: zh
          ? "针对本轮改动编写或补充必要测试并运行验证，核对边界场景与回归风险；若有失败用例或未覆盖缺陷，请给出明确复现与修复建议并判定 REJECT。"
          : "Add or update tests for the changes, run verification, and check edge cases and regressions. Report exact failures and emit REJECT if any test or check fails.",
        target: { harnessId: "workbuddy" },
        fallbacks: [{ harnessId: "codex" }],
        fallbackOn: "quota_or_unavailable",
        gate: "auto",
        reworkTargetStageId: "implement",
        maxReworkRounds: 2,
      },
      {
        id: "accept",
        name: zh ? "验收" : "Accept",
        rolePrompt: zh
          ? "作为最终验收方，结合原始需求、实施方案、工作区改动与测试结果做独立审查，确认无遗漏需求或严重风险；若不通过，列出阻断项并判定 REJECT。"
          : "Perform final acceptance review against the original request, plan, workspace diff, and test results. If blocking issues remain, list them and emit REJECT.",
        target: { harnessId: "antigravity" },
        fallbacks: [{ harnessId: "codex" }],
        fallbackOn: "quota_or_unavailable",
        gate: "auto",
        reworkTargetStageId: "implement",
        maxReworkRounds: 1,
      },
    ],
  });
}
