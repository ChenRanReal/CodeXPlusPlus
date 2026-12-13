/**
 * Deterministic quota-pace advice.
 *
 * Inspired by flyhero/antumi's windowPace / agentAdvice idea, implemented here without
 * account switching or reset-card recovery. Advice is only about waiting, slowing down,
 * or spending unused quota before it resets.
 */

export type QuotaPace = "exhausted" | "over" | "under" | "even" | "early";

/** One usage window with a known length and reset time. */
export interface QuotaPaceWindow {
  /** Short label shown in advice, e.g. "5h" or "weekly". */
  label: string;
  usedPercent: number;
  /** Epoch milliseconds when this window resets. */
  resetsAt: number;
  /** Length of the window in minutes (used to judge elapsed share). */
  windowMinutes: number;
}

export interface WindowPace {
  window: QuotaPaceWindow;
  pace: QuotaPace;
  /** Projected used% at reset at the rate so far; null while early. */
  projected: number | null;
  /** When it would hit 100% at the rate so far; null unless over. */
  runsOutAt: number | null;
  /** Unused percent left at reset; null unless under. */
  wastePercent: number | null;
}

export type QuotaAdviceKind = "wait-reset" | "slow-down" | "use-more";

export interface QuotaAdvice {
  kind: QuotaAdviceKind;
  window: QuotaPaceWindow;
  at: number | null;
  percent: number | null;
}

/** Below this share of the window gone, a busy hour looks like a runaway rate. */
const MIN_ELAPSED = 0.1;
/** Over only with margin: a projection just past the cap is noise. */
const OVER_PROJECTED = 110;
/** Under only near the reset, with too little time left to catch up unnoticed. */
const UNDER_REMAINING = 0.25;
const UNDER_WASTE = 25;
/** Session-like windows shorter than this are treated as short caps. */
const SHORT_WINDOW_MINUTES = 6 * 60;

function isShortWindow(window: QuotaPaceWindow): boolean {
  return window.windowMinutes > 0 && window.windowMinutes <= SHORT_WINDOW_MINUTES;
}

/**
 * How a window is being spent against its clock. Returns null when there is no
 * future reset to measure against.
 */
export function windowPace(window: QuotaPaceWindow, now: number): WindowPace | null {
  if (!Number.isFinite(window.resetsAt) || window.resetsAt <= now) return null;
  if (!Number.isFinite(window.windowMinutes) || window.windowMinutes <= 0) return null;
  const length = window.windowMinutes * 60_000;
  const remaining = window.resetsAt - now;
  const elapsed = length - remaining;
  const base: Omit<WindowPace, "pace"> = {
    window,
    projected: null,
    runsOutAt: null,
    wastePercent: null,
  };
  if (window.usedPercent >= 100) return { ...base, pace: "exhausted" };
  if (elapsed < length * MIN_ELAPSED) return { ...base, pace: "early" };
  const rate = window.usedPercent / elapsed;
  const projected = window.usedPercent + rate * remaining;
  if (projected >= OVER_PROJECTED) {
    return {
      ...base,
      pace: "over",
      projected,
      runsOutAt: now + (100 - window.usedPercent) / rate,
    };
  }
  const waste = 100 - projected;
  if (remaining <= length * UNDER_REMAINING && waste >= UNDER_WASTE) {
    return { ...base, pace: "under", projected, wastePercent: waste };
  }
  return { ...base, pace: "even", projected };
}

/**
 * What is worth telling the user about spending this quota, most pressing first.
 * Never suggests switching accounts or burning a reset card.
 */
export function quotaAdvice(windows: readonly QuotaPaceWindow[], now: number): QuotaAdvice[] {
  const paces = windows
    .map((window) => windowPace(window, now))
    .filter((pace): pace is WindowPace => pace !== null);
  const out: QuotaAdvice[] = [];
  const short = paces.find(
    (pace) => isShortWindow(pace.window) && (pace.pace === "exhausted" || pace.pace === "over"),
  );
  if (short) {
    out.push({
      kind: "wait-reset",
      window: short.window,
      at: short.window.resetsAt,
      percent: short.window.usedPercent,
    });
  }
  const over = paces
    .filter((pace) => !isShortWindow(pace.window) && pace.pace === "over")
    .sort((a, b) => (a.runsOutAt ?? 0) - (b.runsOutAt ?? 0))[0];
  if (over) {
    out.push({
      kind: "slow-down",
      window: over.window,
      at: over.runsOutAt,
      percent: over.projected,
    });
  }
  const under = paces
    .filter((pace) => !isShortWindow(pace.window) && pace.pace === "under")
    .sort((a, b) => (b.wastePercent ?? 0) - (a.wastePercent ?? 0))[0];
  if (under && !short) {
    out.push({
      kind: "use-more",
      window: under.window,
      at: under.window.resetsAt,
      percent: under.wastePercent,
    });
  }
  return out;
}

/** One-line Chinese or English summary for CLI / UI chips. */
export function formatQuotaAdvice(advice: QuotaAdvice, locale: "zh-CN" | "en" = "zh-CN"): string {
  const label = advice.window.label;
  const when =
    advice.at === null
      ? ""
      : locale === "zh-CN"
        ? `（约 ${new Date(advice.at).toLocaleString()}）`
        : ` (around ${new Date(advice.at).toISOString()})`;
  if (locale === "zh-CN") {
    if (advice.kind === "wait-reset")
      return `${label} 已偏紧（${Math.round(advice.percent ?? advice.window.usedPercent)}%），建议等到额度恢复${when}`;
    if (advice.kind === "slow-down") return `${label} 按当前节奏会提前用尽，建议放慢${when}`;
    return `${label} 重置前大约会浪费 ${Math.round(advice.percent ?? 0)}%，可以多做一些${when}`;
  }
  if (advice.kind === "wait-reset")
    return `${label} is tight (${Math.round(advice.percent ?? advice.window.usedPercent)}%); wait for reset${when}`;
  if (advice.kind === "slow-down")
    return `${label} will run out early at this pace; slow down${when}`;
  return `${label} will leave about ${Math.round(advice.percent ?? 0)}% unused; spend more before reset${when}`;
}
