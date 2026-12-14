import {
  harnessIdSchema,
  type AccountCreditsSnapshot,
  type HarnessAccountDirectoryListResult,
  type HarnessAccountListResult,
  type HarnessAccountSnapshot,
} from "@codexplus/shared-contracts";

import { applyRendererPopoverChrome } from "../renderer-usage-control.js";
import type { RendererCodexAccountClient } from "./accounts-page.js";
import type { RendererSettingsLocale } from "./localization.js";

export const ACCOUNT_AUTO_SWITCH_STORAGE_KEY = "codexplus.accountAutoSwitch.v1";
export const ACCOUNT_AUTO_SWITCH_CHANGED_EVENT = "codexplus:account-auto-switch-changed";
export const ACCOUNT_AUTO_SWITCH_APPLIED_EVENT = "codexplus:account-auto-switch-applied";

export interface AccountAutoSwitchRule {
  readonly id: string;
  readonly sourceAgent: string;
  readonly targetAgent: string;
  /** Empty / undefined / "auto" selects the best available signed-in account (or current account). */
  readonly targetAccountId?: string;
}

export interface AccountAutoSwitchConfig {
  readonly enabled: boolean;
  readonly sameHarnessFirst: boolean;
  readonly rules: readonly AccountAutoSwitchRule[];
}

export const DEFAULT_ACCOUNT_AUTO_SWITCH_CONFIG: AccountAutoSwitchConfig = Object.freeze({
  enabled: false,
  sameHarnessFirst: true,
  rules: Object.freeze([]),
});

function storageFrom(ownerWindow?: Window): Storage | null {
  try {
    return (ownerWindow ?? window).localStorage ?? null;
  } catch {
    return null;
  }
}

export function readAccountAutoSwitchConfig(
  storage: Pick<Storage, "getItem"> | null = storageFrom(),
): AccountAutoSwitchConfig {
  if (!storage) return DEFAULT_ACCOUNT_AUTO_SWITCH_CONFIG;
  try {
    const raw = storage.getItem(ACCOUNT_AUTO_SWITCH_STORAGE_KEY);
    if (!raw) return DEFAULT_ACCOUNT_AUTO_SWITCH_CONFIG;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return DEFAULT_ACCOUNT_AUTO_SWITCH_CONFIG;
    const record = parsed as Record<string, unknown>;
    const enabled = record.enabled === true;
    const sameHarnessFirst = record.sameHarnessFirst !== false;
    const rules: AccountAutoSwitchRule[] = Array.isArray(record.rules)
      ? record.rules.flatMap((entry): AccountAutoSwitchRule[] => {
          if (!entry || typeof entry !== "object") return [];
          const row = entry as Record<string, unknown>;
          const id = typeof row.id === "string" && row.id.trim() ? row.id.trim() : "";
          const sourceAgent =
            typeof row.sourceAgent === "string" && row.sourceAgent.trim()
              ? row.sourceAgent.trim()
              : "";
          const targetAgent =
            typeof row.targetAgent === "string" && row.targetAgent.trim()
              ? row.targetAgent.trim()
              : "";
          if (!id || !sourceAgent || !targetAgent) return [];
          const targetAccountId =
            typeof row.targetAccountId === "string" && row.targetAccountId.trim()
              ? row.targetAccountId.trim()
              : undefined;
          return [
            {
              id,
              sourceAgent,
              targetAgent,
              ...(targetAccountId && targetAccountId !== "auto" ? { targetAccountId } : {}),
            },
          ];
        })
      : [];
    return { enabled, sameHarnessFirst, rules };
  } catch {
    return DEFAULT_ACCOUNT_AUTO_SWITCH_CONFIG;
  }
}

export function writeAccountAutoSwitchConfig(
  config: AccountAutoSwitchConfig,
  storage: Pick<Storage, "setItem"> | null = storageFrom(),
  ownerWindow?: Window,
): void {
  if (storage) {
    try {
      storage.setItem(ACCOUNT_AUTO_SWITCH_STORAGE_KEY, JSON.stringify(config));
    } catch {
      /* Ignore quota/private-mode storage errors. */
    }
  }
  const targetWindow = ownerWindow ?? (typeof window !== "undefined" ? window : undefined);
  try {
    targetWindow?.dispatchEvent(
      new CustomEvent(ACCOUNT_AUTO_SWITCH_CHANGED_EVENT, { detail: config }),
    );
  } catch {
    /* Non-DOM test environments may omit CustomEvent. */
  }
}

