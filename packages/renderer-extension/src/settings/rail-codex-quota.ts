import {
  formatAccountCreditsResetCountdown,
  type AccountCreditsSnapshot,
} from "@codexplus/shared-contracts";

import {
  formatRendererCreditsReset,
  rendererCreditsTone,
  type RendererCreditsTone,
} from "../renderer-credits-control.js";
import { formatRendererCreditsPercent } from "../renderer-usage-control.js";
import { formatAccountCreditsReset } from "./accounts-usage.js";
import type { RendererSettingsLocale } from "./localization.js";

export const CODEX_QUOTA_BUTTON_ATTRIBUTE = "data-rail-quota-codex";

export interface CodexRailQuota {
  readonly accountId: string;
  readonly title: string;
  readonly credits: AccountCreditsSnapshot | null;
  readonly observedAt: string | null;
  readonly refreshing: boolean;
}

export interface CodexQuotaWindow {
  /** Stable across locales. `weekly` covers both weekly and 7-day windows. */
  readonly key: string;
  readonly label: string;
  readonly usedPercent: number;
  readonly resetsAt?: string;
}

export function codexQuotaWindows(
  credits: AccountCreditsSnapshot | null,
  locale: RendererSettingsLocale,
): CodexQuotaWindow[] {
  return codexWindows(credits, locale);
}

/** The saved window when it still exists, otherwise the most used window. */
export function monitoredCodexWindow(
  windows: readonly CodexQuotaWindow[],
  monitorWindow: string,
): CodexQuotaWindow | undefined {
  const explicit = monitorWindow
    ? windows.find((window) => window.key === monitorWindow)
    : undefined;
  return (
    explicit ??
    windows.reduce<CodexQuotaWindow | undefined>(
      (best, current) => (!best || current.usedPercent > best.usedPercent ? current : best),
      undefined,
    )
  );
}

export function codexRingSummary(
  quota: CodexRailQuota,
  locale: RendererSettingsLocale,
  monitorWindow = "",
): { remainingPercent: number; tone: RendererCreditsTone | "neutral"; summaryText: string } {
  const windows = codexWindows(quota.credits, locale);
  const target = monitoredCodexWindow(windows, monitorWindow);
  if (!target) {
    return {
      remainingPercent: 0,
      tone: "neutral",
      summaryText: `${quota.title} · ${locale === "zh-CN" ? "暂无额度数据" : "No quota data"}`,
    };
  }
  const remaining = Math.min(100, Math.max(0, 100 - target.usedPercent));
  const windowName = windows.length > 1 ? `${target.label} · ` : "";
  return {
    remainingPercent: remaining,
    tone: rendererCreditsTone(target.usedPercent),
    summaryText: `${quota.title} · ${windowName}${formatRendererCreditsPercent(remaining)}`,
  };
}

