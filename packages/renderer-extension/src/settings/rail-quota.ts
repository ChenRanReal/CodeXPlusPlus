import {
  accountCreditsWindowLabel,
  createHarnessDiscovery,
  formatAccountCreditsCompactCountdown,
  harnessIdSchema,
  type AccountCreditsSnapshot,
  type HarnessAccountDirectoryListResult,
  type HarnessAccountInspectResult,
  type HarnessPluginDescriptor,
} from "@codexplus/shared-contracts";

import { createRendererAgentIcon } from "../renderer-agent-icon.js";
import {
  formatRendererCreditsReset,
  rendererCreditsTone,
  type RendererCreditsTone,
} from "../renderer-credits-control.js";
import {
  applyRendererPopoverChrome,
  formatRendererCreditsPercent,
} from "../renderer-usage-control.js";
import { ACCOUNT_AUTO_SWITCH_APPLIED_EVENT } from "./account-auto-switch.js";
import type { RendererCodexAccountClient } from "./accounts-page.js";
import {
  createCreditExpirationRenderer,
  creditsPeriodLabel,
  upcomingCreditExpirations,
} from "./accounts-usage.js";
import { accountPlanLabel } from "./accounts-list.js";
import {
  checkinDirectoryStale,
  dailyCheckinClaimable,
  formatDailyCheckinStatus,
  HARNESS_ACCOUNT_DIRECTORY_CHANGED_EVENT,
  visibleDailyCheckinToday,
} from "./external-agent-accounts.js";
import { publishHarnessAccountResult, subscribeHarnessAccountResults } from "./harness-accounts.js";
import { createRendererSettingsIcon } from "./icons.js";
import { rendererSettingsMessages, type RendererSettingsLocale } from "./localization.js";
import { findNavigationHost, findSidebarDestinationList } from "./navigation-host.js";
import {
  mergeRailQuotaRows,
  rowMatchesAccount,
  rowMatchesDirectoryAccount,
  uncoveredDirectoryAccounts,
  type RailDirectoryAccount,
} from "./rail-quota-accounts.js";
import { attachRailQuotaDrag, type RailQuotaDragController } from "./rail-quota-drag.js";
import {
  appendCodexQuotaDetails,
  CODEX_QUOTA_BUTTON_ATTRIBUTE,
  codexQuotaWindows,
  codexRingSummary,
  type CodexRailQuota,
} from "./rail-codex-quota.js";
import {
  hasPluginVersionsChanged,
  orderRailQuotaItems,
  pluginVersionMap,
  pruneRailQuotaStateToInstalled,
  readPersistedRailQuotaState,
  reconcileSupportedRailHarnesses,
  reorderRailQuotaOrder,
  writePersistedRailQuotaState,
  type PersistedRailQuotaHarness,
  type PersistedRailQuotaMonitor,
  type PersistedRailQuotaState,
  type RailQuotaAccountRow,
} from "./rail-quota-store.js";

export const RAIL_QUOTA_ATTRIBUTE = "data-codexplus-rail-quota";
const RAIL_DESTINATION_SELECTOR = "[data-sidebar-destination]";
const RAIL_ICON_COLOR = "var(--color-text-secondary-ghost, rgba(26, 28, 31, 0.55))";
const RAIL_ICON_HOVER_COLOR = "var(--color-text-secondary-ghost-hover, #1a1c1f)";
const RAIL_ICON_HOVER_BACKGROUND =
  "var(--color-background-secondary-ghost-hover, rgba(26, 28, 31, 0.08))";
const POPOVER_Z_INDEX = "2147483640";
const QUOTA_ACTION_ATTRIBUTE = "data-rail-quota-action";
const SVG_NS = "http://www.w3.org/2000/svg";
const RING_SIZE = 30;
const RING_RADIUS = 12.4;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const BACKGROUND_REFRESH_INTERVAL_MS = 5 * 60_000;
const MIN_BACKGROUND_REFRESH_GAP_MS = 60_000;
const STAGGER_DELAY_MS = 120;
/** Wait for a timed-out multi-account read to finish before asking again. */
const MISSING_ACCOUNT_REFRESH_MS = 15_000;
const MAX_MISSING_ACCOUNT_REFRESHES = 3;

interface HarnessQuotaGroup {
  readonly harnessId: string;
  readonly harnessName: string;
  readonly accounts: readonly RailQuotaAccountRow[];
}

interface QuotaWindowItem {
  /** Stable identity inside one account snapshot; survives locale changes. */
  readonly key: string;
  readonly label: string;
  readonly usedPercent: number;
  readonly resetsAt?: string;
  readonly used?: number;
  readonly limit?: number;
  readonly unit?: string;
}

export interface RendererRailQuotaControl {
  readonly root: HTMLElement | null;
  refresh(): boolean;
  setLocale(locale: RendererSettingsLocale): void;
  dispose(): void;
}

export interface RendererRailQuotaOptions {
  ownerWindow?: Window;
  getAccountClient: () => RendererCodexAccountClient | null;
  onOpenAccounts(opener: HTMLButtonElement): void;
  locale: RendererSettingsLocale;
  /** Override periodic background refresh interval (mainly for tests). */
  refreshIntervalMs?: number;
  /** Override per-Harness stagger delay in ms (mainly for tests). */
  staggerDelayMs?: number;
}

function safeStorage(ownerWindow: Window): Storage | null {
  try {
    return ownerWindow.localStorage ?? null;
  } catch {
    return null;
  }
}

function hasDestination(element: Element): boolean {
  return (
    element.matches(RAIL_DESTINATION_SELECTOR) ||
    element.querySelector(RAIL_DESTINATION_SELECTOR) !== null
  );
}

function findRailQuotaInsertionPoint(ownerDocument: Document): {
  parent: HTMLElement;
  before: ChildNode | null;
  insideFooter: boolean;
  layout: "rail" | "sidebar";
} | null {
  const host = findNavigationHost(ownerDocument);
  if (!host) return null;
  if (host.layout === "sidebar") {
    const list = findSidebarDestinationList(host.element);
    return list ? { parent: list, before: null, insideFooter: false, layout: "sidebar" } : null;
  }
  const children = [...host.element.children] as HTMLElement[];
  const destinationColumn = children.find(hasDestination);
  const footer = [...children]
    .reverse()
    .find(
      (child) =>
        child !== destinationColumn &&
        !child.hasAttribute(RAIL_QUOTA_ATTRIBUTE) &&
        child.childElementCount > 0,
    );
  if (footer) {
    return { parent: footer, before: footer.firstChild, insideFooter: true, layout: "rail" };
  }
  if (destinationColumn) {
    return { parent: host.element, before: null, insideFooter: false, layout: "rail" };
  }
  return null;
}

function toneColor(tone: RendererCreditsTone | "neutral"): string {
  if (tone === "hot") return "#d9534f";
  if (tone === "warn") return "#c9a227";
  if (tone === "ok") return "#3d9a64";
  return "color-mix(in srgb, currentColor 58%, transparent)";
}

function extractQuotaWindows(
  credits: AccountCreditsSnapshot,
  locale: RendererSettingsLocale,
): QuotaWindowItem[] {
  const messages = rendererSettingsMessages(locale);
  const items: QuotaWindowItem[] = [
    {
      key: "primary",
      label: accountCreditsWindowLabel(credits, locale, (period) =>
        creditsPeriodLabel(period, messages),
      ),
      usedPercent: credits.usedPercent,
      ...(credits.resetsAt ? { resetsAt: credits.resetsAt } : {}),
      ...(credits.used !== undefined ? { used: credits.used } : {}),
      ...(credits.limit !== undefined ? { limit: credits.limit } : {}),
      ...(credits.unit ? { unit: credits.unit } : {}),
    },
  ];
  for (const product of credits.productUsage ?? []) {
    items.push({
      key: product.product,
      label: accountCreditsWindowLabel(product, locale, (period) =>
        creditsPeriodLabel(period, messages),
      ),
      usedPercent: product.usagePercent,
      ...(product.resetsAt ? { resetsAt: product.resetsAt } : {}),
      ...(product.used !== undefined ? { used: product.used } : {}),
      ...(product.limit !== undefined ? { limit: product.limit } : {}),
      ...(product.unit ? { unit: product.unit } : {}),
    });
  }
  return items;
}

function parseMonitorValue(value: string): PersistedRailQuotaMonitor | undefined {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const record = parsed as Record<string, unknown>;
    const account = typeof record.account === "string" ? record.account.trim() : "";
    const window = typeof record.window === "string" ? record.window.trim() : "";
    return account ? { account, window } : undefined;
  } catch {
    return undefined;
  }
}

/** Keep the Harness's current account first so every first-row consumer follows the default. */
function orderRowsCurrentFirst(
  rows: readonly RailQuotaAccountRow[],
  currentAccount: RailDirectoryAccount | undefined,
): readonly RailQuotaAccountRow[] {
  if (!currentAccount) return rows;
  const index = rows.findIndex((row) => rowMatchesDirectoryAccount(row, currentAccount));
  if (index <= 0) return rows;
  const reordered = [...rows];
  const [current] = reordered.splice(index, 1);
  if (current) reordered.unshift(current);
  return reordered;
}

function sameDirectoryAccounts(
  left: ReadonlyMap<string, RailDirectoryAccount>,
  right: ReadonlyMap<string, RailDirectoryAccount>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [harnessId, account] of left) {
    const other = right.get(harnessId);
    if (
      !other ||
      other.id !== account.id ||
      other.label !== account.label ||
      other.detail !== account.detail ||
      other.current !== account.current
    )
      return false;
  }
  return true;
}

function sameDirectoryLists(
  left: ReadonlyMap<string, readonly RailDirectoryAccount[]>,
  right: ReadonlyMap<string, readonly RailDirectoryAccount[]>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [harnessId, accounts] of left) {
    const other = right.get(harnessId);
    if (!other || other.length !== accounts.length) return false;
    for (let index = 0; index < accounts.length; index += 1) {
      const account = accounts[index];
      const match = other[index];
      if (
        !account ||
        !match ||
        account.id !== match.id ||
        account.label !== match.label ||
        account.detail !== match.detail ||
        account.current !== match.current
      ) {
        return false;
      }
    }
  }
  return true;
}

/** The tightest active window; `0 / 0` placeholder caps are ignored when a real window exists. */
function tightestQuotaWindow(windows: readonly QuotaWindowItem[]): QuotaWindowItem | undefined {
  const meaningful = windows.filter((window) => window.limit === undefined || window.limit > 0);
  const candidates = meaningful.length > 0 ? meaningful : windows;
  return candidates.reduce<QuotaWindowItem | undefined>(
    (best, current) =>
      best === undefined || current.usedPercent > best.usedPercent ? current : best,
    undefined,
  );
}

/**
 * Resolves which account the rail ring follows: an explicit user choice first,
 * then the Harness's own current account, and finally the first reported account.
 */