interface NormalizedQuotaWindow {
  readonly usedPercent: number;
  readonly resetsAt?: string;
  readonly limit?: number;
  readonly scopeText?: string;
}

function normalizeWindows(credits: AccountCreditsSnapshot): NormalizedQuotaWindow[] {
  const scopeTextOf = (scope?: AccountCreditsSnapshot["scope"], label?: string): string =>
    `${scope?.id ?? ""} ${scope?.label ?? ""} ${label ?? ""}`.toLowerCase();

  const windows: NormalizedQuotaWindow[] = [
    {
      usedPercent: credits.usedPercent,
      ...(credits.resetsAt ? { resetsAt: credits.resetsAt } : {}),
      ...(credits.limit !== undefined ? { limit: credits.limit } : {}),
      ...(credits.scope ? { scopeText: scopeTextOf(credits.scope, credits.label) } : {}),
    },
  ];
  for (const product of credits.productUsage ?? []) {
    windows.push({
      usedPercent: product.usagePercent,
      ...(product.resetsAt ? { resetsAt: product.resetsAt } : {}),
      ...(product.limit !== undefined ? { limit: product.limit } : {}),
      ...(product.scope ? { scopeText: scopeTextOf(product.scope, product.product) } : {}),
    });
  }
  return windows;
}

function windowExhausted(window: NormalizedQuotaWindow, nowMs: number): boolean {
  if (window.usedPercent < 100) return false;
  if (!window.resetsAt) return true;
  const resetMs = Date.parse(window.resetsAt);
  // If reset time has already passed, the quota is awaiting refresh rather than confirmed exhausted.
  return Number.isNaN(resetMs) || resetMs > nowMs;
}

function modelFamilySegment(modelId: string | null | undefined): string | null {
  if (!modelId) return null;
  const trimmed = modelId.trim().toLowerCase();
  if (!trimmed) return null;
  const withoutProvider = trimmed.includes("/") ? trimmed.slice(trimmed.indexOf("/") + 1) : trimmed;
  const match = withoutProvider.match(/^[a-z0-9]+/u);
  return match?.[0] ?? null;
}

/**
 * Returns true when the active quota window(s) for this account have reached 100% used
 * (excluding zero-cap placeholder buckets like Qoder's 0/0 Plan credits when Add-on credits exist,
 * and excluding windows whose reset time has already passed).
 */
export function isAccountCreditsExhausted(
  credits: AccountCreditsSnapshot | null | undefined,
  activeModelId?: string | null,
  nowMs = Date.now(),
): boolean {
  if (!credits) return false;
  const all = normalizeWindows(credits);
  const meaningful = all.filter((window) => window.limit === undefined || window.limit > 0);
  if (meaningful.length === 0) return false;

  const scoped = meaningful.filter(
    (window): window is NormalizedQuotaWindow & { scopeText: string } => Boolean(window.scopeText),
  );
  if (scoped.length > 0 && scoped.length === meaningful.length) {
    const family = modelFamilySegment(activeModelId);
    if (family) {
      const matching = scoped.filter((window) => window.scopeText.includes(family));
      if (matching.length > 0) {
        return matching.some((window) => windowExhausted(window, nowMs));
      }
    }
    // Without an active model hint, require every distinct scope group to be exhausted.
    const byScope = new Map<string, NormalizedQuotaWindow[]>();
    for (const window of scoped) {
      const key = window.scopeText;
      const group = byScope.get(key) ?? [];
      group.push(window);
      byScope.set(key, group);
    }
    return [...byScope.values()].every((group) =>
      group.some((window) => windowExhausted(window, nowMs)),
    );
  }

  return meaningful.some((window) => windowExhausted(window, nowMs));
}

/** Returns remaining percentage (0..100) of the tightest meaningful window, or null if unknown. */
export function remainingQuotaScore(
  snapshot: Pick<HarnessAccountSnapshot, "credits" | "balance"> | null | undefined,
  activeModelId?: string | null,
  nowMs = Date.now(),
): number | null {
  if (!snapshot) return null;
  if (snapshot.credits) {
    if (isAccountCreditsExhausted(snapshot.credits, activeModelId, nowMs)) return 0;
    const all = normalizeWindows(snapshot.credits);
    const meaningful = all.filter((window) => window.limit === undefined || window.limit > 0);
    if (meaningful.length === 0) return null;
    const family = modelFamilySegment(activeModelId);
    const scoped = family ? meaningful.filter((window) => window.scopeText?.includes(family)) : [];
    const candidates = scoped.length > 0 ? scoped : meaningful;
    const maxUsed = candidates.reduce((best, win) => Math.max(best, win.usedPercent), 0);
    return Math.min(100, Math.max(0, 100 - maxUsed));
  }
  if (snapshot.balance) {
    return snapshot.balance.amount > 0 ? 100 : 0;
  }
  return null;
}

