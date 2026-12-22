import type { HarnessAdapter } from "@codexplus/harness-adapter";
import {
  harnessAccountInspectResultSchema,
  harnessAccountSnapshotSchema,
  harnessAccountSourceListResultSchema,
  type HarnessAccountInspectResult,
  type HarnessAccountListResult,
  type HarnessAccountSnapshot,
  type HarnessAccountSourceListResult,
  type HarnessId,
  type HarnessPluginDescriptor,
} from "@codexplus/shared-contracts";

const DEFAULT_ACCOUNT_INSPECTION_TIMEOUT_MS = 12_000;
/**
 * Serial multi-account reads (Antigravity runs `agy usage` once per saved account)
 * do not finish in 45s. The caller still returns at this bound;
 * a later completion replaces the empty timeout result in the inspection cache.
 */
const DEFAULT_MULTI_ACCOUNT_INSPECTION_TIMEOUT_MS = 120_000;
const DEFAULT_ACCOUNT_CACHE_TTL_MS = 15_000;

function harnessName(
  harnessId: HarnessId,
  descriptors: readonly HarnessPluginDescriptor[],
): string {
  return descriptors.find((plugin) => plugin.id === harnessId)?.name ?? harnessId;
}

/** Only Adapters with native account telemetry become progressive query sources. */
export function listHarnessAccountSources(
  adapters: Iterable<HarnessAdapter>,
  descriptors: readonly HarnessPluginDescriptor[],
): HarnessAccountSourceListResult {
  return harnessAccountSourceListResultSchema.parse({
    sources: [...adapters].flatMap((adapter) =>
      adapter.inspectAccount || adapter.inspectAccounts
        ? [
            {
              harnessId: adapter.harnessId,
              harnessName: harnessName(adapter.harnessId, descriptors),
            },
          ]
        : [],
    ),
  });
}

function emptyInspection(
  adapter: HarnessAdapter,
  descriptors: readonly HarnessPluginDescriptor[],
): HarnessAccountInspectResult {
  return harnessAccountInspectResultSchema.parse({
    harnessId: adapter.harnessId,
    harnessName: harnessName(adapter.harnessId, descriptors),
    account: null,
  });
}

function inspectionFromValue(
  adapter: HarnessAdapter,
  descriptors: readonly HarnessPluginDescriptor[],
  value: unknown,
): HarnessAccountInspectResult {
  const accounts = projectAccountSnapshots(value);
  return harnessAccountInspectResultSchema.parse({
    harnessId: adapter.harnessId,
    harnessName: harnessName(adapter.harnessId, descriptors),
    account: accounts[0] ?? null,
    ...(accounts.length > 1 ? { accounts } : {}),
  });
}

export function reportedAccountCount(result: HarnessAccountInspectResult | undefined): number {
  if (!result) return 0;
  return result.accounts?.length ?? (result.account ? 1 : 0);
}

