import { readFile } from "node:fs/promises";
import path from "node:path";

import type { HarnessAccountSnapshot } from "@codexhost/shared-contracts";

type CreditBalance = NonNullable<HarnessAccountSnapshot["creditBalance"]>;

const TRAE_CREDIT_USAGE_URL = "https://api.trae.cn/trae/api/v2/pay/ide_user_ent_usage";
export const TRAE_CREDIT_DETAILS_URL = "https://www.trae.cn/dashboard#usage";
const ENTITLEMENT_TIMEOUT_MS = 5_000;
const BALANCE_ROUNDING_TOLERANCE = 0.005001;
const MAX_EXPIRATIONS = 256;

/** Read an object field from an untrusted account response. */
function record(input: unknown): Record<string, unknown> | undefined {
  return input && typeof input === "object" && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : undefined;
}

/** Accept provider quantities expressed as non-negative decimal numbers or strings. */
function quantity(input: unknown): number | undefined {
  if (typeof input !== "number" && (typeof input !== "string" || !/^\d+(?:\.\d+)?$/u.test(input))) {
    return undefined;
  }
  const value = Number(input);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** Normalize an entitlement deadline supplied as an epoch or an ISO datetime with a zone. */
function expiryMs(input: unknown): number | undefined {
  const epoch = quantity(input);
  const date =
    epoch !== undefined
      ? new Date(epoch < 1e12 ? epoch * 1_000 : epoch)
      : typeof input === "string" && /T.*(?:Z|[+-]\d{2}:\d{2})$/u.test(input)
        ? new Date(input)
        : undefined;
  const time = date?.getTime();
  return time !== undefined && Number.isFinite(time) ? time : undefined;
}

/** Project the general TRAE CN credit balance and reconcile active packs before reporting expiry. */
function projectEntitlements(payload: unknown, now: number): CreditBalance | undefined {
  const reply = record(payload);
  if (!reply || (reply.code !== undefined && reply.code !== 0)) return undefined;
  const data = record(reply.data) ?? reply;
  const sources = data.balance_summary;
  const amount = quantity(data.total_balance);
  const usageSummary = record(data.usage_summary);
  const granted = quantity(usageSummary?.total_amount);
  const used = quantity(usageSummary?.consumed_amount);
  if (
    data.is_credits_billing !== true ||
    !Array.isArray(sources) ||
    sources.length !== 1 ||
    amount === undefined ||
    quantity(record(sources[0])?.total_balance) !== amount ||
    granted === undefined ||
    used === undefined ||
    Math.abs(Math.max(0, granted - used) - amount) > BALANCE_ROUNDING_TOLERANCE
  ) {
    return undefined;
  }

  const balance: CreditBalance = { amount, expiryDetailsUrl: TRAE_CREDIT_DETAILS_URL };
  const packs = data.user_entitlement_pack_list;
  if (!Array.isArray(packs)) return balance;
  const byDeadline = new Map<number, number>();
  let accountedFor = 0;
  for (const entry of packs) {
    const pack = record(entry);
    const base = record(pack?.entitlement_base_info);
    const capacity = quantity(record(base?.quota)?.credits_limit);
    if (!capacity) continue;
    if (base?.available_endpoint !== 0) return undefined;

    const deadline = expiryMs(pack?.expire_time);
    if (deadline !== undefined && deadline <= now) continue;
    const usage = record(pack?.usage);
    const consumed = usage && Object.keys(usage).length > 0 ? quantity(usage.credits_amount) : 0;
    if (consumed === undefined) return balance;
    const remaining = Math.max(0, capacity - consumed);
    accountedFor += remaining;
    if (remaining > 0 && deadline !== undefined) {
      byDeadline.set(deadline, (byDeadline.get(deadline) ?? 0) + remaining);
    }
  }
  if (
    byDeadline.size === 0 ||
    byDeadline.size > MAX_EXPIRATIONS ||
    Math.abs(accountedFor - amount) > BALANCE_ROUNDING_TOLERANCE
  ) {
    return balance;
  }
  return {
    ...balance,
    expirations: Array.from(byDeadline.entries())
      .sort(([left], [right]) => left - right)
      .map(([deadline, remaining]) => ({
        amount: Number(remaining.toPrecision(14)),
        expiresAt: new Date(deadline).toISOString(),
      })),
  };
}

/** Read entitlements using the selected personal CLI's existing CN access token. */
export async function readTraeEntitlementCredits(
  home: string,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<CreditBalance | undefined> {
  try {
    const input: unknown = JSON.parse(await readFile(path.join(home, "cli", "auth.json"), "utf8"));
    const auth = record(record(input)?.trae);
    const accessToken = auth?.access_token;
    if (
      auth?.region !== "CN" ||
      auth.credential_kind !== "cloud_ide_jwt" ||
      auth.login_method !== "trae_personal_browser" ||
      typeof accessToken !== "string" ||
      !/^[\w.-]+$/u.test(accessToken)
    ) {
      return undefined;
    }
    const reply = await fetcher(TRAE_CREDIT_USAGE_URL, {
      method: "POST",
      headers: {
        authorization: `Cloud-IDE-JWT ${accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ require_usage: true, full_data: true }),
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(ENTITLEMENT_TIMEOUT_MS)]),
    });
    return reply.ok ? projectEntitlements(await reply.json(), Date.now()) : undefined;
  } catch {
    return undefined;
  }
}
