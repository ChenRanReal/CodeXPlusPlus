import { z } from "zod";

import { harnessIdSchema } from "./ids.js";

export const HARNESS_ACCOUNT_DIRECTORY_LIST_METHOD = "codexhost/harness/account-directory/list";
export const HARNESS_ACCOUNT_DIRECTORY_ADD_METHOD = "codexhost/harness/account-directory/add";
export const HARNESS_ACCOUNT_DIRECTORY_SELECT_METHOD = "codexhost/harness/account-directory/select";
export const HARNESS_ACCOUNT_DIRECTORY_REMOVE_METHOD = "codexhost/harness/account-directory/remove";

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

export const harnessAccountDirectoryListParamsSchema = z.object({}).strict();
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
