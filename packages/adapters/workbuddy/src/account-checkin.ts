import type { DailyCheckinAttempt } from "@codexplus/harness-adapter/daily-checkin";

import type { WorkBuddyBillingLogin } from "./accounts.js";

interface ActivityReply {
  readonly http: number;
  readonly code?: number;
  readonly data?: Record<string, unknown>;
  readonly retryAfter: string | null;
}

/** Read the object fields of a WorkBuddy billing response. */
function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Use the same native personal billing login for status and the daily reward. */
async function activity(
  action: "checkin-activity-status" | "daily-checkin",
  login: WorkBuddyBillingLogin,
  signal: AbortSignal,
): Promise<ActivityReply | undefined> {
  try {
    const response = await fetch(`${login.origin}/v2/billing/meter/${action}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${login.token}`,
        "content-type": "application/json",
        accept: "application/json",
        "x-ide-type": "WorkBuddy",
        "x-ide-name": "WorkBuddy",
        "x-product": "WorkBuddy",
      },
      body: "{}",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    });
    const payload = record(await response.json().catch(() => undefined));
    const code = typeof payload?.code === "number" ? payload.code : undefined;
    const data = record(payload?.data);
    return {
      http: response.status,
      ...(code !== undefined ? { code } : {}),
      ...(data ? { data } : {}),
      retryAfter: response.headers.get("retry-after"),
    };
  } catch {
    return undefined;
  }
}

/** Accept activity data only if HTTP and the business status both succeeded. */
function activityData(reply: ActivityReply | undefined): Record<string, unknown> | undefined {
  return reply && reply.http >= 200 && reply.http < 300 && reply.code === 0
    ? reply.data
    : undefined;
}

/** Preserve the service's rate limit for the scheduler. */
function rateLimited(reply: ActivityReply): DailyCheckinAttempt {
  return { status: "busy", ...(reply.retryAfter ? { retryAfter: reply.retryAfter } : {}) };
}

/** Confirm a completed check-in with a read-only request. */
export async function workBuddyAccountCheckedIn(
  login: WorkBuddyBillingLogin,
  signal: AbortSignal,
): Promise<boolean> {
  const status = activityData(await activity("checkin-activity-status", login, signal));
  return status?.today_checked_in === true;
}

/** Claim only while the same native account remains eligible and opted in. */
export async function checkinWorkBuddyAccount(
  readLogin: () => WorkBuddyBillingLogin | undefined,
  signal: AbortSignal,
  mayClaim: (userId: string) => boolean,
): Promise<DailyCheckinAttempt> {
  const login = readLogin();
  if (!login || signal.aborted) return { status: "unavailable" };
  const beforeReply = await activity("checkin-activity-status", login, signal);
  if (beforeReply?.http === 429) return rateLimited(beforeReply);
  const before = activityData(beforeReply);
  if (before?.today_checked_in === true) return { status: "alreadySigned" };
  if (before?.active === false) return { status: "ineligible" };
  const current = readLogin();
  if (
    before?.active !== true ||
    before.today_checked_in !== false ||
    current?.userId !== login.userId ||
    current.token !== login.token ||
    current.origin !== login.origin ||
    signal.aborted ||
    !mayClaim(login.userId)
  ) {
    return { status: "unavailable" };
  }

  const claim = await activity("daily-checkin", login, signal);
  if (await workBuddyAccountCheckedIn(login, signal)) {
    const value = activityData(claim)?.credit;
    const credits =
      typeof value === "string" && /^\d+(?:\.\d+)?$/u.test(value) ? Number(value) : value;
    return typeof credits === "number" && Number.isFinite(credits) && credits > 0
      ? { status: "claimed", credits }
      : { status: "alreadySigned" };
  }
  // WorkBuddy uses 429 / 10001 for a claim that may already be processing.
  if (claim?.http === 429) {
    return claim.code === 10001 ? { status: "unconfirmed" } : rateLimited(claim);
  }
  if (claim && ((claim.http >= 400 && claim.http < 500) || (claim.code && claim.http < 300))) {
    return { status: "rejected" };
  }
  return { status: "unconfirmed" };
}