function monitoredAccount(
  group: HarnessQuotaGroup,
  monitor: PersistedRailQuotaMonitor | undefined,
  currentAccount: RailDirectoryAccount | undefined,
): RailQuotaAccountRow | undefined {
  const explicit = monitor?.account
    ? group.accounts.find((account) => rowMatchesAccount(account, monitor.account))
    : undefined;
  if (explicit) return explicit;
  const current = currentAccount
    ? group.accounts.find((account) => rowMatchesDirectoryAccount(account, currentAccount))
    : undefined;
  return current ?? group.accounts[0];
}

/** An explicit window choice, else the account's tightest window. */
function monitoredWindow(
  windows: readonly QuotaWindowItem[],
  monitor: PersistedRailQuotaMonitor | undefined,
): QuotaWindowItem | undefined {
  const explicit = monitor?.window
    ? windows.find((window) => window.key === monitor.window)
    : undefined;
  return explicit ?? tightestQuotaWindow(windows);
}

function primaryRingSummary(
  group: HarnessQuotaGroup,
  locale: RendererSettingsLocale,
  monitor: PersistedRailQuotaMonitor | undefined,
  currentAccount: RailDirectoryAccount | undefined,
  directory: readonly RailDirectoryAccount[] = [],
): {
  remainingPercent: number;
  tone: RendererCreditsTone | "neutral";
  summaryText: string;
  account: RailQuotaAccountRow | undefined;
  window: QuotaWindowItem | undefined;
} {
  const messages = rendererSettingsMessages(locale);
  const target = monitoredAccount(group, monitor, currentAccount);
  const shownAccounts =
    group.accounts.length + uncoveredDirectoryAccounts(group.accounts, directory).length;
  const identity = shownAccounts > 1 ? (target?.email ?? target?.label) : undefined;
  const prefix = identity ? `${group.harnessName} · ${identity}` : group.harnessName;
  if (target?.credits) {
    const windows = extractQuotaWindows(target.credits, locale);
    const window = monitoredWindow(windows, monitor);
    if (window) {
      const emptyCap = window.limit === 0;
      const remaining = emptyCap ? 0 : Math.min(100, Math.max(0, 100 - window.usedPercent));
      const tone: RendererCreditsTone | "neutral" = emptyCap
        ? "neutral"
        : rendererCreditsTone(window.usedPercent);
      const pct = emptyCap ? "—" : formatRendererCreditsPercent(remaining);
      return {
        remainingPercent: remaining,
        tone,
        summaryText: `${prefix} · ${messages.accountCreditsRemaining} ${pct}`,
        account: target,
        window,
      };
    }
  }
  if (target?.balance) {
    const formatted = `${target.balance.currency} ${target.balance.amount.toFixed(2)}`;
    return {
      remainingPercent: 0,
      tone: "neutral",
      summaryText: `${prefix} · ${formatted}`,
      account: target,
      window: undefined,
    };
  }
  if (target?.creditBalance) {
    const formatted = `${target.creditBalance.amount} credits`;
    return {
      remainingPercent: 0,
      tone: "neutral",
      summaryText: `${prefix} · ${formatted}`,
      account: target,
      window: undefined,
    };
  }
  return {
    remainingPercent: 0,
    tone: "neutral",
    summaryText: `${prefix} · ${locale === "zh-CN" ? "暂无额度数据" : "No quota data"}`,
    account: target,
    window: undefined,
  };
}

function createRingSvg(
  ownerDocument: Document,
  remainingPercent: number,
  tone: RendererCreditsTone | "neutral",
): SVGSVGElement {
  const svg = ownerDocument.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", String(RING_SIZE));
  svg.setAttribute("height", String(RING_SIZE));
  svg.setAttribute("viewBox", `0 0 ${RING_SIZE} ${RING_SIZE}`);
  svg.setAttribute("aria-hidden", "true");
  svg.style.display = "block";

  const center = RING_SIZE / 2;
  const track = ownerDocument.createElementNS(SVG_NS, "circle");
  track.setAttribute("cx", String(center));
  track.setAttribute("cy", String(center));
  track.setAttribute("r", String(RING_RADIUS));
  track.setAttribute("fill", "none");
  track.setAttribute("stroke", "color-mix(in srgb, currentColor 18%, transparent)");
  track.setAttribute("stroke-width", "2.2");
  svg.append(track);

  const clamped = Math.min(100, Math.max(0, remainingPercent));
  if (clamped > 0) {
    const progress = ownerDocument.createElementNS(SVG_NS, "circle");
    progress.setAttribute("cx", String(center));
    progress.setAttribute("cy", String(center));
    progress.setAttribute("r", String(RING_RADIUS));
    progress.setAttribute("fill", "none");
    progress.setAttribute("stroke", toneColor(tone));
    progress.setAttribute("stroke-width", "2.2");
    progress.setAttribute("stroke-linecap", "round");
    progress.setAttribute("stroke-dasharray", String(RING_CIRCUMFERENCE));
    const offset = RING_CIRCUMFERENCE * (1 - clamped / 100);
    progress.setAttribute("stroke-dashoffset", String(offset));
    progress.setAttribute("transform", `rotate(-90 ${center} ${center})`);
    svg.append(progress);
  }
  return svg;
}

function rowsFromInspectResult(result: HarnessAccountInspectResult): RailQuotaAccountRow[] {
  const reported = result.accounts ?? (result.account ? [result.account] : []);
  return reported
    .filter((account) => Boolean(account.credits || account.balance || account.creditBalance))
    .map((account) => ({
      ...account,
      harnessId: result.harnessId,
      harnessName: result.harnessName,
    }));
}

