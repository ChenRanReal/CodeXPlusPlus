import type { HarnessAccountSnapshot } from "@codexhost/shared-contracts";

import type { WorkBuddyBillingLogin } from "./accounts.js";

type CreditBalance = NonNullable<HarnessAccountSnapshot["creditBalance"]>;
type CreditExpirations = NonNullable<CreditBalance["expirations"]>;

const WORKBUDDY_CREDIT_TIMEOUT_MS = 8_500;
const RESOURCE_PAGE_SIZE = 100;
const MAX_RESOURCE_PAGES = 5;
const MAX_EXPIRATION_GROUPS = 256;
const RESOURCE_CREDIT_PRODUCT = "p_tcaca";
const BILLING_TIME = new Intl.DateTimeFormat("sv-SE", {
  dateStyle: "short",
  timeStyle: "medium",
  timeZone: "Asia/Shanghai",
});

/** Read object fields from a billing payload. */
function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Parse non-negative credit and count fields without coercing missing values to zero. */
function quantity(value: unknown): number | undefined {
  if (typeof value !== "number" && (typeof value !== "string" || !/^\d+(?:\.\d+)?$/u.test(value))) {
    return undefined;
  }
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 ? amount : undefined;
}

/** Convert WorkBuddy's epochs or China-local billing timestamps into an absolute time. */
function billingTimestamp(value: unknown): number | undefined {
  const epoch = quantity(value);
  const time =
    epoch !== undefined
      ? epoch < 1e12
        ? epoch * 1_000
        : epoch
      : typeof value === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/u.test(value)
        ? Date.parse(`${value.replace(" ", "T")}+08:00`)
        : typeof value === "string" && /T.*(?:Z|[+-]\d{2}:\d{2})$/u.test(value)
          ? Date.parse(value)
          : NaN;
  return Number.isFinite(time) && time > 0 && time < 253_402_300_800_000 ? time : undefined;
}

/** Call a read-only operation for the validated native personal billing account. */
async function readWorkBuddyBillingData(
  login: WorkBuddyBillingLogin,
  endpoint: "get-user-resource-summary" | "get-user-resource",
  body: Record<string, unknown>,
  signal: AbortSignal,
  fetcher: typeof fetch,
): Promise<Record<string, unknown> | undefined> {
  try {
    const response = await fetcher(`${login.origin}/billing/meter/${endpoint}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${login.token}`,
        "content-type": "application/json",
        accept: "application/json",
        "x-ide-type": "WorkBuddy",
        "x-ide-name": "WorkBuddy",
        "x-product": "WorkBuddy",
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal,
    });
    if (!response.ok) return undefined;
    const payload = record(await response.json());
    if (!payload || (payload.code !== undefined && payload.code !== 0)) return undefined;
    return record(payload.data) ?? payload;
  } catch {
    return undefined;
  }
}

/** Read all returned resource packs within the probe's time and pagination limits. */
async function readWorkBuddyResourcePacks(
  login: WorkBuddyBillingLogin,
  now: number,
  signal: AbortSignal,
  fetcher: typeof fetch,
): Promise<readonly unknown[] | undefined> {
  const entries: unknown[] = [];
  let expectedCount: number | undefined;
  for (let page = 1; page <= MAX_RESOURCE_PAGES; page++) {
    const body = {
      PageNumber: page,
      PageSize: RESOURCE_PAGE_SIZE,
      ProductCode: RESOURCE_CREDIT_PRODUCT,
      Status: [0, 3],
      PackageEndTimeRangeBegin: BILLING_TIME.format(now),
      PackageEndTimeRangeEnd: "2099-12-31 23:59:59",
    };
    const payload = await readWorkBuddyBillingData(
      login,
      "get-user-resource",
      body,
      signal,
      fetcher,
    );
    const response = record(payload?.Response);
    const data = record(response?.Data) ?? payload;
    const total = quantity(data?.TotalCount);
    const rows = data?.Accounts;
    if (
      response?.Error ||
      total === undefined ||
      !Number.isSafeInteger(total) ||
      total > RESOURCE_PAGE_SIZE * MAX_RESOURCE_PAGES ||
      (expectedCount !== undefined && total !== expectedCount) ||
      !Array.isArray(rows) ||
      rows.length !== Math.min(RESOURCE_PAGE_SIZE, total - entries.length)
    ) {
      return undefined;
    }
    entries.push(...rows);
    if (entries.length === total) return entries;
    expectedCount = total;
  }
  return undefined;
}

/** Group reconciled remaining points by pack validity or the monthly cycle's end. */
function projectWorkBuddyExpirations(
  rows: readonly unknown[],
  total: number,
  now: number,
): CreditExpirations | undefined {
  const byDeadline = new Map<number, number>();
  let accounted = 0;
  for (const row of rows) {
    const pack = record(row);
    if (!pack) return undefined;
    const monthly = quantity(pack.CapacityType) === 4;
    const cycle = quantity(pack.CycleCapacityRemainPrecise) ?? quantity(pack.CycleCapacityRemain);
    const remaining =
      cycle ??
      (monthly
        ? undefined
        : (quantity(pack.CapacityRemainPrecise) ?? quantity(pack.CapacityRemain)));
    if (remaining === undefined) return undefined;
    if (remaining === 0) continue;

    const cycleEnd = billingTimestamp(pack.CycleEndTime);
    const deadline = monthly
      ? cycleEnd
      : (billingTimestamp(pack.ExpiredTime) ?? cycleEnd ?? billingTimestamp(pack.DeductionEndTime));
    if (deadline === undefined) return undefined;
    if (deadline <= now) continue;
    accounted += remaining;
    byDeadline.set(deadline, (byDeadline.get(deadline) ?? 0) + remaining);
  }
  if (
    !byDeadline.size ||
    byDeadline.size > MAX_EXPIRATION_GROUPS ||
    Math.abs(accounted - total) > 0.000_001
  ) {
    return undefined;
  }
  return Array.from(byDeadline)
    .sort(([left], [right]) => left - right)
    .map(([time, amount]) => ({
      amount: Number(amount.toPrecision(14)),
      expiresAt: new Date(time).toISOString(),
    }));
}

/** Read the personal balance and enrich it with confirmed upcoming credit expirations. */
export async function readWorkBuddyCreditBalance(
  login: WorkBuddyBillingLogin,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<HarnessAccountSnapshot | null> {
  const budget = AbortSignal.any([signal, AbortSignal.timeout(WORKBUDDY_CREDIT_TIMEOUT_MS)]);
  const summary = await readWorkBuddyBillingData(
    login,
    "get-user-resource-summary",
    {},
    budget,
    fetcher,
  );
  const amount = quantity(summary?.TotalCredits);
  if (amount === undefined || signal.aborted) return null;
  const now = Date.now();
  const resources =
    amount > 0 ? await readWorkBuddyResourcePacks(login, now, budget, fetcher) : undefined;
  if (signal.aborted) return null;
  const expirations = resources ? projectWorkBuddyExpirations(resources, amount, now) : undefined;
  return {
    directoryAccountId: login.accountId,
    creditBalance: { amount, ...(expirations ? { expirations } : {}) },
  };
}
