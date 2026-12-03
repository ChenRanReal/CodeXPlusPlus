import type {
  HarnessAccountListResult,
  HarnessAccountSource,
  HarnessPluginDescriptor,
} from "@codexhost/shared-contracts";

export const RAIL_QUOTA_STORAGE_KEY = "codexhost.railQuotaState.v1";

export type RailQuotaAccountRow = HarnessAccountListResult["accounts"][number];

export interface PersistedRailQuotaHarness {
  readonly harnessId: string;
  readonly harnessName: string;
  readonly pluginVersion: string;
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
}

export function emptyPersistedRailQuotaState(): PersistedRailQuotaState {
  return {
    version: 1,
    pluginVersions: {},
    supportedHarnesses: [],
    snapshotsByHarness: {},
    updatedAtByHarness: {},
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

    return {
      version: 1,
      pluginVersions,
      supportedHarnesses,
      snapshotsByHarness,
      updatedAtByHarness,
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

function sortHarnesses(items: readonly PersistedRailQuotaHarness[]): PersistedRailQuotaHarness[] {
  return [...items].sort((left, right) => {
    const nameOrder = left.harnessName.localeCompare(right.harnessName, undefined, {
      sensitivity: "base",
    });
    return nameOrder !== 0 ? nameOrder : left.harnessId.localeCompare(right.harnessId);
  });
}

/**
 * Recompute the fixed set of left-rail quota Harnesses:
 * must both be installed (in account directory or already reporting quota) AND
 * advertise native quota/balance inspection (`sources`).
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
        ? input.installedHarnessIds.has(source.harnessId) ||
          input.knownQuotaHarnessIds.has(source.harnessId)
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