/** A failed, unsupported, or malformed plugin produces an empty result without leaking diagnostics. */
export async function inspectHarnessAccount(
  adapter: HarnessAdapter,
  descriptors: readonly HarnessPluginDescriptor[],
  timeoutMs?: number,
  observer?: {
    readonly onLateResult?: (result: HarnessAccountInspectResult) => void;
  },
): Promise<HarnessAccountInspectResult> {
  const effectiveTimeoutMs =
    timeoutMs ??
    (adapter.inspectAccounts
      ? DEFAULT_MULTI_ACCOUNT_INSPECTION_TIMEOUT_MS
      : DEFAULT_ACCOUNT_INSPECTION_TIMEOUT_MS);
  if (!adapter.inspectAccount && !adapter.inspectAccounts) {
    return emptyInspection(adapter, descriptors);
  }
  const work = Promise.resolve().then(async (): Promise<unknown> =>
    adapter.inspectAccounts ? adapter.inspectAccounts() : adapter.inspectAccount?.(),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raced = await Promise.race([
      work.then((value) => ({ status: "done" as const, value })),
      new Promise<{ status: "timeout" }>((resolve) => {
        timer = setTimeout(() => resolve({ status: "timeout" }), effectiveTimeoutMs);
      }),
    ]);
    if (raced.status === "timeout") {
      if (observer?.onLateResult) {
        void work.then(
          (value) => {
            try {
              observer.onLateResult?.(inspectionFromValue(adapter, descriptors, value));
            } catch {
              /* A late malformed snapshot must not surface after the caller moved on. */
            }
          },
          () => undefined,
        );
      }
      return emptyInspection(adapter, descriptors);
    }
    return inspectionFromValue(adapter, descriptors, raced.value);
  } catch {
    return emptyInspection(adapter, descriptors);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

const MAX_HARNESS_ACCOUNT_SNAPSHOTS = 8;

function projectAccountSnapshots(value: unknown): HarnessAccountSnapshot[] {
  const candidates = Array.isArray(value) ? value : value == null ? [] : [value];
  const accounts: HarnessAccountSnapshot[] = [];
  for (const candidate of candidates) {
    if (accounts.length >= MAX_HARNESS_ACCOUNT_SNAPSHOTS) break;
    const parsed = harnessAccountSnapshotSchema.safeParse(candidate);
    if (parsed.success) accounts.push(parsed.data);
  }
  return accounts;
}

/** Rows exposed to settings, including every Billing Source from one inspection. */
export function listedHarnessAccounts(
  result: HarnessAccountInspectResult,
): HarnessAccountListResult["accounts"] {
  const rows = result.accounts ?? (result.account ? [result.account] : []);
  return rows.map((account) => ({
    ...account,
    harnessId: result.harnessId,
    harnessName: result.harnessName,
  }));
}

interface CachedHarnessAccountInspection {
  readonly result: HarnessAccountInspectResult;
  readonly freshUntil: number;
}

/** Per-Harness result cache shared by progressive and legacy account inspection routes. */
export class HarnessAccountInspectionCache {
  readonly #results = new Map<HarnessId, CachedHarnessAccountInspection>();
  readonly #flights = new Map<HarnessId, Promise<HarnessAccountInspectResult>>();
  readonly #generations = new Map<HarnessId, object>();

  constructor(
    private readonly ttlMs = DEFAULT_ACCOUNT_CACHE_TTL_MS,
    private readonly now: () => number = Date.now,
  ) {}

  inspect(
    adapter: HarnessAdapter,
    descriptors: readonly HarnessPluginDescriptor[],
    refresh = false,
  ): Promise<HarnessAccountInspectResult> {
    const cached = this.#results.get(adapter.harnessId);
    if (!refresh && cached && this.now() < cached.freshUntil) {
      return Promise.resolve(cached.result);
    }
    const active = this.#flights.get(adapter.harnessId);
    if (!refresh && active) return active;
    const generation = {};
    this.#generations.set(adapter.harnessId, generation);
    let lateResultArrived = false;
    const remember = (result: HarnessAccountInspectResult): void => {
      if (this.#generations.get(adapter.harnessId) !== generation) return;
      this.#results.set(adapter.harnessId, {
        result,
        freshUntil: this.now() + this.ttlMs,
      });
    };
    const flight = inspectHarnessAccount(adapter, descriptors, undefined, {
      onLateResult: (result) => {
        if (reportedAccountCount(result) === 0) return;
        lateResultArrived = true;
        remember(result);
      },
    })
      .then((result) => {
        // A timeout returns no accounts before the probe finishes. Keep the late
        // result, but a completed read of no accounts still clears the previous one.
        if (!(lateResultArrived && reportedAccountCount(result) === 0)) remember(result);
        return result;
      })
      .finally(() => {
        if (this.#flights.get(adapter.harnessId) === flight) {
          this.#flights.delete(adapter.harnessId);
        }
      });
    this.#flights.set(adapter.harnessId, flight);
    return flight;
  }
}

/** Legacy aggregate interface retained for older Renderer clients. */
export async function inspectHarnessAccounts(
  adapters: Iterable<HarnessAdapter>,
  descriptors: readonly HarnessPluginDescriptor[],
  timeoutMs = DEFAULT_ACCOUNT_INSPECTION_TIMEOUT_MS,
): Promise<HarnessAccountListResult> {
  const inspections = await Promise.all(
    [...adapters].map((adapter) => inspectHarnessAccount(adapter, descriptors, timeoutMs)),
  );
  return {
    accounts: inspections.flatMap((result) => listedHarnessAccounts(result)),
  };
}
