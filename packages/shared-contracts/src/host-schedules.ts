import { z } from "zod";

import {
  harnessContextWindowOptionIdSchema,
  harnessModelRefIdSchema,
  harnessThinkingOptionIdSchema,
} from "./harness-models.js";
import { harnessPermissionModeIdSchema } from "./harness-permission-modes.js";
import { harnessPluginIdSchema } from "./harness-plugins.js";

export const HOST_SCHEDULES_LIST_METHOD = "codexhost/host-schedules/list";
export const HOST_SCHEDULES_SAVE_METHOD = "codexhost/host-schedules/save";
export const HOST_SCHEDULES_DELETE_METHOD = "codexhost/host-schedules/delete";
export const HOST_SCHEDULES_RUN_METHOD = "codexhost/host-schedules/run";

export const HOST_SCHEDULE_METHODS = Object.freeze([
  HOST_SCHEDULES_LIST_METHOD,
  HOST_SCHEDULES_SAVE_METHOD,
  HOST_SCHEDULES_DELETE_METHOD,
  HOST_SCHEDULES_RUN_METHOD,
] as const);

export function isHostScheduleMethod(method: string): boolean {
  return (HOST_SCHEDULE_METHODS as readonly string[]).includes(method);
}

const localDaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);

/** ISO weekdays: Monday is 1 and Sunday is 7. */
export const HOST_SCHEDULE_WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;
export const HOST_SCHEDULE_RUN_LIMIT = 20;
/** Maximum configurable retries after the initial scheduled attempt. */
export const HOST_SCHEDULE_MAX_RETRIES = 10;

export const hostScheduleRepeatSchema = z.enum(["daily", "weekdays", "weekly", "custom"]);
export const hostScheduleWeekdaySchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
  z.literal(6),
  z.literal(7),
]);

export const hostScheduleResultSchema = z.strictObject({
  status: z.enum(["started", "succeeded", "failed", "interrupted", "unknown"]),
  at: z.string().datetime(),
  threadId: z.string().min(1).max(200).optional(),
  turnId: z.string().min(1).max(200).optional(),
  /** Matches the original prompt when native history rebuilds the Host Turn ID. */
  promptDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/u)
    .optional(),
  error: z.string().max(2000).optional(),
  /** Identifies an automatic attempt and its local schedule date. */
  scheduledFor: localDaySchema.optional(),
  /** Zero for the initial attempt, one or more for retries. */
  retry: z.number().int().min(0).max(HOST_SCHEDULE_MAX_RETRIES).optional(),
  /** Next time to check this attempt or retry a confirmed start failure. */
  checkAt: z.string().datetime().optional(),
  /** Automatic replay was stopped for this execution, even if monitoring continues. */
  retrySuppressed: z.literal(true).optional(),
});

export const hostScheduleTaskSchema = z.strictObject({
  id: z.string().uuid(),
  name: z.string().trim().min(1).max(80),
  prompt: z.string().trim().min(1).max(20_000),
  harnessId: harnessPluginIdSchema,
  modelId: harnessModelRefIdSchema,
  thinkingOptionId: harnessThinkingOptionIdSchema.optional(),
  contextWindowOptionId: harnessContextWindowOptionIdSchema.optional(),
  permissionModeId: harnessPermissionModeIdSchema.optional(),
  cwd: z.string().trim().min(1).max(1024),
  hour: z.number().int().min(0).max(23),
  minute: z.number().int().min(0).max(59),
  /** Missing values from older task files mean every day. */
  repeat: hostScheduleRepeatSchema.default("daily"),
  weekdays: z.array(hostScheduleWeekdaySchema).max(7).default([]),
  enabled: z.boolean(),
  /** Legacy tasks and drafts without a limit default to no retries. */
  maxRetries: z.number().int().min(0).max(HOST_SCHEDULE_MAX_RETRIES).optional(),
  lastRunOn: localDaySchema.optional(),
  lastResult: hostScheduleResultSchema.optional(),
  runs: z.array(hostScheduleResultSchema).max(HOST_SCHEDULE_RUN_LIMIT).default([]),
});

export const hostScheduleDraftSchema = hostScheduleTaskSchema
  .omit({ lastRunOn: true, lastResult: true, runs: true })
  .extend({ id: z.string().uuid().optional() });

export type HostScheduleRepeat = z.infer<typeof hostScheduleRepeatSchema>;

/** Weekdays that can fire this task. Daily uses every day; weekdays are Monday through Friday. */
export function hostScheduleActiveWeekdays(
  repeat: HostScheduleRepeat,
  weekdays: readonly number[],
): readonly number[] {
  if (repeat === "daily") return HOST_SCHEDULE_WEEKDAYS;
  if (repeat === "weekdays") return [1, 2, 3, 4, 5];
  return [...new Set(weekdays)].sort((left, right) => left - right);
}

export const hostScheduleListSchema = z.strictObject({
  tasks: z.array(hostScheduleTaskSchema).max(32),
});

export const hostScheduleIdSchema = z.strictObject({
  id: z.string().uuid(),
});

export type HostScheduleTask = z.infer<typeof hostScheduleTaskSchema>;
export type HostScheduleDraft = z.infer<typeof hostScheduleDraftSchema>;
export type HostScheduleResult = z.infer<typeof hostScheduleResultSchema>;
export type HostScheduleList = z.infer<typeof hostScheduleListSchema>;
