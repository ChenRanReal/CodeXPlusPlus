import { readFile, rename, stat, unlink, writeFile } from "node:fs/promises";

import type { HarnessResult, HostThreadSnapshot, StoredHistory } from "@codexhost/harness-adapter";
import type { ReadStoredHistoryInput } from "@codexhost/harness-adapter";
import { harnessSessionCapabilitiesSchema } from "@codexhost/shared-contracts";

import { adoptedTraeHome } from "./accounts.js";
import { traeAvailabilityCapabilities } from "./models.js";
import { findTraeRolloutFile } from "./rollout-outcomes.js";

const MAX_SNAPSHOT_BYTES = 8_000_000;

/** Remember the projection next to the rollout. A later native write changes the revision. */
export async function rememberTraeSnapshot(
  home: string,
  sessionId: string,
  snapshot: HostThreadSnapshot,
  capabilities: StoredHistory["capabilities"],
): Promise<void> {
  const file = await findTraeRolloutFile(home, sessionId);
  if (!file) return;
  const info = await stat(file);
  const body = JSON.stringify({
    revision: revision(info.size, info.mtimeMs),
    snapshot,
    capabilities,
  });
  if (body.length > MAX_SNAPSHOT_BYTES) return;
  const target = file.replace(/\.jsonl$/iu, ".codexhost-snapshot.json");
  const temporary = `${target}.${process.pid}.tmp`;
  try {
    await writeFile(temporary, body);
    await rename(temporary, target);
  } catch {
    await unlink(temporary).catch(() => undefined);
  }
}

export async function readTraeStoredHistory(
  input: ReadStoredHistoryInput,
): Promise<HarnessResult<StoredHistory>> {
  try {
    if (input.nativeRef.harnessId !== "trae-cli")
      return rejected("TRAE stored history belongs to another Harness");
    const home = input.environment.TRAE_HOME ?? adoptedTraeHome(input.environment);
    const file = await findTraeRolloutFile(home, input.nativeRef.nativeSessionId);
    if (!file) return rejected("TRAE stored history is unavailable");
    const info = await stat(file);
    const parsed: unknown = JSON.parse(
      await readFile(file.replace(/\.jsonl$/iu, ".codexhost-snapshot.json"), "utf8"),
    );
    const record =
      parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : undefined;
    const snapshot = storedSnapshot(record?.snapshot, input.nativeRef.nativeSessionId);
    if (!record || record.revision !== revision(info.size, info.mtimeMs) || !snapshot)
      return rejected("TRAE stored history is unavailable");
    const capabilities = harnessSessionCapabilitiesSchema.safeParse(record.capabilities);
    return {
      ok: true,
      value: {
        snapshot,
        capabilities: capabilities.success ? capabilities.data : traeAvailabilityCapabilities(),
      },
    };
  } catch {
    return rejected("TRAE stored history is unavailable");
  }
}

function revision(size: number, mtimeMs: number): string {
  return `${size}:${Math.trunc(mtimeMs)}`;
}

function storedSnapshot(value: unknown, sessionId: string): HostThreadSnapshot | undefined {
  if (!value || typeof value !== "object" || !("turns" in value) || !Array.isArray(value.turns))
    return undefined;
  if (value.turns.length > 10_000) return undefined;
  for (const turn of value.turns) {
    if (!turn || typeof turn !== "object" || !("nativeTurnRef" in turn)) return undefined;
    const ref = turn.nativeTurnRef;
    if (
      !ref ||
      typeof ref !== "object" ||
      !("nativeSessionId" in ref) ||
      ref.nativeSessionId !== sessionId
    )
      return undefined;
  }
  return value as HostThreadSnapshot;
}

function rejected(message: string): HarnessResult<StoredHistory> {
  return { ok: false, error: { code: "sessionNotFound", message, retryable: false } };
}
