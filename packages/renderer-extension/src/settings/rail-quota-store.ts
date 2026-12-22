import type {
  HarnessAccountListResult,
  HarnessAccountSource,
  HarnessPluginDescriptor,
} from "@codexplus/shared-contracts";

export const RAIL_QUOTA_STORAGE_KEY = "codexplus.railQuotaState.v1";

export type RailQuotaAccountRow = HarnessAccountListResult["accounts"][number];

export interface PersistedRailQuotaHarness {
  readonly harnessId: string;
  readonly harnessName: string;
  readonly pluginVersion: string;
}

/** The account and quota window a Harness ring follows. */
export interface PersistedRailQuotaMonitor {
  /** Snapshot identity (email, label, or directory account ID). */
  readonly account: string;
  /** Stable quota window key; empty follows the account's tightest window. */
  readonly window: string;
}

export interface PersistedRailQuotaState {
  readonly version: 1;
  /** Installed plugin versions when capability discovery last completed. */
  readonly pluginVersions: Readonly<Record<string, string>>;
  /** Pinned external Harnesses that are installed and support quota/balance inspection. */
  readonly supportedHarnesses: readonly PersistedRailQuotaHarness[];
  /** Last known non-empty quota/balance snapshots per Harness (display telemetry only). */
  readonly snapshotsByHarness: Readonly<Record<string, readonly RailQuotaAccountRow[]>>;
  /** Per-Harness last successful refresh timestamp in epoch milliseconds. */
  readonly updatedAtByHarness: Readonly<Record<string, number>>;
  /** User-defined vertical display order of Harness IDs in the left navigation rail. */
  readonly harnessOrder: readonly string[];
  /** Per-Harness ring target; a missing entry follows the current account's tightest window. */
  readonly monitorByHarness: Readonly<Record<string, PersistedRailQuotaMonitor>>;
  /** Codex ring window. Empty follows the tightest of the 5-hour and weekly limits. */
  readonly codexMonitorWindow: string;
}