export function earliestResetTimestamp(
  snapshots: readonly (Pick<HarnessAccountSnapshot, "credits"> | null | undefined)[],
  nowMs = Date.now(),
): string | null {
  let bestMs = Number.POSITIVE_INFINITY;
  let bestIso: string | null = null;
  for (const snapshot of snapshots) {
    if (!snapshot?.credits) continue;
    for (const win of normalizeWindows(snapshot.credits)) {
      if (!win.resetsAt) continue;
      const ms = Date.parse(win.resetsAt);
      if (!Number.isNaN(ms) && ms > nowMs && ms < bestMs) {
        bestMs = ms;
        bestIso = win.resetsAt;
      }
    }
  }
  return bestIso;
}

export type AutoSwitchOutcome =
  | { readonly status: "noop" }
  | {
      readonly status: "switched";
      readonly kind: "same-harness" | "cross-agent";
      readonly sourceAgent: string;
      readonly targetAgent: string;
      readonly targetAccountId?: string;
      readonly targetAccountLabel?: string;
      readonly switchedActiveComposer: boolean;
    }
  | {
      readonly status: "all-exhausted";
      readonly sourceAgent: string;
      readonly earliestResetAt: string | null;
    };

export interface ExecuteAccountAutoSwitchInput {
  readonly sourceAgent: string;
  readonly credits: AccountCreditsSnapshot | null | undefined;
  readonly activeModelId?: string | null;
  readonly config: AccountAutoSwitchConfig;
  readonly client: Partial<RendererCodexAccountClient>;
  readonly switchComposerAgent?: (targetAgent: string) => Promise<boolean>;
  readonly cooldownKeys?: Set<string>;
  readonly nowMs?: number;
}

function matchSnapshotForDirectoryAccount(
  label: string,
  detail: string | undefined,
  snapshots: readonly HarnessAccountSnapshot[],
): HarnessAccountSnapshot | undefined {
  const normalizedLabel = label.trim().toLowerCase();
  const normalizedDetail = detail?.trim().toLowerCase() ?? "";
  return snapshots.find((snap) => {
    const email = snap.email?.trim().toLowerCase();
    const snapLabel = snap.label?.trim().toLowerCase();
    return (
      (email && (email === normalizedLabel || normalizedDetail.includes(email))) ||
      (snapLabel && snapLabel === normalizedLabel)
    );
  });
}

async function readSnapshotsForHarness(
  client: Partial<RendererCodexAccountClient>,
  harnessId: string,
): Promise<readonly HarnessAccountSnapshot[]> {
  if (harnessId === "codex") return [];
  try {
    if (client.inspectHarnessAccount) {
      const result = await client.inspectHarnessAccount({
        harnessId: harnessIdSchema.parse(harnessId),
        refresh: false,
      });
      return result.accounts ?? (result.account ? [result.account] : []);
    }
    if (client.listHarnessAccounts) {
      const list: HarnessAccountListResult = await client.listHarnessAccounts();
      return list.accounts.filter((entry) => entry.harnessId === harnessId);
    }
  } catch {
    /* Best-effort telemetry lookup. */
  }
  return [];
}

/**
 * Evaluates configured auto-switch rules when the active account's quota is exhausted,
 * rotating to another signed-in account in the same Harness or switching to a configured
 * target Agent (and optional specific account).
 */