/** Official Codex windows, reset countdown, and reset-card expiries. No consume action. */
export function appendCodexQuotaDetails(
  ownerDocument: Document,
  parent: HTMLElement,
  quota: CodexRailQuota,
  locale: RendererSettingsLocale,
  options?: {
    readonly now?: Date;
    readonly monitoredKey?: string;
    readonly monitoredBadge?: string;
  },
): void {
  const now = options?.now ?? new Date();
  const section = ownerDocument.createElement("div");
  const windows = codexWindows(quota.credits, locale);
  const monitored = monitoredCodexWindow(windows, options?.monitoredKey ?? "");
  if (windows.length === 0) {
    const empty = ownerDocument.createElement("div");
    empty.textContent = quota.refreshing
      ? locale === "zh-CN"
        ? "正在刷新额度…"
        : "Refreshing quota…"
      : locale === "zh-CN"
        ? "暂无可用额度数据，可点击刷新重试"
        : "No quota data available yet. Click refresh to retry.";
    empty.style.fontSize = "11.5px";
    empty.style.color = "color-mix(in srgb, currentColor 62%, transparent)";
    section.append(empty);
  } else {
    const list = ownerDocument.createElement("div");
    list.style.display = "flex";
    list.style.flexDirection = "column";
    list.style.gap = "10px";
    for (const window of windows) {
      list.append(
        renderWindow(ownerDocument, window, locale, now, {
          monitored: window === monitored && windows.length > 1,
          ...(options?.monitoredBadge ? { badge: options.monitoredBadge } : {}),
        }),
      );
    }
    section.append(list);
  }

  const resetCredits = quota.credits?.resetCredits;
  if (resetCredits && resetCredits.availableCount > 0) {
    const heading = ownerDocument.createElement("div");
    heading.textContent =
      locale === "zh-CN"
        ? `可用重置卡 ${resetCredits.availableCount} 张`
        : `${resetCredits.availableCount} reset card${resetCredits.availableCount === 1 ? "" : "s"}`;
    heading.style.marginTop = "12px";
    heading.style.fontSize = "12px";
    heading.style.fontWeight = "600";
    section.append(heading);

    const expiries = resetCredits.expiresAt?.length
      ? resetCredits.expiresAt
      : resetCredits.nextExpiresAt
        ? [resetCredits.nextExpiresAt]
        : [];
    expiries.forEach((expiresAt, index) => {
      const card = ownerDocument.createElement("div");
      card.style.marginTop = "6px";
      card.style.padding = "8px 10px";
      card.style.border = "1px solid color-mix(in srgb, currentColor 14%, transparent)";
      card.style.borderRadius = "10px";
      const name = ownerDocument.createElement("div");
      name.textContent = locale === "zh-CN" ? `重置卡 ${index + 1}` : `Reset card ${index + 1}`;
      name.style.fontSize = "12px";
      name.style.fontWeight = "600";
      const detail = ownerDocument.createElement("div");
      detail.textContent = resetCardLine(expiresAt, locale, now);
      detail.style.marginTop = "3px";
      detail.style.fontSize = "11px";
      detail.style.color = "color-mix(in srgb, currentColor 68%, transparent)";
      card.append(name, detail);
      section.append(card);
    });
  }

  const updated = updatedAgo(quota.observedAt, locale, now.getTime());
  if (updated) {
    const footer = ownerDocument.createElement("div");
    footer.textContent = updated;
    footer.style.marginTop = "10px";
    footer.style.fontSize = "11px";
    footer.style.color = "color-mix(in srgb, currentColor 55%, transparent)";
    section.append(footer);
  }
  parent.append(section);
}

function codexWindowKey(periodType: AccountCreditsSnapshot["periodType"] | undefined): string {
  if (periodType === "five_hour") return "five_hour";
  if (periodType === "weekly" || periodType === "seven_day") return "weekly";
  return periodType && periodType !== "unknown" ? periodType : "limit";
}

function codexWindows(
  credits: AccountCreditsSnapshot | null,
  locale: RendererSettingsLocale,
): CodexQuotaWindow[] {
  if (!credits) return [];
  const windows: CodexQuotaWindow[] = [
    {
      key: codexWindowKey(credits.periodType),
      label: windowLabel(credits.periodType, locale),
      usedPercent: credits.usedPercent,
      ...(credits.resetsAt ? { resetsAt: credits.resetsAt } : {}),
    },
  ];
  for (const product of credits.productUsage ?? []) {
    windows.push({
      key: codexWindowKey(product.periodType),
      label: windowLabel(product.periodType ?? "unknown", locale),
      usedPercent: product.usagePercent,
      ...(product.resetsAt ? { resetsAt: product.resetsAt } : {}),
    });
  }
  return windows;
}

function windowLabel(
  periodType: AccountCreditsSnapshot["periodType"],
  locale: RendererSettingsLocale,
): string {
  const chinese = locale === "zh-CN";
  if (periodType === "weekly" || periodType === "seven_day") return chinese ? "本周" : "This week";
  if (periodType === "five_hour") return chinese ? "5 小时" : "5 hours";
  if (periodType === "monthly") return chinese ? "本月" : "This month";
  return chinese ? "额度" : "Limit";
}