export function emptyPersistedRailQuotaState(): PersistedRailQuotaState {
  return {
    version: 1,
    pluginVersions: {},
    supportedHarnesses: [],
    snapshotsByHarness: {},
    updatedAtByHarness: {},
    harnessOrder: [],
    monitorByHarness: {},
    codexMonitorWindow: "",
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasQuotaTelemetry(account: RailQuotaAccountRow): boolean {
  return Boolean(account.credits || account.balance || account.creditBalance);
}

export function readPersistedRailQuotaState(
  storage: Pick<Storage, "getItem"> | null | undefined,
): PersistedRailQuotaState {
  if (!storage) return emptyPersistedRailQuotaState();
  try {
    const raw = storage.getItem(RAIL_QUOTA_STORAGE_KEY);
    if (!raw) return emptyPersistedRailQuotaState();
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || parsed.version !== 1) return emptyPersistedRailQuotaState();

    const pluginVersions: Record<string, string> = {};
    if (isRecord(parsed.pluginVersions)) {
      for (const [id, version] of Object.entries(parsed.pluginVersions)) {
        if (typeof version === "string") pluginVersions[id] = version;
      }
    }

    const supportedHarnesses: PersistedRailQuotaHarness[] = [];
    if (Array.isArray(parsed.supportedHarnesses)) {
      const seen = new Set<string>();
      for (const entry of parsed.supportedHarnesses) {
        if (!isRecord(entry)) continue;
        const harnessId = typeof entry.harnessId === "string" ? entry.harnessId.trim() : "";
        const harnessName = typeof entry.harnessName === "string" ? entry.harnessName.trim() : "";
        const pluginVersion = typeof entry.pluginVersion === "string" ? entry.pluginVersion : "";
        if (!harnessId || !harnessName || seen.has(harnessId)) continue;
        seen.add(harnessId);
        supportedHarnesses.push({ harnessId, harnessName, pluginVersion });
      }
    }

    const snapshotsByHarness: Record<string, readonly RailQuotaAccountRow[]> = {};
    if (isRecord(parsed.snapshotsByHarness)) {
      for (const [harnessId, value] of Object.entries(parsed.snapshotsByHarness)) {
        if (!Array.isArray(value)) continue;
        const rows = value.filter(
          (row): row is RailQuotaAccountRow =>
            isRecord(row) &&
            typeof row.harnessId === "string" &&
            typeof row.harnessName === "string" &&
            hasQuotaTelemetry(row as RailQuotaAccountRow),
        );
        if (rows.length > 0) snapshotsByHarness[harnessId] = rows;
      }
    }

    const updatedAtByHarness: Record<string, number> = {};
    if (isRecord(parsed.updatedAtByHarness)) {
      for (const [harnessId, ts] of Object.entries(parsed.updatedAtByHarness)) {
        if (typeof ts === "number" && Number.isFinite(ts) && ts > 0) {
          updatedAtByHarness[harnessId] = ts;
        }
      }
    }

    const harnessOrder: string[] = [];
    if (Array.isArray(parsed.harnessOrder)) {
      const seen = new Set<string>();
      for (const entry of parsed.harnessOrder) {
        const harnessId = typeof entry === "string" ? entry.trim() : "";
        if (!harnessId || seen.has(harnessId)) continue;
        seen.add(harnessId);
        harnessOrder.push(harnessId);
      }
    }

    const monitorByHarness: Record<string, PersistedRailQuotaMonitor> = {};
    if (isRecord(parsed.monitorByHarness)) {
      for (const [harnessId, value] of Object.entries(parsed.monitorByHarness)) {
        if (!harnessId || !isRecord(value)) continue;
        const account = typeof value.account === "string" ? value.account.trim() : "";
        const window = typeof value.window === "string" ? value.window.trim() : "";
        if (!account) continue;
        monitorByHarness[harnessId] = { account, window };
      }
    }
    const codexMonitorWindow =
      typeof parsed.codexMonitorWindow === "string" ? parsed.codexMonitorWindow.trim() : "";

    return {
      version: 1,
      pluginVersions,
      supportedHarnesses,
      snapshotsByHarness,
      updatedAtByHarness,
      harnessOrder,
      monitorByHarness,
      codexMonitorWindow,
    };
  } catch {
    return emptyPersistedRailQuotaState();
  }
}

export function writePersistedRailQuotaState(
  storage: Pick<Storage, "setItem"> | null | undefined,
  state: PersistedRailQuotaState,
): void {
  if (!storage) return;
  try {
    storage.setItem(RAIL_QUOTA_STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* Ignore storage quota or private-mode restrictions. */
  }
}

export function pluginVersionMap(
  plugins: readonly HarnessPluginDescriptor[],
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const plugin of plugins) {
    map[plugin.id] = plugin.version;
  }
  return map;
}

/** True when plugins were added, removed, or updated to a different version. */
export function hasPluginVersionsChanged(
  cachedVersions: Readonly<Record<string, string>>,
  plugins: readonly HarnessPluginDescriptor[],
): boolean {
  const current = pluginVersionMap(plugins);
  const cachedKeys = Object.keys(cachedVersions);
  const currentKeys = Object.keys(current);
  if (cachedKeys.length !== currentKeys.length) return true;
  for (const key of currentKeys) {
    if (cachedVersions[key] !== current[key]) return true;
  }
  return false;
}

function sortHarnesses<T extends { readonly harnessId: string; readonly harnessName: string }>(
  items: readonly T[],
): T[] {
  return [...items].sort((left, right) => {
    const nameOrder = left.harnessName.localeCompare(right.harnessName, undefined, {
      sensitivity: "base",
    });
    return nameOrder !== 0 ? nameOrder : left.harnessId.localeCompare(right.harnessId);
  });
}

/**
 * Order rail quota entries by the user's persisted custom sequence first, then
 * append any newly discovered Harnesses in default alphabetical order.
 */
export function orderRailQuotaItems<
  T extends { readonly harnessId: string; readonly harnessName: string },
>(items: readonly T[], harnessOrder: readonly string[]): T[] {
  if (harnessOrder.length === 0) return sortHarnesses(items);
  const rankById = new Map<string, number>();
  harnessOrder.forEach((harnessId, index) => {
    if (!rankById.has(harnessId)) rankById.set(harnessId, index);
  });
  return [...items].sort((left, right) => {
    const leftRank = rankById.get(left.harnessId);
    const rightRank = rankById.get(right.harnessId);
    if (leftRank !== undefined && rightRank !== undefined) return leftRank - rightRank;
    if (leftRank !== undefined) return -1;
    if (rightRank !== undefined) return 1;
    const nameOrder = left.harnessName.localeCompare(right.harnessName, undefined, {
      sensitivity: "base",
    });
    return nameOrder !== 0 ? nameOrder : left.harnessId.localeCompare(right.harnessId);
  });
}

/**
 * Produce the next persisted Harness order after moving `draggedId` to
 * `targetIndex` within the currently visible rail list, while keeping unseen
 * previously ordered IDs intact.
 */
export function reorderRailQuotaOrder(
  visibleIds: readonly string[],
  persistedOrder: readonly string[],
  draggedId: string,
  targetIndex: number,
): string[] {
  const fromIndex = visibleIds.indexOf(draggedId);
  if (fromIndex < 0 || visibleIds.length < 2) {
    return [...persistedOrder];
  }
  const clampedTarget = Math.max(0, Math.min(visibleIds.length - 1, targetIndex));
  const nextVisible = [...visibleIds];
  nextVisible.splice(fromIndex, 1);
  nextVisible.splice(clampedTarget, 0, draggedId);

  const seen = new Set(nextVisible);
  const trailing: string[] = [];
  for (const harnessId of persistedOrder) {
    if (!seen.has(harnessId)) {
      seen.add(harnessId);
      trailing.push(harnessId);
    }
  }
  return [...nextVisible, ...trailing];
}

/**
 * Recompute the fixed set of left-rail quota Harnesses: must be installed (in
 * the account directory) and advertise native quota/balance inspection
 * (`sources`). Snapshot-only Harnesses survive only when the directory is
 * unavailable, so an uninstalled Harness leaves the rail instead of lingering.
 */
export function reconcileSupportedRailHarnesses(input: {
  readonly plugins: readonly HarnessPluginDescriptor[];
  readonly sources: readonly HarnessAccountSource[];
  readonly installedHarnessIds: ReadonlySet<string> | null;
  readonly knownQuotaHarnessIds: ReadonlySet<string>;
}): PersistedRailQuotaHarness[] {
  const versions = pluginVersionMap(input.plugins);
  const pluginNames = new Map<string, string>(
    input.plugins.map((plugin) => [plugin.id, plugin.name]),
  );
  const result: PersistedRailQuotaHarness[] = [];
  const seen = new Set<string>();

  for (const source of input.sources) {
    if (seen.has(source.harnessId)) continue;
    const isInstalled =
      input.installedHarnessIds !== null
        ? input.installedHarnessIds.has(source.harnessId)
        : input.knownQuotaHarnessIds.has(source.harnessId);
    if (!isInstalled) continue;
    seen.add(source.harnessId);
    result.push({
      harnessId: source.harnessId,
      harnessName: pluginNames.get(source.harnessId) ?? source.harnessName,
      pluginVersion: versions[source.harnessId] ?? "",
    });
  }

  // Also keep any Harness that actively reported quota even if sources omitted it (legacy fallback).
  for (const harnessId of input.knownQuotaHarnessIds) {
    if (input.installedHarnessIds !== null && !input.installedHarnessIds.has(harnessId)) continue;
    if (seen.has(harnessId)) continue;
    seen.add(harnessId);
    result.push({
      harnessId,
      harnessName: pluginNames.get(harnessId) ?? harnessId,
      pluginVersion: versions[harnessId] ?? "",
    });
  }

  return sortHarnesses(result);
}

/**
 * Drop every Harness and snapshot the account directory no longer lists.
 * Persisted state is derivable telemetry: a Harness that was uninstalled must
 * not keep its rail entry alive.
 */
export function pruneRailQuotaStateToInstalled(
  state: PersistedRailQuotaState,
  installedHarnessIds: ReadonlySet<string>,
): PersistedRailQuotaState {
  const supportedHarnesses = state.supportedHarnesses.filter((entry) =>
    installedHarnessIds.has(entry.harnessId),
  );
  const snapshotsByHarness = Object.fromEntries(
    Object.entries(state.snapshotsByHarness).filter(([harnessId]) =>
      installedHarnessIds.has(harnessId),
    ),
  );
  const updatedAtByHarness = Object.fromEntries(
    Object.entries(state.updatedAtByHarness).filter(([harnessId]) =>
      installedHarnessIds.has(harnessId),
    ),
  );
  const monitorByHarness = Object.fromEntries(
    Object.entries(state.monitorByHarness).filter(([harnessId]) =>
      installedHarnessIds.has(harnessId),
    ),
  );
  if (
    supportedHarnesses.length === state.supportedHarnesses.length &&
    Object.keys(snapshotsByHarness).length === Object.keys(state.snapshotsByHarness).length &&
    Object.keys(updatedAtByHarness).length === Object.keys(state.updatedAtByHarness).length &&
    Object.keys(monitorByHarness).length === Object.keys(state.monitorByHarness).length
  )
    return state;
  return {
    ...state,
    supportedHarnesses,
    snapshotsByHarness,
    updatedAtByHarness,
    monitorByHarness,
  };
}
