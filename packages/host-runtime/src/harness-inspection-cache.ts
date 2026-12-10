import type { HarnessInspection } from "@codexhost/shared-contracts";

/**
 * Last successful full Model catalog for one Host process. Availability checks
 * and empty catalogs stay out, so a later Model read does not reuse them.
 */
export class HarnessInspectionCache {
  readonly #ready = new Map<string, HarnessInspection>();

  get(harnessId: string, cwd: string | undefined): HarnessInspection | undefined {
    return this.#ready.get(HarnessInspectionCache.key(harnessId, cwd));
  }

  remember(
    harnessId: string,
    cwd: string | undefined,
    inspection: HarnessInspection,
    purpose?: "availability",
  ): void {
    if (purpose === "availability" || inspection.status !== "ready") return;
    if (inspection.catalog.models.length === 0) return;
    this.#ready.set(HarnessInspectionCache.key(harnessId, cwd), inspection);
  }

  invalidate(harnessId: string): void {
    const prefix = `${harnessId}\0`;
    for (const key of this.#ready.keys()) {
      if (key.startsWith(prefix)) this.#ready.delete(key);
    }
  }

  static key(harnessId: string, cwd: string | undefined): string {
    return `${harnessId}\0${cwd ?? ""}`;
  }
}
