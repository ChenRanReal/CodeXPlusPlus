import {
  harnessAccountSnapshotSchema,
  type HarnessAccountSnapshot,
} from "@codexhost/shared-contracts";

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const nonnegative = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

function creditAmount(
  used: unknown,
  limit: unknown,
  unit: unknown,
): { used: number; limit: number; unit: string } | undefined {
  if (!nonnegative(used) || !nonnegative(limit)) return undefined;
  return {
    used,
    limit,
    unit: typeof unit === "string" && unit.trim() ? unit : "credits",
  };
}

function percentageFor(nativePercent: unknown, used: unknown, total: unknown): number | undefined {
  if (nonnegative(nativePercent)) return Math.min(100, nativePercent);
  if (nonnegative(used) && nonnegative(total) && total > 0) {
    return Math.min(100, (used / total) * 100);
  }
  return undefined;
}

function projectIdentity(account: Record<string, unknown>): {
  email?: string;
  label?: string;
} {
  const email =
    typeof account.email === "string" && account.email.trim() ? account.email.trim() : undefined;
  if (email) return { email };
  const name =
    typeof account.name === "string" && account.name.trim() ? account.name.trim() : undefined;
  if (!name) return {};
  return name.includes("@") && !name.includes(" ") ? { email: name } : { label: name };
}

export function projectQoderAccount(
  usage: unknown,
  identity: unknown,
): HarnessAccountSnapshot | null {
  const data = record(usage);
  const account = record(identity);
  const quota = record(data.userQuota);
  const addOn = record(data.addOnQuota);
  const shared = record(data.orgResourcePackage);
  const usedPercent = percentageFor(
    quota.percentage ?? data.totalUsagePercentage,
    quota.used,
    quota.total,
  );
  if (usedPercent === undefined) return null;

  const productUsage: Array<{
    product: string;
    usagePercent: number;
    used: number;
    limit: number;
    unit: string;
  }> = [];

  const addOnPercent = percentageFor(addOn.percentage, addOn.used, addOn.total);
  if (
    addOnPercent !== undefined &&
    nonnegative(addOn.used) &&
    nonnegative(addOn.total) &&
    addOn.total > 0
  ) {
    productUsage.push({
      product: "Add-on credits",
      usagePercent: addOnPercent,
      used: addOn.used,
      limit: addOn.total,
      unit: typeof addOn.unit === "string" && addOn.unit.trim() ? addOn.unit : "credits",
    });
  }

  if (
    shared.available === true &&
    nonnegative(shared.percentage) &&
    nonnegative(shared.used) &&
    nonnegative(shared.cap) &&
    shared.cap > 0
  ) {
    productUsage.push({
      product: "Shared resource credits",
      usagePercent: Math.min(100, shared.percentage),
      used: shared.used,
      limit: shared.cap,
      unit: typeof shared.unit === "string" && shared.unit.trim() ? shared.unit : "credits",
    });
  }

  const result = harnessAccountSnapshotSchema.safeParse({
    ...projectIdentity(account),
    ...(typeof account.subscriptionType === "string" && account.subscriptionType
      ? { plan: account.subscriptionType }
      : typeof data.userType === "string" && data.userType
        ? { plan: data.userType }
        : {}),
    credits: {
      usedPercent,
      periodType: "unknown",
      label: "Plan credits",
      ...(productUsage.length > 0 ? { productUsage } : {}),
      ...creditAmount(quota.used, quota.total, quota.unit),
    },
  });
  return result.success ? result.data : null;
}