export async function executeAccountAutoSwitch(
  input: ExecuteAccountAutoSwitchInput,
): Promise<AutoSwitchOutcome> {
  const nowMs = input.nowMs ?? Date.now();
  if (!input.config.enabled) return { status: "noop" };
  if (!isAccountCreditsExhausted(input.credits, input.activeModelId, nowMs)) {
    return { status: "noop" };
  }

  let directoryGroups: HarnessAccountDirectoryListResult["groups"] = [];
  if (input.client.listHarnessAccountDirectory) {
    try {
      directoryGroups = (await input.client.listHarnessAccountDirectory()).groups;
    } catch {
      directoryGroups = [];
    }
  }

  const groupFor = (agent: string) => directoryGroups.find((group) => group.harnessId === agent);
  const snapshotsCache = new Map<string, readonly HarnessAccountSnapshot[]>();
  const snapshotsFor = async (agent: string): Promise<readonly HarnessAccountSnapshot[]> => {
    const cached = snapshotsCache.get(agent);
    if (cached) return cached;
    const loaded = await readSnapshotsForHarness(input.client, agent);
    snapshotsCache.set(agent, loaded);
    return loaded;
  };

  const cooldown = input.cooldownKeys ?? new Set<string>();
  const initialCredits = input.credits;
  const seenSnapshots: Array<Pick<HarnessAccountSnapshot, "credits"> | null | undefined> =
    initialCredits ? [{ credits: initialCredits }] : [];

  // Build ordered candidate targets:
  // 1) If sameHarnessFirst is enabled (and sourceAgent has a multi-account directory), try
  //    rotating to another signed-in account in the SAME Harness with remaining quota > 0.
  // 2) Then evaluate explicit rules matching sourceAgent in configured order.
  const trySelectSameHarnessAccount = async (
    preferredAccountId?: string,
  ): Promise<AutoSwitchOutcome | null> => {
    const group = groupFor(input.sourceAgent);
    if (!group || !input.client.selectHarnessDirectoryAccount) return null;
    const signedInOthers = group.accounts.filter((account) => account.signedIn && !account.current);
    if (signedInOthers.length === 0) return null;

    const snapshots = await snapshotsFor(input.sourceAgent);
    seenSnapshots.push(...snapshots);

    const scored = signedInOthers
      .map((account) => {
        const snap = matchSnapshotForDirectoryAccount(account.label, account.detail, snapshots);
        const score = remainingQuotaScore(snap, input.activeModelId, nowMs);
        return { account, score };
      })
      .filter(({ account, score }) => {
        if (preferredAccountId && account.id !== preferredAccountId) return false;
        if (cooldown.has(`${input.sourceAgent}:${account.id}`)) return false;
        // Skip accounts confirmed to be at 0% remaining; allow accounts whose quota is unknown.
        return score === null || score > 0;
      })
      .sort((left, right) => (right.score ?? 50) - (left.score ?? 50));

    const chosen = scored[0]?.account;
    if (!chosen) return null;

    cooldown.add(`${input.sourceAgent}:${chosen.id}`);
    await input.client.selectHarnessDirectoryAccount({
      harnessId: harnessIdSchema.parse(input.sourceAgent),
      accountId: chosen.id,
    });
    return {
      status: "switched",
      kind: "same-harness",
      sourceAgent: input.sourceAgent,
      targetAgent: input.sourceAgent,
      targetAccountId: chosen.id,
      targetAccountLabel: chosen.label,
      switchedActiveComposer: true,
    };
  };

  if (input.config.sameHarnessFirst && input.sourceAgent !== "codex") {
    const rotated = await trySelectSameHarnessAccount();
    if (rotated) return rotated;
  }

  const matchingRules = input.config.rules.filter((rule) => rule.sourceAgent === input.sourceAgent);
  for (const rule of matchingRules) {
    if (rule.targetAgent === input.sourceAgent) {
      const rotated = await trySelectSameHarnessAccount(rule.targetAccountId);
      if (rotated) return rotated;
      continue;
    }

    const targetGroup = groupFor(rule.targetAgent);
    let chosenAccountId: string | undefined;
    let chosenAccountLabel: string | undefined;

    if (targetGroup) {
      const signedInAccounts = targetGroup.accounts.filter((account) => account.signedIn);
      if (signedInAccounts.length === 0) continue;
      const targetSnapshots = await snapshotsFor(rule.targetAgent);
      seenSnapshots.push(...targetSnapshots);

      if (rule.targetAccountId) {
        const specific = signedInAccounts.find((account) => account.id === rule.targetAccountId);
        if (!specific) continue;
        const snap = matchSnapshotForDirectoryAccount(
          specific.label,
          specific.detail,
          targetSnapshots,
        );
        const score = remainingQuotaScore(snap, undefined, nowMs);
        if (score === 0) continue;
        chosenAccountId = specific.id;
        chosenAccountLabel = specific.label;
      } else {
        const candidates = signedInAccounts
          .map((account) => {
            const snap = matchSnapshotForDirectoryAccount(
              account.label,
              account.detail,
              targetSnapshots,
            );
            const score = remainingQuotaScore(snap, undefined, nowMs);
            return { account, score };
          })
          .filter(({ score }) => score === null || score > 0)
          .sort((left, right) => {
            const scoreDiff = (right.score ?? 50) - (left.score ?? 50);
            if (scoreDiff !== 0) return scoreDiff;
            return Number(right.account.current) - Number(left.account.current);
          });
        const best = candidates[0]?.account;
        if (!best) continue;
        chosenAccountId = best.id;
        chosenAccountLabel = best.label;
      }
    } else if (rule.targetAgent !== "codex") {
      const targetSnapshots = await snapshotsFor(rule.targetAgent);
      seenSnapshots.push(...targetSnapshots);
      if (
        targetSnapshots.length > 0 &&
        targetSnapshots.every((snap) => remainingQuotaScore(snap, undefined, nowMs) === 0)
      ) {
        continue;
      }
    }

    const cooldownKey = `${rule.targetAgent}:${chosenAccountId ?? "current"}`;
    if (cooldown.has(cooldownKey)) continue;
    cooldown.add(cooldownKey);

    if (
      chosenAccountId &&
      targetGroup &&
      input.client.selectHarnessDirectoryAccount &&
      !targetGroup.accounts.find((account) => account.id === chosenAccountId)?.current
    ) {
      await input.client.selectHarnessDirectoryAccount({
        harnessId: harnessIdSchema.parse(rule.targetAgent),
        accountId: chosenAccountId,
      });
    }

    const switchedComposer = input.switchComposerAgent
      ? await input.switchComposerAgent(rule.targetAgent)
      : false;

    return {
      status: "switched",
      kind: "cross-agent",
      sourceAgent: input.sourceAgent,
      targetAgent: rule.targetAgent,
      ...(chosenAccountId ? { targetAccountId: chosenAccountId } : {}),
      ...(chosenAccountLabel ? { targetAccountLabel: chosenAccountLabel } : {}),
      switchedActiveComposer: switchedComposer,
    };
  }

  const hasAnyConfiguredPath =
    (input.config.sameHarnessFirst &&
      (groupFor(input.sourceAgent)?.accounts.filter((a) => a.signedIn).length ?? 0) > 1) ||
    matchingRules.length > 0;
  if (!hasAnyConfiguredPath) return { status: "noop" };

  return {
    status: "all-exhausted",
    sourceAgent: input.sourceAgent,
    earliestResetAt: earliestResetTimestamp(seenSnapshots, nowMs),
  };
}