export function installRendererRailQuota(
  options: RendererRailQuotaOptions,
): RendererRailQuotaControl {
  const ownerWindow = options.ownerWindow ?? window;
  const ownerDocument = ownerWindow.document;
  const storage = safeStorage(ownerWindow);
  const refreshIntervalMs = options.refreshIntervalMs ?? BACKGROUND_REFRESH_INTERVAL_MS;
  const staggerDelayMs = options.staggerDelayMs ?? STAGGER_DELAY_MS;

  let locale: RendererSettingsLocale = options.locale;
  let root: HTMLDivElement | null = null;
  let dragController: RailQuotaDragController | null = null;
  let renderPendingAfterDrag = false;
  let popover: HTMLDivElement | null = null;
  let lastRailRenderKey: string | null = null;
  let discovery = createHarnessDiscovery<HarnessPluginDescriptor>([]);
  let state: PersistedRailQuotaState = readPersistedRailQuotaState(storage);
  /** Harness → its own current account, read from the account directory. */
  let currentAccountsByHarness = new Map<string, RailDirectoryAccount>();
  /** Harness → every signed-in directory account, so partial quota reads still list them. */
  let directoryAccountsByHarness = new Map<string, readonly RailDirectoryAccount[]>();
  const missingRefreshTimers = new Map<string, number>();
  const missingRefreshAttempts = new Map<string, number>();
  let loadedClient: RendererCodexAccountClient | null = null;
  let unsubscribeShared: (() => void) | null = null;
  const refreshingHarnesses = new Set<string>();
  let periodicTimer: number | null = null;
  let activeHarnessId: string | null = null;
  let activeCodex = false;
  let codexRail: CodexRailQuota | null = null;
  let codexRefreshing = false;
  let codexRefreshQueued = false;
  let quotaActionAt = 0;
  let activeButton: HTMLButtonElement | null = null;
  let checkinDirectory: HarnessAccountDirectoryListResult | null = null;
  let checkinLoadedAt = 0;
  let checkinBusy = false;
  let checkinError: string | null = null;
  let checkinNotice: string | null = null;
  let checkinRequest = 0;
  let pinned = false;
  let closeTimer: number | null = null;
  let disposed = false;

  const persistState = (): void => {
    writePersistedRailQuotaState(storage, state);
  };

  const pluginFor = (id: string) => discovery.plugins.find((plugin) => plugin.id === id);

  const buildGroups = (): HarnessQuotaGroup[] => {
    const byId = new Map<string, HarnessQuotaGroup>();
    for (const harness of state.supportedHarnesses) {
      const plugin = pluginFor(harness.harnessId);
      byId.set(harness.harnessId, {
        harnessId: harness.harnessId,
        harnessName: plugin?.name ?? harness.harnessName,
        accounts: state.snapshotsByHarness[harness.harnessId] ?? [],
      });
    }
    for (const [harnessId, rows] of Object.entries(state.snapshotsByHarness)) {
      if (byId.has(harnessId) || rows.length === 0) continue;
      const plugin = pluginFor(harnessId);
      byId.set(harnessId, {
        harnessId,
        harnessName: plugin?.name ?? rows[0]?.harnessName ?? harnessId,
        accounts: rows,
      });
    }
    return orderRailQuotaItems(
      [...byId.values()].filter(({ harnessId }) => discovery.includes(harnessId)),
      state.harnessOrder,
    );
  };

  const commitReorder = (draggedId: string, targetIndex: number, restoreFocus = false): void => {
    if (disposed) return;
    const visibleIds = buildGroups().map((group) => group.harnessId);
    const nextOrder = reorderRailQuotaOrder(visibleIds, state.harnessOrder, draggedId, targetIndex);
    state = {
      ...state,
      harnessOrder: nextOrder,
    };
    persistState();
    renderRail();
    if (restoreFocus && root) {
      const movedButton = [
        ...root.querySelectorAll<HTMLButtonElement>("button[data-rail-quota-harness]"),
      ].find((candidate) => candidate.dataset.railQuotaHarness === draggedId);
      movedButton?.focus?.();
    }
  };

  const applyHarnessRows = (
    harnessId: string,
    harnessName: string,
    rows: readonly RailQuotaAccountRow[],
    options?: { allowClear?: boolean },
  ): void => {
    if (disposed || !discovery.includes(harnessId)) return;
    const nextSnapshots = { ...state.snapshotsByHarness };
    const nextUpdatedAt = { ...state.updatedAtByHarness };
    let nextSupported: readonly PersistedRailQuotaHarness[] = state.supportedHarnesses;

    if (rows.length > 0) {
      nextSnapshots[harnessId] = orderRowsCurrentFirst(
        mergeRailQuotaRows(
          state.snapshotsByHarness[harnessId] ?? [],
          rows,
          directoryAccountsByHarness.get(harnessId),
        ),
        currentAccountsByHarness.get(harnessId),
      );
      nextUpdatedAt[harnessId] = Date.now();
      if (!nextSupported.some((entry) => entry.harnessId === harnessId)) {
        const plugin = pluginFor(harnessId);
        nextSupported = [
          ...nextSupported,
          {
            harnessId,
            harnessName: plugin?.name ?? harnessName,
            pluginVersion: plugin?.version ?? "",
          },
        ].sort((left, right) => left.harnessName.localeCompare(right.harnessName));
      }
    } else if (options?.allowClear) {
      Reflect.deleteProperty(nextSnapshots, harnessId);
      nextUpdatedAt[harnessId] = Date.now();
    } else {
      return;
    }

    state = {
      ...state,
      supportedHarnesses: nextSupported,
      snapshotsByHarness: nextSnapshots,
      updatedAtByHarness: nextUpdatedAt,
    };
    persistState();
    renderRail();
  };

  const clearCloseTimer = (): void => {
    if (closeTimer === null) return;
    ownerWindow.clearTimeout(closeTimer);
    closeTimer = null;
  };

  const closePopover = (): void => {
    clearCloseTimer();
    activeHarnessId = null;
    activeCodex = false;
    activeButton = null;
    pinned = false;
    if (popover) {
      popover.remove();
      popover = null;
    }
    updateButtonEmphasis();
  };

  const scheduleClose = (): void => {
    if (pinned) return;
    clearCloseTimer();
    closeTimer = ownerWindow.setTimeout(() => {
      closeTimer = null;
      if (!pinned) closePopover();
    }, 200);
  };

  const updateButtonEmphasis = (): void => {
    if (!root) return;
    for (const button of root.querySelectorAll<HTMLButtonElement>(
      "button[data-rail-quota-harness]",
    )) {
      const isSelected = button.dataset.railQuotaHarness === activeHarnessId;
      button.setAttribute("aria-expanded", String(isSelected));
      button.style.background = isSelected ? RAIL_ICON_HOVER_BACKGROUND : "transparent";
      button.style.color = isSelected ? RAIL_ICON_HOVER_COLOR : RAIL_ICON_COLOR;
    }
    const codexButton = root.querySelector<HTMLButtonElement>(`[${CODEX_QUOTA_BUTTON_ATTRIBUTE}]`);
    if (codexButton) {
      codexButton.setAttribute("aria-expanded", String(activeCodex));
      codexButton.style.background = activeCodex ? RAIL_ICON_HOVER_BACKGROUND : "transparent";
      codexButton.style.color = activeCodex ? RAIL_ICON_HOVER_COLOR : RAIL_ICON_COLOR;
    }
  };

  const positionPopover = (anchor: HTMLButtonElement, panel: HTMLDivElement): void => {
    if (typeof anchor.getBoundingClientRect !== "function") return;
    const rect = anchor.getBoundingClientRect();
    const horizontal = root?.style.flexDirection === "row";
    const strip =
      horizontal && root && typeof root.getBoundingClientRect === "function"
        ? root.getBoundingClientRect()
        : rect;
    const viewportHeight = ownerWindow.innerHeight || 800;
    const viewportWidth = ownerWindow.innerWidth || 1200;
    const panelWidth = Math.min(336, Math.max(240, viewportWidth - strip.right - 24));
    panel.style.width = `${panelWidth}px`;
    panel.style.left = `${Math.round(strip.right + 10)}px`;
    const bottomSpace = Math.max(12, viewportHeight - rect.bottom);
    panel.style.bottom = `${Math.round(bottomSpace)}px`;
    panel.style.top = "auto";
    const panelRect = panel.getBoundingClientRect();
    if (panelRect.height > 0 && panelRect.top < 12) {
      panel.style.bottom = "auto";
      panel.style.top = "12px";
    }
  };

  /** Quietly refresh one Harness in-place without clearing any icons. */
  const refreshSingleHarness = async (
    client: RendererCodexAccountClient,
    harnessId: string,
    force: boolean,
  ): Promise<void> => {
    if (disposed || !discovery.includes(harnessId) || refreshingHarnesses.has(harnessId)) return;
    if (!client.inspectHarnessAccount) return;
    const parsedId = harnessIdSchema.safeParse(harnessId);
    if (!parsedId.success) return;
    refreshingHarnesses.add(harnessId);
    renderRail();
    try {
      const result = await client.inspectHarnessAccount({
        harnessId: parsedId.data,
        ...(force ? { refresh: true } : {}),
      });
      if (disposed || result.harnessId !== harnessId) return;
      const rows = rowsFromInspectResult(result);
      if (rows.length > 0) {
        publishHarnessAccountResult(client, result);
        applyHarnessRows(result.harnessId, result.harnessName, rows);
      } else if (force) {
        applyHarnessRows(result.harnessId, result.harnessName, [], { allowClear: true });
      }
    } catch {
      /* Preserve last known snapshot on transient network or timeout failures. */
    } finally {
      refreshingHarnesses.delete(harnessId);
      if (!disposed) {
        renderRail();
        noteMissingQuota(client, harnessId);
      }
    }
  };

  /** Current Codex window, reset time, and reset cards. Sidebar only; the narrow rail already has the native ring. */
  const refreshCodexQuota = async (
    client: RendererCodexAccountClient,
    force: boolean,
  ): Promise<void> => {
    if (disposed || client !== loadedClient) return;
    if (findRailQuotaInsertionPoint(ownerDocument)?.layout !== "sidebar") return;
    if (!client.listCodexAccounts || !client.inspectCodexAccountUsage) return;
    if (codexRefreshing) {
      if (force) codexRefreshQueued = true;
      return;
    }
    if (!force && codexRail?.observedAt) {
      const observed = Date.parse(codexRail.observedAt);
      if (Number.isFinite(observed) && Date.now() - observed < MIN_BACKGROUND_REFRESH_GAP_MS)
        return;
    }
    codexRefreshing = true;
    if (codexRail) {
      codexRail = { ...codexRail, refreshing: true };
      renderRail();
    }
    try {
      const listed = await client.listCodexAccounts();
      if (disposed || client !== loadedClient) return;
      const account =
        listed.accounts.find((entry) => entry.accountId === listed.currentAccountId) ??
        listed.accounts[0];
      if (!account) {
        codexRail = null;
        return;
      }
      const usage = await client.inspectCodexAccountUsage({
        accountId: account.accountId,
        ...(force ? { refresh: true } : {}),
      });
      if (disposed || client !== loadedClient) return;
      const plan = accountPlanLabel(account.planType);
      codexRail = {
        accountId: account.accountId,
        title: plan ? `Codex · ${plan}` : "Codex",
        credits: usage.accountCredits ?? null,
        observedAt: usage.observedAt,
        refreshing: false,
      };
    } catch {
      if (codexRail) codexRail = { ...codexRail, refreshing: false };
    } finally {
      codexRefreshing = false;
      if (disposed) return;
      if (codexRefreshQueued) {
        codexRefreshQueued = false;
        void refreshCodexQuota(client, true);
        return;
      }
      renderRail();
    }
  };

  /** Ask again while the directory still has accounts whose quota has not arrived. */
  const noteMissingQuota = (client: RendererCodexAccountClient, harnessId: string): void => {
    if (disposed || client !== loadedClient) return;
    const directory = directoryAccountsByHarness.get(harnessId) ?? [];
    const rows = state.snapshotsByHarness[harnessId] ?? [];
    if (uncoveredDirectoryAccounts(rows, directory).length === 0) {
      missingRefreshAttempts.delete(harnessId);
      return;
    }
    if (missingRefreshTimers.has(harnessId)) return;
    const attempts = missingRefreshAttempts.get(harnessId) ?? 0;
    if (attempts >= MAX_MISSING_ACCOUNT_REFRESHES) return;
    missingRefreshAttempts.set(harnessId, attempts + 1);
    const timer = ownerWindow.setTimeout(() => {
      missingRefreshTimers.delete(harnessId);
      if (disposed || client !== loadedClient) return;
      const latestDirectory = directoryAccountsByHarness.get(harnessId) ?? [];
      const latestRows = state.snapshotsByHarness[harnessId] ?? [];
      if (uncoveredDirectoryAccounts(latestRows, latestDirectory).length === 0) return;
      void refreshSingleHarness(client, harnessId, true);
    }, MISSING_ACCOUNT_REFRESH_MS);
    missingRefreshTimers.set(harnessId, timer);
  };

  /** Drop rail entries for Harnesses the account directory no longer lists as installed. */
  const syncInstalledHarnesses = async (
    client: RendererCodexAccountClient,
  ): Promise<ReadonlySet<string> | null> => {
    const list = client.listHarnessAccountDirectory;
    if (!list) return null;
    try {
      const directory = await list();
      if (disposed || client !== loadedClient) return null;
      const installed = new Set(directory.groups.map((group) => group.harnessId));
      const nextCurrent = new Map<string, RailDirectoryAccount>();
      const nextDirectory = new Map<string, readonly RailDirectoryAccount[]>();
      for (const group of directory.groups) {
        const signedIn = group.accounts.flatMap((account) =>
          account.signedIn
            ? [
                {
                  id: account.id,
                  label: account.label,
                  current: account.current,
                  ...(account.detail ? { detail: account.detail } : {}),
                },
              ]
            : [],
        );
        if (signedIn.length > 0) nextDirectory.set(group.harnessId, signedIn);
        const current =
          group.accounts.find((account) => account.current && account.signedIn) ??
          group.accounts.find((account) => account.current);
        if (current) {
          nextCurrent.set(group.harnessId, {
            id: current.id,
            label: current.label,
            current: current.current,
            ...(current.detail ? { detail: current.detail } : {}),
          });
        }
      }
      const currentChanged = !sameDirectoryAccounts(currentAccountsByHarness, nextCurrent);
      const directoryChanged = !sameDirectoryLists(directoryAccountsByHarness, nextDirectory);
      currentAccountsByHarness = nextCurrent;
      directoryAccountsByHarness = nextDirectory;
      if (directoryChanged) {
        for (const harnessId of nextDirectory.keys()) noteMissingQuota(client, harnessId);
      }
      const next = pruneRailQuotaStateToInstalled(state, installed);
      if (next !== state) {
        state = next;
        persistState();
        renderRail();
      } else if (currentChanged || directoryChanged) {
        renderRail();
      }
      return installed;
    } catch {
      return null;
    }
  };

  /** Staggered, non-blocking refresh of pinned Harnesses so slow adapters never stutter the UI. */
  const refreshPinnedHarnesses = async (
    client: RendererCodexAccountClient,
    force: boolean,
    fallbackTargets: readonly { readonly harnessId: string; readonly harnessName: string }[] = [],
    installedChecked = false,
  ): Promise<void> => {
    if (disposed || client !== loadedClient) return;
    if (!installedChecked) await syncInstalledHarnesses(client);
    if (disposed || client !== loadedClient) return;
    if (!client.inspectHarnessAccount) {
      if (!client.listHarnessAccounts) return;
      try {
        const listed = await client.listHarnessAccounts(force ? { refresh: true } : {});
        if (disposed || client !== loadedClient) return;
        const grouped = new Map<string, RailQuotaAccountRow[]>();
        for (const row of listed.accounts) {
          if (!row.credits && !row.balance && !row.creditBalance) continue;
          const bucket = grouped.get(row.harnessId) ?? [];
          bucket.push(row);
          grouped.set(row.harnessId, bucket);
        }
        for (const [harnessId, rows] of grouped) {
          applyHarnessRows(harnessId, rows[0]?.harnessName ?? harnessId, rows);
        }
      } catch {
        /* Keep cached snapshots when legacy list fails. */
      }
      return;
    }

    const baseTargets =
      state.supportedHarnesses.length > 0 ? state.supportedHarnesses : fallbackTargets;
    const targets = [...baseTargets].sort((left, right) => {
      if (left.harnessId === "antigravity") return right.harnessId === "antigravity" ? 0 : 1;
      if (right.harnessId === "antigravity") return -1;
      return left.harnessId.localeCompare(right.harnessId);
    });
    for (const target of baseTargets) missingRefreshAttempts.delete(target.harnessId);
    const now = Date.now();
    const tasks: Promise<void>[] = [];
    let delayIndex = 0;
    for (const target of targets) {
      if (!discovery.includes(target.harnessId)) continue;
      if (!force) {
        const lastUpdated = state.updatedAtByHarness[target.harnessId] ?? 0;
        const rows = state.snapshotsByHarness[target.harnessId] ?? [];
        const directory = directoryAccountsByHarness.get(target.harnessId) ?? [];
        const missing = uncoveredDirectoryAccounts(rows, directory).length > 0;
        if (!missing && rows.length > 0 && now - lastUpdated < MIN_BACKGROUND_REFRESH_GAP_MS) {
          continue;
        }
      }
      const staggerMs = delayIndex * staggerDelayMs;
      delayIndex += 1;
      tasks.push(
        new Promise<void>((resolve) => {
          const run = () => {
            if (disposed || client !== loadedClient) {
              resolve();
              return;
            }
            void refreshSingleHarness(client, target.harnessId, force).finally(resolve);
          };
          if (staggerMs <= 0) {
            run();
          } else {
            ownerWindow.setTimeout(run, staggerMs);
          }
        }),
      );
    }
    await Promise.all(tasks);
  };

  /**
   * Re-check which installed Harnesses support quota inspection ONLY when plugin versions change
   * (e.g., after an update) or before the first persisted snapshot exists. Installation itself is
   * verified on every sync so an uninstalled Harness leaves the rail.
   */
  const syncCapabilitiesAndRefresh = async (client: RendererCodexAccountClient): Promise<void> => {
    if (client.listHarnessPlugins) {
      try {
        const listed = await client.listHarnessPlugins();
        if (disposed || client !== loadedClient) return;
        discovery = createHarnessDiscovery(listed.plugins);
        renderRail();
      } catch {
        /* Continue with persisted capability list if plugin discovery is unavailable. */
      }
    }

    const installedIds = await syncInstalledHarnesses(client);
    if (disposed || client !== loadedClient) return;

    const nextPlugins = discovery.plugins;
    const needsCapabilityCheck =
      state.supportedHarnesses.length === 0 ||
      (nextPlugins.length > 0 && hasPluginVersionsChanged(state.pluginVersions, nextPlugins));

    let fallbackTargets: readonly { readonly harnessId: string; readonly harnessName: string }[] =
      [];
    if (needsCapabilityCheck && client.listHarnessAccountSources) {
      try {
        const sourcesResult = await client.listHarnessAccountSources();
        if (disposed || client !== loadedClient) return;
        const visibleSources = sourcesResult.sources.filter(({ harnessId }) =>
          discovery.includes(harnessId),
        );
        const knownQuotaIds = new Set(
          Object.keys(state.snapshotsByHarness).filter(discovery.includes),
        );
        const reconciled = reconcileSupportedRailHarnesses({
          plugins: nextPlugins,
          sources: visibleSources,
          installedHarnessIds: installedIds,
          knownQuotaHarnessIds: knownQuotaIds,
        });
        if (reconciled.length > 0 || installedIds !== null) {
          const validIds = new Set(reconciled.map((entry) => entry.harnessId));
          const prunedSnapshots: Record<string, readonly RailQuotaAccountRow[]> = {};
          for (const [id, rows] of Object.entries(state.snapshotsByHarness)) {
            if (validIds.has(id)) prunedSnapshots[id] = rows;
          }
          state = {
            ...state,
            pluginVersions:
              nextPlugins.length > 0 ? pluginVersionMap(nextPlugins) : state.pluginVersions,
            supportedHarnesses: reconciled,
            snapshotsByHarness: prunedSnapshots,
          };
          persistState();
          renderRail();
        } else if (installedIds === null) {
          fallbackTargets = visibleSources;
        }
      } catch {
        /* Keep previously persisted supportedHarnesses if discovery fails. */
      }
    }

    if (disposed || client !== loadedClient) return;
    await refreshPinnedHarnesses(client, false, fallbackTargets, installedIds !== null);
    if (disposed || client !== loadedClient) return;
    void refreshCodexQuota(client, false);
  };

  const readQuotaAction = (event: Event): string | null => {
    const target = event.target instanceof Element ? event.target : null;
    const button = target?.closest<HTMLButtonElement>(`[${QUOTA_ACTION_ATTRIBUTE}]`);
    if (!button || button.disabled || !popover?.contains(button)) return null;
    return button.dataset.railQuotaAction ?? null;
  };

  const runQuotaAction = (action: string): void => {
    if (action === "accounts") {
      const opener = activeButton;
      if (!opener) return;
      closePopover();
      options.onOpenAccounts(opener);
      return;
    }
    if (action !== "refresh") return;
    const client = options.getAccountClient();
    if (!client) return;
    if (activeCodex) {
      void refreshCodexQuota(client, true);
      return;
    }
    if (!activeHarnessId) return;
    if (client.inspectHarnessAccount) {
      missingRefreshAttempts.delete(activeHarnessId);
      const pending = missingRefreshTimers.get(activeHarnessId);
      if (pending !== undefined) {
        ownerWindow.clearTimeout(pending);
        missingRefreshTimers.delete(activeHarnessId);
      }
      void refreshSingleHarness(client, activeHarnessId, true);
    } else {
      void refreshPinnedHarnesses(client, true);
    }
  };

  const ensureQuotaPopover = (): HTMLDivElement | null => {
    if (disposed || !ownerDocument.body) return null;
    if (!popover) {
      popover = ownerDocument.createElement("div");
      popover.setAttribute("data-codexplus-rail-quota-popover", "1");
      popover.setAttribute("role", "dialog");
      applyRendererPopoverChrome(popover);
      popover.style.position = "fixed";
      popover.style.zIndex = POPOVER_Z_INDEX;
      popover.style.padding = "12px 14px";
      popover.style.maxHeight = "min(460px, calc(100vh - 24px))";
      popover.style.overflowY = "auto";
      popover.style.fontSize = "12px";
      popover.style.lineHeight = "1.4";
      popover.style.setProperty("-webkit-app-region", "no-drag");
      popover.addEventListener("pointerenter", () => clearCloseTimer());
      popover.addEventListener("pointerleave", () => scheduleClose());
      popover.addEventListener("pointerup", (event) => {
        const action = readQuotaAction(event);
        if (!action) return;
        event.preventDefault();
        event.stopPropagation();
        quotaActionAt = Date.now();
        runQuotaAction(action);
      });
      popover.addEventListener("click", (event) => {
        const action = readQuotaAction(event);
        if (!action) return;
        event.preventDefault();
        event.stopPropagation();
        if (Date.now() - quotaActionAt < 500) return;
        runQuotaAction(action);
      });
      ownerDocument.body.append(popover);
    }
    return popover;
  };

  const renderPopoverContent = (group: HarnessQuotaGroup, anchor: HTMLButtonElement): void => {
    if (disposed || !ownerDocument.body) return;
    const messages = rendererSettingsMessages(locale);
    const panel = ensureQuotaPopover();
    if (!panel) return;
    const isRefreshingThis = refreshingHarnesses.has(group.harnessId);
    const monitor = state.monitorByHarness[group.harnessId];
    const currentAccount = currentAccountsByHarness.get(group.harnessId);
    const now = Date.now();
    const cachedCheckin = checkinDirectory?.groups
      .find((entry) => entry.harnessId === group.harnessId)
      ?.accounts.find((entry) => entry.dailyCheckin);
    const shownToday = visibleDailyCheckinToday(
      cachedCheckin?.dailyCheckin?.today,
      checkinLoadedAt,
      now,
    );
    const contentKey = [
      locale,
      group.harnessId,
      group.harnessName,
      isRefreshingThis ? "1" : "0",
      checkinBusy ? "1" : "0",
      checkinNotice ?? "",
      checkinError ?? "",
      cachedCheckin?.id ?? "",
      cachedCheckin?.dailyCheckin?.enabled ? "1" : "0",
      shownToday?.status ?? "",
      shownToday?.credits ?? "",
      shownToday?.nextAttemptAt ?? "",
      shownToday?.detail ?? "",
      monitor?.account ?? "",
      monitor?.window ?? "",
      currentAccount?.label ?? "",
      currentAccount?.detail ?? "",
      (directoryAccountsByHarness.get(group.harnessId) ?? []).map((entry) => entry.label).join(","),
      group.accounts
        .map((account) =>
          [
            account.email ?? account.label ?? "",
            account.plan ?? "",
            account.credits?.usedPercent ?? "",
            account.credits?.resetsAt ?? "",
            account.balance?.amount ?? "",
            account.creditBalance?.amount ?? "",
          ].join(","),
        )
        .join(";"),
    ].join("|");
    if (panel.dataset.railQuotaKey === contentKey && panel.childElementCount > 0) {
      positionPopover(anchor, panel);
      return;
    }
    panel.dataset.railQuotaKey = contentKey;
    panel.replaceChildren();
    const popoverButton = (label: string): HTMLButtonElement => {
      const button = ownerDocument.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.style.padding = "3px 8px";
      button.style.border = "1px solid color-mix(in srgb, currentColor 16%, transparent)";
      button.style.borderRadius = "7px";
      button.style.background = "transparent";
      button.style.color = "inherit";
      button.style.fontSize = "11px";
      button.style.cursor = "pointer";
      button.style.whiteSpace = "nowrap";
      return button;
    };
    const appendCheckinActions = (section: HTMLElement): void => {
      const directoryGroup = checkinDirectory?.groups.find(
        (entry) => entry.harnessId === group.harnessId,
      );
      const account =
        directoryGroup?.accounts.find((entry) => entry.dailyCheckin && entry.current) ??
        directoryGroup?.accounts.find((entry) => entry.dailyCheckin);
      if (!account?.dailyCheckin) return;
      const today = visibleDailyCheckinToday(
        account.dailyCheckin.today,
        checkinLoadedAt,
        Date.now(),
      );
      const row = ownerDocument.createElement("div");
      row.style.display = "flex";
      row.style.flexWrap = "wrap";
      row.style.alignItems = "center";
      row.style.gap = "6px";
      row.style.marginTop = "8px";

      const claim = popoverButton(messages.accountDailyCheckinNow);
      claim.disabled = checkinBusy || !dailyCheckinClaimable(today);
      claim.style.opacity = claim.disabled ? "0.45" : "1";
      const startClaim = (): void => {
        const client = options.getAccountClient();
        const claimCheckin = client?.setHarnessDailyCheckin;
        const parsed = harnessIdSchema.safeParse(group.harnessId);
        if (!client || !claimCheckin || !parsed.success || checkinBusy) {
          if (!checkinBusy) {
            checkinNotice = null;
            checkinError = messages.accountDailyCheckinStatuses.unavailable.replace(
              "{harness}",
              group.harnessName,
            );
            renderPopoverContent(group, anchor);
          }
          return;
        }
        const request = ++checkinRequest;
        checkinBusy = true;
        checkinError = null;
        checkinNotice = messages.accountDailyCheckinStatuses.pending;
        const task = claimCheckin({
          harnessId: parsed.data,
          accountId: account.id,
          claim: true,
        });
        renderPopoverContent(group, anchor);
        void Promise.resolve(task)
          .then((result) => {
            if (disposed || request !== checkinRequest) return;
            checkinDirectory = result;
            checkinLoadedAt = Date.now();
            return refreshSingleHarness(client, group.harnessId, true);
          })
          .catch((error: unknown) => {
            if (request !== checkinRequest) return;
            checkinError =
              error instanceof Error ? error.message : messages.accountDailyCheckinIdle;
          })
          .finally(() => {
            if (request !== checkinRequest) return;
            checkinBusy = false;
            checkinNotice = null;
            const current = buildGroups().find((entry) => entry.harnessId === group.harnessId);
            if (current && activeButton) renderPopoverContent(current, activeButton);
          });
      };
      claim.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        startClaim();
      });

      const status = popoverButton(messages.accountDailyCheckinStatusAction);
      status.disabled = checkinBusy;
      status.style.opacity = status.disabled ? "0.45" : "1";
      status.addEventListener("click", (event) => {
        event.stopPropagation();
        void reloadCheckinDirectory(true);
      });

      const detail = ownerDocument.createElement("span");
      detail.textContent =
        checkinNotice ??
        checkinError ??
        formatDailyCheckinStatus(messages, group.harnessName, account.dailyCheckin.enabled, today);
      detail.style.flex = "1 1 100%";
      detail.style.fontSize = "11px";
      detail.style.color = "color-mix(in srgb, currentColor 62%, transparent)";
      row.append(claim, status, detail);
      section.append(row);
    };
    panel.setAttribute(
      "aria-label",
      `${group.harnessName} ${messages.accountCreditsRemainingQuota}`,
    );

    const header = ownerDocument.createElement("div");
    header.style.display = "flex";
    header.style.alignItems = "center";
    header.style.justifyContent = "space-between";
    header.style.gap = "8px";
    header.style.marginBottom = "10px";

    const titleWrap = ownerDocument.createElement("div");
    titleWrap.style.display = "flex";
    titleWrap.style.alignItems = "center";
    titleWrap.style.gap = "6px";
    titleWrap.style.minWidth = "0";
    const iconSpan = ownerDocument.createElement("span");
    iconSpan.style.display = "inline-flex";
    iconSpan.style.alignItems = "center";
    iconSpan.style.flex = "none";
    iconSpan.append(
      createRendererAgentIcon(group.harnessId, 16, ownerDocument, pluginFor(group.harnessId)),
    );
    const title = ownerDocument.createElement("strong");
    title.textContent = group.harnessName;
    title.style.fontSize = "13px";
    title.style.fontWeight = "600";
    title.style.overflow = "hidden";
    title.style.textOverflow = "ellipsis";
    title.style.whiteSpace = "nowrap";
    titleWrap.append(iconSpan, title);

    const actions = ownerDocument.createElement("div");
    actions.style.display = "inline-flex";
    actions.style.alignItems = "center";
    actions.style.gap = "4px";
    actions.style.flex = "none";

    const refreshBtn = popoverButton(messages.accountCreditsRefresh);
    refreshBtn.setAttribute(QUOTA_ACTION_ATTRIBUTE, "refresh");
    refreshBtn.title = messages.accountCreditsRefresh;
    refreshBtn.setAttribute("aria-label", messages.accountCreditsRefresh);
    refreshBtn.disabled = isRefreshingThis;
    refreshBtn.style.display = "inline-flex";
    refreshBtn.style.alignItems = "center";
    refreshBtn.style.gap = "4px";
    refreshBtn.style.opacity = isRefreshingThis ? "0.45" : "1";
    refreshBtn.style.cursor = isRefreshingThis ? "default" : "pointer";
    refreshBtn.prepend(createRendererSettingsIcon("refresh", 14));

    const accountsBtn = popoverButton(messages.externalAgentManageAccounts);
    accountsBtn.setAttribute(QUOTA_ACTION_ATTRIBUTE, "accounts");

    actions.append(refreshBtn, accountsBtn);
    header.append(titleWrap, actions);
    panel.append(header);

    const directory = directoryAccountsByHarness.get(group.harnessId) ?? [];
    const pendingAccounts = uncoveredDirectoryAccounts(group.accounts, directory);
    const showsMultipleAccounts = group.accounts.length + pendingAccounts.length > 1;
    const targetAccount = monitoredAccount(group, monitor, currentAccount);
    const targetWindow = targetAccount?.credits
      ? monitoredWindow(extractQuotaWindows(targetAccount.credits, locale), monitor)
      : undefined;
    const monitorOptions: Array<{ value: string; label: string }> = [];
    for (const account of group.accounts) {
      const identity = account.email ?? account.label ?? account.directoryAccountId;
      if (!identity) continue;
      const allWindows = account.credits ? extractQuotaWindows(account.credits, locale) : [];
      const meaningful = allWindows.filter(
        (window) => window.limit === undefined || window.limit > 0,
      );
      const windows = meaningful.length > 0 ? meaningful : allWindows;
      const prefix = showsMultipleAccounts ? `${identity} · ` : "";
      if (windows.length === 0) {
        monitorOptions.push({
          value: JSON.stringify({ account: identity, window: "" }),
          label: identity,
        });
        continue;
      }
      for (const window of windows) {
        monitorOptions.push({
          value: JSON.stringify({ account: identity, window: window.key }),
          label: `${prefix}${window.label}`,
        });
      }
    }
    if (monitorOptions.length > 1) {
      const monitorRow = ownerDocument.createElement("div");
      monitorRow.style.display = "flex";
      monitorRow.style.alignItems = "center";
      monitorRow.style.gap = "6px";
      monitorRow.style.marginBottom = "8px";

      const monitorLabel = ownerDocument.createElement("span");
      monitorLabel.textContent = messages.railQuotaMonitorLabel;
      monitorLabel.title = messages.railQuotaMonitorHint;
      monitorLabel.style.flex = "none";
      monitorLabel.style.fontSize = "11px";
      monitorLabel.style.color = "color-mix(in srgb, currentColor 62%, transparent)";

      const select = ownerDocument.createElement("select");
      select.dataset.railQuotaMonitor = group.harnessId;
      select.title = messages.railQuotaMonitorHint;
      select.style.flex = "1";
      select.style.minWidth = "0";
      select.style.padding = "2px 4px";
      select.style.border = "1px solid color-mix(in srgb, currentColor 16%, transparent)";
      select.style.borderRadius = "6px";
      select.style.background = "transparent";
      select.style.color = "inherit";
      select.style.fontSize = "11px";

      const autoOption = ownerDocument.createElement("option");
      autoOption.value = "";
      autoOption.textContent = messages.railQuotaMonitorAuto;
      select.append(autoOption);
      for (const option of monitorOptions) {
        const element = ownerDocument.createElement("option");
        element.value = option.value;
        element.textContent = option.label;
        select.append(element);
      }
      const selectedValue = monitor
        ? JSON.stringify({ account: monitor.account, window: monitor.window })
        : "";
      select.value = monitorOptions.some((option) => option.value === selectedValue)
        ? selectedValue
        : "";
      select.addEventListener("change", () => {
        const next = select.value === "" ? undefined : parseMonitorValue(select.value);
        const nextMonitors = { ...state.monitorByHarness };
        if (next) nextMonitors[group.harnessId] = next;
        else Reflect.deleteProperty(nextMonitors, group.harnessId);
        state = { ...state, monitorByHarness: nextMonitors };
        persistState();
        renderRail();
      });

      monitorRow.append(monitorLabel, select);
      panel.append(monitorRow);
    }

    const section = ownerDocument.createElement("div");
    if (group.accounts.length === 0) {
      const emptyEl = ownerDocument.createElement("div");
      emptyEl.textContent = isRefreshingThis
        ? locale === "zh-CN"
          ? "正在后台刷新额度…"
          : "Refreshing quota…"
        : locale === "zh-CN"
          ? "暂无可用额度数据，可点击右上角刷新重试"
          : "No quota data available yet. Click refresh to retry.";
      emptyEl.style.fontSize = "11.5px";
      emptyEl.style.color = "color-mix(in srgb, currentColor 62%, transparent)";
      emptyEl.style.padding = "4px 0 2px";
      section.append(emptyEl);
      appendCheckinActions(section);
      panel.append(section);
      positionPopover(anchor, panel);
      return;
    }

    group.accounts.forEach((account, index) => {
      const block = ownerDocument.createElement("div");
      if (index > 0) {
        block.style.marginTop = "8px";
        block.style.paddingTop = "8px";
        block.style.borderTop = "1px dashed color-mix(in srgb, currentColor 11%, transparent)";
      }

      const identityLabel = account.email ?? account.label;
      if (identityLabel || account.plan || showsMultipleAccounts) {
        const acctHeader = ownerDocument.createElement("div");
        acctHeader.style.display = "flex";
        acctHeader.style.alignItems = "center";
        acctHeader.style.flexWrap = "wrap";
        acctHeader.style.gap = "6px";
        acctHeader.style.marginBottom = "6px";

        const acctName = ownerDocument.createElement("span");
        acctName.textContent = identityLabel ?? group.harnessName;
        acctName.style.fontSize = "11.5px";
        acctName.style.fontWeight = "550";
        acctName.style.overflow = "hidden";
        acctName.style.textOverflow = "ellipsis";
        acctName.style.whiteSpace = "nowrap";
        acctName.style.maxWidth = "190px";
        acctName.title = identityLabel ?? group.harnessName;
        acctHeader.append(acctName);

        if (account.plan) {
          const planBadge = ownerDocument.createElement("span");
          planBadge.textContent = account.plan;
          planBadge.style.padding = "0 5px";
          planBadge.style.fontSize = "10px";
          planBadge.style.border = "1px solid color-mix(in srgb, currentColor 18%, transparent)";
          planBadge.style.borderRadius = "5px";
          planBadge.style.color = "color-mix(in srgb, currentColor 68%, transparent)";
          acctHeader.append(planBadge);
        }

        const isCurrentAccount = currentAccount
          ? rowMatchesDirectoryAccount(account, currentAccount)
          : index === 0;
        if (showsMultipleAccounts && isCurrentAccount) {
          const currentBadge = ownerDocument.createElement("span");
          currentBadge.textContent = messages.externalAgentAccountCurrent;
          currentBadge.style.padding = "0 5px";
          currentBadge.style.fontSize = "10px";
          currentBadge.style.border = "1px solid color-mix(in srgb, currentColor 18%, transparent)";
          currentBadge.style.borderRadius = "999px";
          currentBadge.style.color = "color-mix(in srgb, currentColor 76%, transparent)";
          acctHeader.append(currentBadge);
        }
        block.append(acctHeader);
      }

      if (account.credits) {
        const allWindows = extractQuotaWindows(account.credits, locale);
        const meaningfulWindows = allWindows.filter(
          (window) => window.limit === undefined || window.limit > 0,
        );
        const windows = meaningfulWindows.length > 0 ? meaningfulWindows : allWindows;
        const list = ownerDocument.createElement("div");
        list.style.display = "flex";
        list.style.flexDirection = "column";
        list.style.gap = "7px";

        for (const win of windows) {
          const item = ownerDocument.createElement("div");
          item.style.display = "flex";
          item.style.flexDirection = "column";
          item.style.gap = "3px";

          const topRow = ownerDocument.createElement("div");
          topRow.style.display = "flex";
          topRow.style.alignItems = "baseline";
          topRow.style.justifyContent = "space-between";
          topRow.style.gap = "10px";

          const labelWrap = ownerDocument.createElement("span");
          labelWrap.style.display = "inline-flex";
          labelWrap.style.alignItems = "center";
          labelWrap.style.gap = "4px";
          labelWrap.style.minWidth = "0";

          const labelEl = ownerDocument.createElement("span");
          labelEl.textContent = win.label;
          labelEl.style.fontSize = "11px";
          labelEl.style.color = "color-mix(in srgb, currentColor 72%, transparent)";
          labelEl.style.overflow = "hidden";
          labelEl.style.textOverflow = "ellipsis";
          labelEl.style.whiteSpace = "nowrap";
          labelEl.style.minWidth = "0";
          labelWrap.append(labelEl);

          if (account === targetAccount && win.key === targetWindow?.key) {
            const monitorBadge = ownerDocument.createElement("span");
            monitorBadge.textContent = messages.railQuotaMonitorBadge;
            monitorBadge.style.padding = "0 4px";
            monitorBadge.style.fontSize = "9px";
            monitorBadge.style.borderRadius = "999px";
            monitorBadge.style.border =
              "1px solid color-mix(in srgb, currentColor 22%, transparent)";
            monitorBadge.style.color = "color-mix(in srgb, currentColor 68%, transparent)";
            monitorBadge.style.flex = "none";
            labelWrap.append(monitorBadge);
          }

          const emptyCap = win.limit === 0;
          const remaining = emptyCap ? 0 : Math.min(100, Math.max(0, 100 - win.usedPercent));
          const tone: RendererCreditsTone | "neutral" = emptyCap
            ? "neutral"
            : rendererCreditsTone(win.usedPercent);

          const rightWrap = ownerDocument.createElement("span");
          rightWrap.style.display = "inline-flex";
          rightWrap.style.alignItems = "baseline";
          rightWrap.style.gap = "6px";
          rightWrap.style.flex = "none";
          rightWrap.style.fontVariantNumeric = "tabular-nums";

          if (win.resetsAt) {
            const countdown = formatAccountCreditsCompactCountdown(win.resetsAt, locale);
            if (countdown) {
              const cdEl = ownerDocument.createElement("span");
              cdEl.textContent = countdown;
              cdEl.title = formatRendererCreditsReset(win.resetsAt, new Date(), locale);
              cdEl.style.fontSize = "10px";
              cdEl.style.color = "color-mix(in srgb, currentColor 55%, transparent)";
              rightWrap.append(cdEl);
            }
          }

          const pctEl = ownerDocument.createElement("strong");
          pctEl.textContent = emptyCap ? "—" : formatRendererCreditsPercent(remaining);
          pctEl.style.fontSize = "11.5px";
          pctEl.style.fontWeight = "600";
          if (tone === "warn" || tone === "hot") {
            pctEl.style.color = toneColor(tone);
          }
          rightWrap.append(pctEl);
          topRow.append(labelWrap, rightWrap);

          const track = ownerDocument.createElement("div");
          track.style.height = "4px";
          track.style.borderRadius = "999px";
          track.style.background = "color-mix(in srgb, currentColor 15%, transparent)";
          track.style.overflow = "hidden";
          const fill = ownerDocument.createElement("span");
          fill.style.display = "block";
          fill.style.height = "100%";
          fill.style.borderRadius = "inherit";
          fill.style.width = `${remaining}%`;
          fill.style.background = toneColor(tone);
          track.append(fill);

          item.append(topRow, track);

          if (win.limit !== undefined && win.used !== undefined) {
            const remainingUnits = Math.max(0, win.limit - win.used);
            const sub = ownerDocument.createElement("div");
            sub.textContent = `${remainingUnits} / ${win.limit}${win.unit ? ` ${win.unit}` : ""}`;
            sub.style.fontSize = "10px";
            sub.style.color = "color-mix(in srgb, currentColor 55%, transparent)";
            sub.style.textAlign = "right";
            sub.style.fontVariantNumeric = "tabular-nums";
            item.append(sub);
          }

          list.append(item);
        }
        block.append(list);
      } else if (account.balance) {
        const balanceEl = ownerDocument.createElement("div");
        balanceEl.style.display = "flex";
        balanceEl.style.alignItems = "baseline";
        balanceEl.style.justifyContent = "space-between";
        const amount = ownerDocument.createElement("strong");
        amount.textContent = `${account.balance.currency} ${account.balance.amount.toFixed(2)}`;
        amount.style.fontSize = "13px";
        const caption = ownerDocument.createElement("span");
        caption.textContent = account.balance.label
          ? `${account.balance.label} · ${messages.accountBalanceRemaining}`
          : messages.accountBalanceRemaining;
        caption.style.fontSize = "11px";
        caption.style.color = "color-mix(in srgb, currentColor 62%, transparent)";
        balanceEl.append(amount, caption);
        block.append(balanceEl);
      } else if (account.creditBalance) {
        const balanceEl = ownerDocument.createElement("div");
        balanceEl.style.display = "flex";
        balanceEl.style.alignItems = "baseline";
        balanceEl.style.justifyContent = "space-between";
        const amount = ownerDocument.createElement("strong");
        amount.textContent = String(account.creditBalance.amount);
        amount.style.fontSize = "13px";
        const caption = ownerDocument.createElement("span");
        caption.textContent = messages.accountCreditsRemaining;
        caption.style.fontSize = "11px";
        caption.style.color = "color-mix(in srgb, currentColor 62%, transparent)";
        balanceEl.append(amount, caption);
        block.append(balanceEl);

        const [nearest] = upcomingCreditExpirations(account.creditBalance);
        if (nearest) {
          const expiry = createCreditExpirationRenderer(ownerDocument, messages)(nearest);
          expiry.style.display = "block";
          expiry.style.marginTop = "3px";
          expiry.style.fontSize = "11px";
          expiry.style.color = caption.style.color;
          block.append(expiry);
        }
      }

      section.append(block);
    });

    pendingAccounts.forEach((entry, index) => {
      const block = ownerDocument.createElement("div");
      if (group.accounts.length > 0 || index > 0) {
        block.style.marginTop = "8px";
        block.style.paddingTop = "8px";
        block.style.borderTop = "1px dashed color-mix(in srgb, currentColor 11%, transparent)";
      }
      const acctName = ownerDocument.createElement("div");
      acctName.textContent = entry.label;
      acctName.title = entry.label;
      acctName.style.fontSize = "11.5px";
      acctName.style.fontWeight = "550";
      acctName.style.overflow = "hidden";
      acctName.style.textOverflow = "ellipsis";
      acctName.style.whiteSpace = "nowrap";
      const pending = ownerDocument.createElement("div");
      pending.textContent = locale === "zh-CN" ? "正在获取额度…" : "Fetching quota…";
      pending.style.marginTop = "4px";
      pending.style.fontSize = "11px";
      pending.style.color = "color-mix(in srgb, currentColor 55%, transparent)";
      block.append(acctName, pending);
      section.append(block);
    });

    appendCheckinActions(section);
    panel.append(section);
    positionPopover(anchor, panel);
  };

  const reloadCheckinDirectory = async (interactive: boolean): Promise<void> => {
    const list = options.getAccountClient()?.listHarnessAccountDirectory;
    if (!list) return;
    const request = ++checkinRequest;
    if (interactive) {
      checkinBusy = true;
      checkinError = null;
      const current = buildGroups().find((entry) => entry.harnessId === activeHarnessId);
      if (current && activeButton) renderPopoverContent(current, activeButton);
    }
    try {
      const result = await list();
      if (disposed || request !== checkinRequest) return;
      checkinDirectory = result;
      checkinLoadedAt = Date.now();
    } catch (error) {
      if (request !== checkinRequest) return;
      if (interactive) {
        checkinError =
          error instanceof Error
            ? error.message
            : rendererSettingsMessages(locale).accountDailyCheckinIdle;
      }
    } finally {
      if (request === checkinRequest) checkinBusy = false;
    }
    if (disposed || request !== checkinRequest || !activeButton) return;
    const current = buildGroups().find((entry) => entry.harnessId === activeHarnessId);
    if (current) renderPopoverContent(current, activeButton);
  };

  const openPopoverFor = (
    group: HarnessQuotaGroup,
    button: HTMLButtonElement,
    pin: boolean,
  ): void => {
    clearCloseTimer();
    activeCodex = false;
    activeHarnessId = group.harnessId;
    activeButton = button;
    pinned = pin;
    renderPopoverContent(group, button);
    updateButtonEmphasis();
    if (!checkinDirectory || checkinDirectoryStale(checkinLoadedAt, Date.now())) {
      void reloadCheckinDirectory(false);
    }
  };

  const renderCodexPopover = (quota: CodexRailQuota, anchor: HTMLButtonElement): void => {
    const panel = ensureQuotaPopover();
    if (!panel) return;
    const messages = rendererSettingsMessages(locale);
    const contentKey = [
      "codex",
      locale,
      state.codexMonitorWindow,
      quota.title,
      quota.refreshing ? "1" : "0",
      quota.observedAt ?? "",
      quota.credits?.usedPercent ?? "",
      quota.credits?.resetsAt ?? "",
      quota.credits?.resetCredits?.availableCount ?? "",
      (quota.credits?.resetCredits?.expiresAt ?? []).join(","),
      (quota.credits?.productUsage ?? [])
        .map((product) => `${product.usagePercent}:${product.resetsAt ?? ""}`)
        .join(";"),
    ].join("|");
    if (panel.dataset.railQuotaKey === contentKey && panel.childElementCount > 0) {
      positionPopover(anchor, panel);
      return;
    }
    panel.dataset.railQuotaKey = contentKey;
    panel.replaceChildren();
    panel.setAttribute("aria-label", quota.title);

    const header = ownerDocument.createElement("div");
    header.style.display = "flex";
    header.style.alignItems = "center";
    header.style.justifyContent = "space-between";
    header.style.gap = "8px";
    header.style.marginBottom = "10px";
    const titleWrap = ownerDocument.createElement("div");
    titleWrap.style.display = "flex";
    titleWrap.style.alignItems = "center";
    titleWrap.style.gap = "6px";
    titleWrap.style.minWidth = "0";
    const iconSpan = ownerDocument.createElement("span");
    iconSpan.style.display = "inline-flex";
    iconSpan.append(createRendererAgentIcon("codex", 16, ownerDocument));
    const title = ownerDocument.createElement("strong");
    title.textContent = quota.title;
    title.style.fontSize = "13px";
    title.style.fontWeight = "600";
    titleWrap.append(iconSpan, title);

    const actionButton = (label: string, action: string): HTMLButtonElement => {
      const button = ownerDocument.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.setAttribute(QUOTA_ACTION_ATTRIBUTE, action);
      button.setAttribute("aria-label", label);
      button.style.display = "inline-flex";
      button.style.alignItems = "center";
      button.style.gap = "4px";
      button.style.padding = "3px 8px";
      button.style.border = "1px solid color-mix(in srgb, currentColor 16%, transparent)";
      button.style.borderRadius = "7px";
      button.style.background = "transparent";
      button.style.color = "inherit";
      button.style.fontSize = "11px";
      button.style.cursor = "pointer";
      button.style.whiteSpace = "nowrap";
      return button;
    };
    const refreshBtn = actionButton(messages.accountCreditsRefresh, "refresh");
    refreshBtn.disabled = quota.refreshing;
    refreshBtn.style.opacity = quota.refreshing ? "0.45" : "1";
    refreshBtn.prepend(createRendererSettingsIcon("refresh", 14));
    const accountsBtn = actionButton(messages.externalAgentManageAccounts, "accounts");
    const actions = ownerDocument.createElement("div");
    actions.style.display = "inline-flex";
    actions.style.alignItems = "center";
    actions.style.gap = "4px";
    actions.append(refreshBtn, accountsBtn);
    header.append(titleWrap, actions);
    panel.append(header);

    const codexWindows = codexQuotaWindows(quota.credits, locale);
    const seenWindowKeys = new Set<string>();
    const monitorChoices = codexWindows.filter((window) => {
      if (seenWindowKeys.has(window.key)) return false;
      seenWindowKeys.add(window.key);
      return true;
    });
    if (monitorChoices.length > 1) {
      const monitorRow = ownerDocument.createElement("div");
      monitorRow.style.display = "flex";
      monitorRow.style.alignItems = "center";
      monitorRow.style.gap = "6px";
      monitorRow.style.marginBottom = "8px";
      const monitorLabel = ownerDocument.createElement("span");
      monitorLabel.textContent = messages.railQuotaMonitorLabel;
      monitorLabel.title = messages.railQuotaMonitorHint;
      monitorLabel.style.flex = "none";
      monitorLabel.style.fontSize = "11px";
      monitorLabel.style.color = "color-mix(in srgb, currentColor 62%, transparent)";
      const select = ownerDocument.createElement("select");
      select.dataset.railQuotaMonitor = "codex";
      select.title = messages.railQuotaMonitorHint;
      select.style.flex = "1";
      select.style.minWidth = "0";
      select.style.padding = "2px 4px";
      select.style.border = "1px solid color-mix(in srgb, currentColor 16%, transparent)";
      select.style.borderRadius = "6px";
      select.style.background = "transparent";
      select.style.color = "inherit";
      select.style.fontSize = "11px";
      const autoOption = ownerDocument.createElement("option");
      autoOption.value = "";
      autoOption.textContent = messages.railQuotaMonitorAutoWindow;
      select.append(autoOption);
      for (const window of monitorChoices) {
        const option = ownerDocument.createElement("option");
        option.value = window.key;
        option.textContent = window.label;
        select.append(option);
      }
      select.value = monitorChoices.some((window) => window.key === state.codexMonitorWindow)
        ? state.codexMonitorWindow
        : "";
      select.addEventListener("change", () => {
        state = { ...state, codexMonitorWindow: select.value };
        persistState();
        renderRail();
      });
      monitorRow.append(monitorLabel, select);
      panel.append(monitorRow);
    }

    appendCodexQuotaDetails(ownerDocument, panel, quota, locale, {
      ...(state.codexMonitorWindow ? { monitoredKey: state.codexMonitorWindow } : {}),
      monitoredBadge: messages.railQuotaMonitorBadge,
    });
    positionPopover(anchor, panel);
  };

  const renderRail = (): void => {
    if (disposed) return;
    if (dragController?.isDragging) {
      renderPendingAfterDrag = true;
      return;
    }
    renderPendingAfterDrag = false;
    const externalGroups = buildGroups();
    const insertion = findRailQuotaInsertionPoint(ownerDocument);
    const sidebarCodex = insertion?.layout === "sidebar" ? codexRail : null;
    if (externalGroups.length === 0 && !sidebarCodex) {
      lastRailRenderKey = null;
      closePopover();
      if (root) {
        root.replaceChildren();
        root.style.display = "none";
      }
      return;
    }

    if (!insertion) {
      lastRailRenderKey = null;
      root?.remove();
      closePopover();
      return;
    }

    if (!root) {
      for (const duplicate of ownerDocument.querySelectorAll(`[${RAIL_QUOTA_ATTRIBUTE}]`)) {
        duplicate.remove();
      }
      root = ownerDocument.createElement("div");
      root.setAttribute(RAIL_QUOTA_ATTRIBUTE, "navigation-rail");
      root.style.display = "flex";
      root.style.flexDirection = "column";
      root.style.alignItems = "center";
      root.style.gap = "4px";
      root.style.flex = "0 0 auto";
      root.style.overflow = "visible";
      dragController = attachRailQuotaDrag({
        root,
        ownerWindow,
        onDragStart: () => {
          closePopover();
        },
        onDragEnd: (result) => {
          if (disposed) return;
          if (result && result.targetIndex !== result.fromIndex) {
            commitReorder(result.draggedId, result.targetIndex);
          } else if (renderPendingAfterDrag) {
            renderRail();
          } else {
            updateButtonEmphasis();
          }
        },
      });
    }
    const sidebar = insertion.layout === "sidebar";
    root.style.display = "flex";
    root.style.flexDirection = sidebar ? "row" : "column";
    root.style.flexWrap = sidebar ? "wrap" : "nowrap";
    root.style.justifyContent = sidebar ? "flex-start" : "center";
    root.style.alignItems = "center";
    root.style.width = sidebar ? "100%" : "";
    root.style.boxSizing = sidebar ? "border-box" : "";
    root.style.padding = sidebar ? "4px 8px 8px" : "0";
    root.style.marginTop = sidebar ? "4px" : insertion.insideFooter ? "0" : "auto";
    root.style.marginBottom = sidebar ? "0" : insertion.insideFooter ? "2px" : "8px";

    if (root.parentElement !== insertion.parent) {
      insertion.parent.insertBefore(root, insertion.before);
      lastRailRenderKey = null;
    }

    const codexSummary = sidebarCodex
      ? codexRingSummary(sidebarCodex, locale, state.codexMonitorWindow)
      : null;
    const codexKey =
      sidebarCodex && codexSummary
        ? [
            sidebarCodex.title,
            sidebarCodex.refreshing ? "1" : "0",
            sidebarCodex.observedAt ?? "",
            sidebarCodex.credits?.usedPercent ?? "",
            sidebarCodex.credits?.resetCredits?.availableCount ?? "",
            state.codexMonitorWindow,
            codexSummary.remainingPercent,
            codexSummary.summaryText,
          ].join(":")
        : "";
    const renderKey = [
      locale,
      codexKey,
      ...externalGroups.map((group) => {
        const directory = directoryAccountsByHarness.get(group.harnessId) ?? [];
        const summary = primaryRingSummary(
          group,
          locale,
          state.monitorByHarness[group.harnessId],
          currentAccountsByHarness.get(group.harnessId),
          directory,
        );
        const plugin = pluginFor(group.harnessId);
        return [
          group.harnessId,
          group.harnessName,
          summary.remainingPercent,
          summary.tone,
          summary.summaryText,
          group.accounts.length + uncoveredDirectoryAccounts(group.accounts, directory).length,
          directory.map((entry) => entry.label).join(","),
          refreshingHarnesses.has(group.harnessId) ? "1" : "0",
          plugin?.icon?.length ?? 0,
          state.updatedAtByHarness[group.harnessId] ?? 0,
          state.monitorByHarness[group.harnessId]?.account ?? "",
          state.monitorByHarness[group.harnessId]?.window ?? "",
        ].join(":");
      }),
    ].join("|");

    const buttonCount = externalGroups.length + (sidebarCodex ? 1 : 0);
    if (renderKey === lastRailRenderKey && root.childElementCount === buttonCount) {
      updateButtonEmphasis();
      if (activeCodex && activeButton && popover && sidebarCodex) {
        renderCodexPopover(sidebarCodex, activeButton);
      } else if (activeHarnessId && activeButton && popover) {
        const activeGroup = externalGroups.find((group) => group.harnessId === activeHarnessId);
        if (activeGroup) renderPopoverContent(activeGroup, activeButton);
      }
      return;
    }
    lastRailRenderKey = renderKey;

    root.replaceChildren();
    let refreshedAnchor: HTMLButtonElement | null = null;
    let refreshedGroup: HarnessQuotaGroup | null = null;
    let refreshedCodex: HTMLButtonElement | null = null;

    if (sidebarCodex) {
      const summary =
        codexSummary ?? codexRingSummary(sidebarCodex, locale, state.codexMonitorWindow);
      const button = ownerDocument.createElement("button");
      button.type = "button";
      button.setAttribute(CODEX_QUOTA_BUTTON_ATTRIBUTE, "1");
      button.title = summary.summaryText;
      button.setAttribute("aria-label", summary.summaryText);
      button.setAttribute("aria-haspopup", "dialog");
      button.setAttribute("aria-expanded", String(activeCodex));
      button.style.position = "relative";
      button.style.display = "inline-flex";
      button.style.alignItems = "center";
      button.style.justifyContent = "center";
      button.style.flex = "0 0 auto";
      button.style.width = "36px";
      button.style.height = "36px";
      button.style.padding = "0";
      button.style.border = "0";
      button.style.borderRadius = "12.5px";
      button.style.background = activeCodex ? RAIL_ICON_HOVER_BACKGROUND : "transparent";
      button.style.color = activeCodex ? RAIL_ICON_HOVER_COLOR : RAIL_ICON_COLOR;
      button.style.cursor = "pointer";
      button.style.outlineOffset = "2px";
      button.style.userSelect = "none";
      button.style.setProperty("-webkit-app-region", "no-drag");
      button.draggable = false;
      const ringWrap = ownerDocument.createElement("span");
      ringWrap.style.position = "relative";
      ringWrap.style.display = "inline-flex";
      ringWrap.style.alignItems = "center";
      ringWrap.style.justifyContent = "center";
      ringWrap.style.width = `${RING_SIZE}px`;
      ringWrap.style.height = `${RING_SIZE}px`;
      ringWrap.append(createRingSvg(ownerDocument, summary.remainingPercent, summary.tone));
      const iconWrap = ownerDocument.createElement("span");
      iconWrap.style.position = "absolute";
      iconWrap.style.inset = "0";
      iconWrap.style.display = "inline-flex";
      iconWrap.style.alignItems = "center";
      iconWrap.style.justifyContent = "center";
      iconWrap.style.pointerEvents = "none";
      iconWrap.append(createRendererAgentIcon("codex", 14, ownerDocument));
      ringWrap.append(iconWrap);
      button.append(ringWrap);
      const openCodex = (pin: boolean): void => {
        if (!codexRail) return;
        clearCloseTimer();
        activeHarnessId = null;
        activeCodex = true;
        activeButton = button;
        pinned = pin;
        renderCodexPopover(codexRail, button);
        updateButtonEmphasis();
      };
      button.addEventListener("pointerenter", () => {
        if (dragController?.isDragging || pinned) return;
        openCodex(false);
      });
      button.addEventListener("pointerleave", () => {
        if (dragController?.isDragging) return;
        scheduleClose();
      });
      button.addEventListener("click", (event) => {
        if (dragController?.consumeSuppressedClick()) {
          event.stopPropagation();
          event.preventDefault();
          return;
        }
        event.stopPropagation();
        if (pinned && activeCodex) closePopover();
        else openCodex(true);
      });
      if (activeCodex) refreshedCodex = button;
      root.append(button);
    }

    for (const group of externalGroups) {
      const directory = directoryAccountsByHarness.get(group.harnessId) ?? [];
      const summary = primaryRingSummary(
        group,
        locale,
        state.monitorByHarness[group.harnessId],
        currentAccountsByHarness.get(group.harnessId),
        directory,
      );
      const visibleAccounts =
        group.accounts.length + uncoveredDirectoryAccounts(group.accounts, directory).length;
      const button = ownerDocument.createElement("button");
      button.type = "button";
      button.dataset.railQuotaHarness = group.harnessId;
      button.title = summary.summaryText;
      button.setAttribute("aria-label", summary.summaryText);
      button.setAttribute("aria-haspopup", "dialog");
      button.setAttribute("aria-expanded", String(activeHarnessId === group.harnessId));
      button.style.position = "relative";
      button.style.display = "inline-flex";
      button.style.alignItems = "center";
      button.style.justifyContent = "center";
      button.style.flex = "0 0 auto";
      button.style.width = "36px";
      button.style.height = "36px";
      button.style.padding = "0";
      button.style.border = "0";
      button.style.borderRadius = "12.5px";
      button.style.background =
        activeHarnessId === group.harnessId ? RAIL_ICON_HOVER_BACKGROUND : "transparent";
      button.style.color =
        activeHarnessId === group.harnessId ? RAIL_ICON_HOVER_COLOR : RAIL_ICON_COLOR;
      button.style.cursor = "pointer";
      button.style.outlineOffset = "2px";
      button.style.userSelect = "none";
      button.style.touchAction = externalGroups.length > 1 ? "none" : "auto";
      button.style.setProperty("-webkit-app-region", "no-drag");
      button.draggable = false;

      const ringWrap = ownerDocument.createElement("span");
      ringWrap.style.position = "relative";
      ringWrap.style.display = "inline-flex";
      ringWrap.style.alignItems = "center";
      ringWrap.style.justifyContent = "center";
      ringWrap.style.width = `${RING_SIZE}px`;
      ringWrap.style.height = `${RING_SIZE}px`;
      ringWrap.append(createRingSvg(ownerDocument, summary.remainingPercent, summary.tone));

      const iconWrap = ownerDocument.createElement("span");
      iconWrap.style.position = "absolute";
      iconWrap.style.inset = "0";
      iconWrap.style.display = "inline-flex";
      iconWrap.style.alignItems = "center";
      iconWrap.style.justifyContent = "center";
      iconWrap.style.pointerEvents = "none";
      iconWrap.append(
        createRendererAgentIcon(group.harnessId, 14, ownerDocument, pluginFor(group.harnessId)),
      );
      ringWrap.append(iconWrap);
      button.append(ringWrap);

      if (visibleAccounts > 1) {
        const countDot = ownerDocument.createElement("span");
        countDot.textContent = String(visibleAccounts);
        countDot.setAttribute("aria-hidden", "true");
        countDot.style.position = "absolute";
        countDot.style.right = "1px";
        countDot.style.bottom = "1px";
        countDot.style.minWidth = "13px";
        countDot.style.height = "13px";
        countDot.style.padding = "0 3px";
        countDot.style.display = "inline-flex";
        countDot.style.alignItems = "center";
        countDot.style.justifyContent = "center";
        countDot.style.borderRadius = "999px";
        countDot.style.fontSize = "9px";
        countDot.style.fontWeight = "700";
        countDot.style.lineHeight = "1";
        countDot.style.backgroundColor = "CanvasText";
        countDot.style.color = "Canvas";
        button.append(countDot);
      }

      button.addEventListener("pointerenter", () => {
        if (dragController?.isDragging || pinned) return;
        openPopoverFor(group, button, false);
      });
      button.addEventListener("pointerleave", () => {
        if (dragController?.isDragging) return;
        scheduleClose();
      });
      button.addEventListener("click", (event) => {
        if (dragController?.consumeSuppressedClick()) {
          event.stopPropagation();
          event.preventDefault();
          return;
        }
        event.stopPropagation();
        if (pinned && activeHarnessId === group.harnessId) {
          closePopover();
        } else {
          openPopoverFor(group, button, true);
        }
      });
      button.addEventListener("keydown", (event) => {
        if (!event.altKey) return;
        const previous = event.key === "ArrowUp" || event.key === "ArrowLeft";
        const next = event.key === "ArrowDown" || event.key === "ArrowRight";
        if (!previous && !next) return;
        const visible = buildGroups();
        if (visible.length < 2) return;
        const currentIndex = visible.findIndex((item) => item.harnessId === group.harnessId);
        if (currentIndex < 0) return;
        const nextIndex = previous ? currentIndex - 1 : currentIndex + 1;
        if (nextIndex < 0 || nextIndex >= visible.length) return;
        event.preventDefault();
        event.stopPropagation();
        closePopover();
        commitReorder(group.harnessId, nextIndex, true);
      });

      if (activeHarnessId === group.harnessId) {
        refreshedAnchor = button;
        refreshedGroup = group;
      }
      root.append(button);
    }

    if (activeCodex && refreshedCodex && sidebarCodex) {
      activeButton = refreshedCodex;
      renderCodexPopover(sidebarCodex, refreshedCodex);
    } else if (activeHarnessId && refreshedAnchor && refreshedGroup) {
      activeButton = refreshedAnchor;
      renderPopoverContent(refreshedGroup, refreshedAnchor);
    } else if (activeHarnessId || activeCodex) {
      closePopover();
    }
  };

  const ensureLoaded = (): void => {
    const client = options.getAccountClient();
    if (!client || client === loadedClient) return;
    loadedClient = client;
    unsubscribeShared?.();
    unsubscribeShared = subscribeHarnessAccountResults(client, (result) => {
      const rows = rowsFromInspectResult(result);
      if (rows.length > 0) {
        applyHarnessRows(result.harnessId, result.harnessName, rows);
      }
    });
    void syncCapabilitiesAndRefresh(client);
  };

  const startPeriodicRefresh = (): void => {
    if (periodicTimer !== null || refreshIntervalMs <= 0) return;
    periodicTimer = ownerWindow.setInterval(() => {
      if (disposed) return;
      if (ownerDocument.visibilityState === "hidden") return;
      const client = options.getAccountClient();
      if (!client) return;
      void refreshPinnedHarnesses(client, false);
      void refreshCodexQuota(client, false);
    }, refreshIntervalMs);
  };

  const onDocumentPointerDown = (event: Event): void => {
    if (!popover) return;
    const target = event.target as Node | null;
    if (target && (popover.contains(target) || root?.contains(target))) return;
    closePopover();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && popover) {
      const anchorToRestore = activeButton;
      closePopover();
      anchorToRestore?.focus?.();
    }
  };
  const onAutoSwitchApplied = (): void => {
    if (disposed) return;
    const client = options.getAccountClient();
    if (!client) return;
    void refreshPinnedHarnesses(client, true);
  };
  /** Follow the account marked Current as soon as Settings changes it. */
  const onDirectoryChanged = (): void => {
    if (disposed) return;
    const client = options.getAccountClient();
    if (!client) return;
    void syncInstalledHarnesses(client);
  };
  if (typeof ownerDocument.addEventListener === "function") {
    ownerDocument.addEventListener("pointerdown", onDocumentPointerDown, true);
    ownerDocument.addEventListener("keydown", onKeyDown, true);
  }
  if (typeof ownerWindow.addEventListener === "function") {
    ownerWindow.addEventListener(ACCOUNT_AUTO_SWITCH_APPLIED_EVENT, onAutoSwitchApplied);
    ownerWindow.addEventListener(HARNESS_ACCOUNT_DIRECTORY_CHANGED_EVENT, onDirectoryChanged);
  }

  // Render persisted icons immediately on mount (zero flicker), then sync in background.
  renderRail();
  ensureLoaded();
  startPeriodicRefresh();

  return {
    get root() {
      return root;
    },
    refresh() {
      if (disposed) return false;
      ensureLoaded();
      renderRail();
      return Boolean(root?.isConnected);
    },
    setLocale(next) {
      if (locale === next) return;
      locale = next;
      renderRail();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribeShared?.();
      unsubscribeShared = null;
      if (periodicTimer !== null) {
        ownerWindow.clearInterval(periodicTimer);
        periodicTimer = null;
      }
      for (const timer of missingRefreshTimers.values()) ownerWindow.clearTimeout(timer);
      missingRefreshTimers.clear();
      clearCloseTimer();
      closePopover();
      if (typeof ownerDocument.removeEventListener === "function") {
        ownerDocument.removeEventListener("pointerdown", onDocumentPointerDown, true);
        ownerDocument.removeEventListener("keydown", onKeyDown, true);
      }
      if (typeof ownerWindow.removeEventListener === "function") {
        ownerWindow.removeEventListener(ACCOUNT_AUTO_SWITCH_APPLIED_EVENT, onAutoSwitchApplied);
        ownerWindow.removeEventListener(
          HARNESS_ACCOUNT_DIRECTORY_CHANGED_EVENT,
          onDirectoryChanged,
        );
      }
      dragController?.dispose();
      dragController = null;
      root?.remove();
      root = null;
    },
  };
}
