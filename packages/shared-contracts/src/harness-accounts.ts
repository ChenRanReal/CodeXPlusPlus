import { z } from "zod";
import { harnessIdSchema } from "./ids.js";
import { accountBalanceSnapshotSchema, accountCreditsSnapshotSchema } from "./thread-usage.js";

export { accountBalanceSnapshotSchema, type AccountBalanceSnapshot } from "./thread-usage.js";

/** Non-monetary credits reported without a usage denominator. */
const accountCreditBalanceSchema = z
  .object({
    amount: z.number().finite().nonnegative(),
    /** Remaining positive amounts by confirmed expiration time, soonest first. */
    expirations: z
      .array(
        z
          .object({
            amount: z.number().finite().positive(),
            expiresAt: z.iso.datetime(),
          })
          .strict(),
      )
      .min(1)
      .max(256)
      .optional(),
    /** Provider page with per-pack expiry details, opened by the user. */
    expiryDetailsUrl: z
      .url({ protocol: /^https$/u })
      .max(2048)
      .optional(),
  })
  .strict();

const harnessAccountSnapshotObject = z
  .object({
    /** Optional ID from this Harness's own account directory. */
    directoryAccountId: z.string().min(1).max(128).optional(),
    email: z.string().trim().min(1).max(320).optional(),
    label: z.string().trim().min(1).max(256).optional(),
    plan: z.string().trim().min(1).max(128).optional(),
    credits: accountCreditsSnapshotSchema.optional(),
    creditBalance: accountCreditBalanceSchema.optional(),
    balance: accountBalanceSnapshotSchema.optional(),
  })
  .strict();

function requireReportedQuota<Shape extends z.ZodRawShape>(schema: z.ZodObject<Shape>) {
  return schema.refine(
    (value) => {
      const reported = value as { credits?: unknown; creditBalance?: unknown; balance?: unknown };
      return (
        reported.credits !== undefined ||
        reported.creditBalance !== undefined ||
        reported.balance !== undefined
      );
    },
    { message: "Account must report either credits or a balance" },
  );
}

/** Read-only telemetry for the Harness's current native authentication, never a login record. */
export const harnessAccountSnapshotSchema = requireReportedQuota(harnessAccountSnapshotObject);
export type HarnessAccountSnapshot = z.infer<typeof harnessAccountSnapshotSchema>;

const harnessAccountIdentityShape = {
  harnessId: harnessIdSchema,
  harnessName: z.string().trim().min(1).max(128),
};

export const harnessAccountSourceSchema = z.object(harnessAccountIdentityShape).strict();
export type HarnessAccountSource = z.infer<typeof harnessAccountSourceSchema>;

export const harnessAccountSourceListParamsSchema = z.object({}).strict();
export const harnessAccountSourceListResultSchema = z
  .object({ sources: z.array(harnessAccountSourceSchema).max(128) })
  .strict();
export type HarnessAccountSourceListResult = z.infer<typeof harnessAccountSourceListResultSchema>;

export const harnessAccountInspectParamsSchema = z
  .object({ harnessId: harnessIdSchema, refresh: z.boolean().optional() })
  .strict();
export type HarnessAccountInspectParams = z.infer<typeof harnessAccountInspectParamsSchema>;

export const harnessAccountInspectResultSchema = z
  .object({
    ...harnessAccountIdentityShape,
    account: harnessAccountSnapshotSchema.nullable(),
    /** Every Billing Source from one Harness; `account` remains the first for older clients. */
    accounts: z.array(harnessAccountSnapshotSchema).max(8).optional(),
  })
  .strict();
export type HarnessAccountInspectResult = z.infer<typeof harnessAccountInspectResultSchema>;

export const harnessAccountListParamsSchema = z
  .object({ refresh: z.boolean().optional() })
  .strict();
export type HarnessAccountListParams = z.infer<typeof harnessAccountListParamsSchema>;
export const harnessAccountListResultSchema = z
  .object({
    accounts: z
      .array(requireReportedQuota(harnessAccountSnapshotObject.extend(harnessAccountIdentityShape)))
      .max(128),
  })
  .strict();
export type HarnessAccountListResult = z.infer<typeof harnessAccountListResultSchema>;