const TOAST_ATTRIBUTE = "data-codexplus-auto-switch-toast";

export function showAccountAutoSwitchNotice(
  ownerDocument: Document,
  message: string,
  locale: RendererSettingsLocale = "zh-CN",
): void {
  if (!ownerDocument.body) return;
  for (const existing of ownerDocument.querySelectorAll(`[${TOAST_ATTRIBUTE}]`)) {
    existing.remove();
  }
  const toast = ownerDocument.createElement("div");
  toast.setAttribute(TOAST_ATTRIBUTE, "1");
  toast.setAttribute("role", "status");
  toast.setAttribute("aria-live", "polite");
  applyRendererPopoverChrome(toast);
  toast.style.position = "fixed";
  toast.style.right = "18px";
  toast.style.bottom = "18px";
  toast.style.zIndex = "2147483641";
  toast.style.maxWidth = "min(400px, calc(100vw - 36px))";
  toast.style.padding = "11px 14px";
  toast.style.fontSize = "12.5px";
  toast.style.lineHeight = "1.45";
  toast.style.display = "flex";
  toast.style.alignItems = "center";
  toast.style.gap = "10px";

  const text = ownerDocument.createElement("span");
  text.textContent = message;
  text.style.flex = "1 1 auto";

  const close = ownerDocument.createElement("button");
  close.type = "button";
  close.textContent = locale === "zh-CN" ? "关闭" : "Dismiss";
  close.style.flex = "none";
  close.style.padding = "3px 8px";
  close.style.fontSize = "11px";
  close.style.borderRadius = "6px";
  close.style.border = "1px solid color-mix(in srgb, currentColor 18%, transparent)";
  close.style.background = "transparent";
  close.style.color = "inherit";
  close.style.cursor = "pointer";
  close.addEventListener("click", () => toast.remove());

  toast.append(text, close);
  ownerDocument.body.append(toast);

  const view = ownerDocument.defaultView;
  view?.setTimeout(() => {
    if (toast.isConnected) toast.remove();
  }, 8_000);
}
