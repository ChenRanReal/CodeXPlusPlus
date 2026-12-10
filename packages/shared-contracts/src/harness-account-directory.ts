import { z } from "zod";

import { harnessIdSchema } from "./ids.js";

export const HARNESS_ACCOUNT_DIRECTORY_LIST_METHOD = "codexhost/harness/account-directory/list";
export const HARNESS_ACCOUNT_DIRECTORY_ADD_METHOD = "codexhost/harness/account-directory/add";
export const HARNESS_ACCOUNT_DIRECTORY_SELECT_METHOD = "codexhost/harness/account-directory/select";
export const HARNESS_ACCOUNT_DIRECTORY_REMOVE_METHOD = "codexhost/harness/account-directory/remove";
export const HARNESS_ACCOUNT_DAILY_CHECKIN_METHOD =
  "codexhost/harness/account-directory/daily-checkin";

export const harnessDailyCheckinResultSchema = z
  .object({
    status: z.enum([
      "pending",
      "claimed",
      "alreadySigned",
      "ineligible",
      "unavailable",
      "unconfirmed",
      "busy",
      "retryScheduled",
      "rejected",
    ]),
    credits: z.number().finite().positive().optional(),
    nextAttemptAt: z.iso.datetime().optional(),
    /** Short provider reason, shown instead of the generic busy sentence. */
    detail: z.string().trim().min(1).max(40).optional(),
  })
  .strict();
export type HarnessDailyCheckinResult = z.infer<typeof harnessDailyCheckinResultSchema>;

export const harnessDailyCheckinParamsSchema = z
  .object({
    harnessId: harnessIdSchema,
    accountId: z.string().trim().min(1).max(80),
    enabled: z.boolean().optional(),
    claim: z.literal(true).optional(),
  })
  .strict()
  .refine((value) => (value.claim === true) !== (value.enabled !== undefined), {
    message: "Choose either enabled or claim",
  });
export type HarnessDailyCheckinParams = z.infer<typeof harnessDailyCheckinParamsSchema>;

export const harnessAccountDirectoryAddModeSchema = z.enum(["login", "apiKey"]);
export type HarnessAccountDirectoryAddMode = z.infer<typeof harnessAccountDirectoryAddModeSchema>;

export const harnessDirectoryAccountSchema = z
  .object({
    id: z.string().trim().min(1).max(80),
    label: z.string().trim().min(1).max(256),
    detail: z.string().trim().min(1).max(256).optional(),
    signedIn: z.boolean(),
    current: z.boolean(),
    removable: z.boolean().optional(),
    dailyCheckin: z
      .object({ enabled: z.boolean(), today: harnessDailyCheckinResultSchema.optional() })
      .strict()
      .optional(),
  })
  .strict();
export type HarnessDirectoryAccount = z.infer<typeof harnessDirectoryAccountSchema>;

const harnessAccountDirectoryGroupSchema = z
  .object({
    harnessId: harnessIdSchema,
    harnessName: z.string().trim().min(1).max(128),
    addMode: harnessAccountDirectoryAddModeSchema.optional(),
    accounts: z.array(harnessDirectoryAccountSchema).max(32),
  })
  .strict();
export type HarnessAccountDirectoryGroup = z.infer<typeof harnessAccountDirectoryGroupSchema>;

export const harnessAccountDirectoryListParamsSchema = z
  .object({ includeSuperseded: z.literal(true).optional() })
  .strict();
export const harnessAccountDirectoryListResultSchema = z
  .object({ groups: z.array(harnessAccountDirectoryGroupSchema).max(32) })
  .strict();
export type HarnessAccountDirectoryListResult = z.infer<
  typeof harnessAccountDirectoryListResultSchema
>;

export const harnessAccountDirectoryMutationParamsSchema = z
  .object({
    harnessId: harnessIdSchema,
    accountId: z.string().trim().min(1).max(80).optional(),
    label: z.string().trim().min(1).max(128).optional(),
    apiKey: z.string().trim().min(1).max(512).optional(),
  })
  .strict();
export type HarnessAccountDirectoryMutationParams = z.infer<
  typeof harnessAccountDirectoryMutationParamsSchema
>;