function renderWindow(
  ownerDocument: Document,
  window: CodexQuotaWindow,
  locale: RendererSettingsLocale,
  now: Date,
  monitored: { readonly monitored: boolean; readonly badge?: string } = { monitored: false },
): HTMLElement {
  const item = ownerDocument.createElement("div");
  const remaining = Math.min(100, Math.max(0, 100 - window.usedPercent));
  const tone = rendererCreditsTone(window.usedPercent);
  const top = ownerDocument.createElement("div");
  top.style.display = "flex";
  top.style.alignItems = "baseline";
  top.style.justifyContent = "space-between";
  top.style.gap = "10px";
  const labelWrap = ownerDocument.createElement("span");
  labelWrap.style.display = "inline-flex";
  labelWrap.style.alignItems = "center";
  labelWrap.style.gap = "4px";
  labelWrap.style.minWidth = "0";
  const label = ownerDocument.createElement("span");
  label.textContent = window.label;
  label.style.fontSize = "12px";
  label.style.fontWeight = "600";
  labelWrap.append(label);
  if (monitored.monitored && monitored.badge) {
    const badge = ownerDocument.createElement("span");
    badge.textContent = monitored.badge;
    badge.style.padding = "0 4px";
    badge.style.fontSize = "9px";
    badge.style.fontWeight = "500";
    badge.style.borderRadius = "999px";
    badge.style.border = "1px solid color-mix(in srgb, currentColor 22%, transparent)";
    badge.style.color = "color-mix(in srgb, currentColor 68%, transparent)";
    labelWrap.append(badge);
  }
  const percent = ownerDocument.createElement("strong");
  percent.textContent = formatRendererCreditsPercent(remaining);
  percent.style.fontSize = "12px";
  percent.style.fontVariantNumeric = "tabular-nums";
  top.append(labelWrap, percent);

  const track = ownerDocument.createElement("div");
  track.style.height = "6px";
  track.style.marginTop = "6px";
  track.style.borderRadius = "999px";
  track.style.background = "color-mix(in srgb, currentColor 14%, transparent)";
  track.style.overflow = "hidden";
  const fill = ownerDocument.createElement("span");
  fill.style.display = "block";
  fill.style.height = "100%";
  fill.style.width = `${remaining}%`;
  fill.style.background = tone === "hot" ? "#d9534f" : tone === "warn" ? "#c9a227" : "#3d9a64";
  track.append(fill);
  item.append(top, track);

  if (window.resetsAt) {
    const countdown = formatAccountCreditsResetCountdown(window.resetsAt, locale, now.getTime());
    if (countdown) {
      const line = ownerDocument.createElement("div");
      const clock = resetClock(window.resetsAt, locale);
      line.textContent = clock ? `${countdown}（${clock}）` : countdown;
      line.style.marginTop = "4px";
      line.style.fontSize = "11px";
      line.style.color = "color-mix(in srgb, currentColor 62%, transparent)";
      item.append(line);
    }
  }
  return item;
}

function resetClock(value: string, locale: RendererSettingsLocale): string | null {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const tag = locale === "zh-CN" ? "zh-CN" : undefined;
  const weekday = date.toLocaleDateString(tag, { weekday: "short" });
  const time = date.toLocaleTimeString(tag, { hour: "numeric", minute: "2-digit" });
  return `${weekday} ${time}`;
}

function resetCardLine(expiresAt: string, locale: RendererSettingsLocale, now: Date): string {
  const when = formatAccountCreditsReset(expiresAt, locale, now);
  const remaining = remainingPhrase(expiresAt, locale, now.getTime());
  if (locale === "zh-CN") {
    return remaining ? `${when} 过期（${remaining}）` : `${when} 过期`;
  }
  return remaining ? `Expires ${when} (${remaining})` : `Expires ${when}`;
}

function remainingPhrase(
  value: string,
  locale: RendererSettingsLocale,
  nowMs: number,
): string | null {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;
  const minutes = Math.max(0, Math.ceil((timestamp - nowMs) / 60_000));
  const chinese = locale === "zh-CN";
  if (minutes === 0) return chinese ? "即将过期" : "expires soon";
  if (minutes >= 1_440) {
    const days = Math.floor(minutes / 1_440);
    const hours = Math.floor((minutes % 1_440) / 60);
    if (chinese) return hours > 0 ? `还有 ${days} 天 ${hours} 小时` : `还有 ${days} 天`;
    return hours > 0 ? `${days}d ${hours}h left` : `${days}d left`;
  }
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (hours > 0) {
    if (chinese) return mins > 0 ? `还有 ${hours} 小时 ${mins} 分` : `还有 ${hours} 小时`;
    return mins > 0 ? `${hours}h ${mins}m left` : `${hours}h left`;
  }
  return chinese ? `还有 ${mins} 分钟` : `${mins}m left`;
}

function updatedAgo(
  value: string | null,
  locale: RendererSettingsLocale,
  nowMs: number,
): string | null {
  if (!value) return null;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;
  const minutes = Math.max(0, Math.floor((nowMs - timestamp) / 60_000));
  const chinese = locale === "zh-CN";
  if (minutes < 1) return chinese ? "刚刚更新" : "Updated just now";
  if (minutes < 60) return chinese ? `${minutes} 分钟前更新` : `Updated ${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return chinese ? `${hours} 小时前更新` : `Updated ${hours}h ago`;
  return formatRendererCreditsReset(value, new Date(nowMs), locale);
}
