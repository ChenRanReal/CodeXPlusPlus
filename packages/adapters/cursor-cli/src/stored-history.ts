import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { HarnessResult, HostThreadSnapshot, StoredHistory } from "@codexhost/harness-adapter";
import type { ReadStoredHistoryInput } from "@codexhost/harness-adapter";
import { harnessSessionCapabilitiesSchema } from "@codexhost/shared-contracts";

import { CURSOR_CAPABILITIES } from "./models.js";
import { cursorSessionDirectory, readCursorNativeHistory } from "./native-history.js";

const MAX_SNAPSHOT_BYTES = 8_000_000;

/** Best-effort sidecar. A failure leaves the next open to start the CLI. */
export function rememberCursorSnapshot(
  sessionId: string,
  environment: NodeJS.ProcessEnv,
  revision: string,
  snapshot: HostThreadSnapshot,
  capabilities: StoredHistory["capabilities"],
): void {
  let temporary: string | undefined;
  try {
    const file = snapshotFile(sessionId, environment);
    const body = JSON.stringify({ revision, snapshot, capabilities });
    if (body.length > MAX_SNAPSHOT_BYTES) return;
    temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(temporary, body);
    renameSync(temporary, file);
    temporary = undefined;
  } catch {
    if (temporary) {
      try {
        unlinkSync(temporary);
      } catch {
        // The next successful snapshot replaces an abandoned temporary file.
      }
    }
  }
}

export function readCursorStoredHistory(
  input: ReadStoredHistoryInput,
): HarnessResult<StoredHistory> {
  try {
    if (input.nativeRef.harnessId !== "cursor-cli")
      return rejected("Cursor stored history belongs to another Harness");
    const native = readCursorNativeHistory(
      input.nativeRef.nativeSessionId,
      input.cwd,
      input.environment,
    );
    if (!native.revision) return rejected("Cursor stored history is unavailable");
    const parsed: unknown = JSON.parse(
      readFileSync(snapshotFile(input.nativeRef.nativeSessionId, input.environment), "utf8"),
    );
    const record =
      parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : undefined;
    const snapshot = storedSnapshot(record?.snapshot, input.nativeRef.nativeSessionId);
    if (!record || record.revision !== native.revision || !snapshot)
      return rejected("Cursor stored history is unavailable");
    const capabilities = harnessSessionCapabilitiesSchema.safeParse(record.capabilities);
    return {
      ok: true,
      value: {
        snapshot,
        capabilities: capabilities.success ? capabilities.data : CURSOR_CAPABILITIES,
      },
    };
  } catch {
    return rejected("Cursor stored history is unavailable");
  }
}

function snapshotFile(sessionId: string, environment: NodeJS.ProcessEnv): string {
  return path.join(cursorSessionDirectory(sessionId, environment), "codexhost-snapshot.json");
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
