import { createReadStream } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";

import type { HistoricalTurnOutcome } from "@codexhost/harness-adapter";

/** Terminal evidence shared by a native turn ID and its ACP replay item IDs. */
export interface TraeRolloutTurn {
  /** Position in native execution order, including turns without a terminal record. */
  order: number;
  /** Native UserMessage item ID replayed on `user_message_chunk`, when available. */
  userMessageId?: string;
  /** Text from the first native UserMessage in this turn, when available. */
  input?: string;
  /** Outcome from the last terminal event in the native rollout. */
  outcome?: HistoricalTurnOutcome;
}

/** Native rollout file for a session, or null when TRAE has not written one. */
export async function findTraeRolloutFile(home: string, sessionId: string): Promise<string | null> {
  if (!/^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[\da-f]{4}-[\da-f]{12}$/i.test(sessionId)) return null;
  // The UUID stores UTC time, while TRAE partitions the session files by local date.
  const date = new Date(Number.parseInt(sessionId.slice(0, 13).replace("-", ""), 16));
  for (const offset of [0, -1, 1]) {
    const day = new Date(date.getTime());
    day.setUTCDate(day.getUTCDate() + offset);
    const [year, month, dateOfMonth] = day.toISOString().slice(0, 10).split("-");
    if (!year || !month || !dateOfMonth) continue;
    const directory = path.join(home, "cli", "sessions", year, month, dateOfMonth);
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    const file = entries.find(
      (entry) => entry.isFile() && entry.name.endsWith(`-${sessionId}.jsonl`),
    );
    if (file) return path.join(directory, file.name);
  }
  return null;
}

/** Reads terminal events for an existing TRAE session in the active account's home. */
export async function readTraeRolloutTurns(
  home: string,
  sessionId: string,
): Promise<ReadonlyMap<string, TraeRolloutTurn | null>> {
  const file = await findTraeRolloutFile(home, sessionId);
  return file ? readRollout(file, sessionId).catch(() => new Map()) : new Map();
}

/** Indexes events and unique item aliases after verifying the rollout's session header. */
async function readRollout(
  file: string,
  sessionId: string,
): Promise<Map<string, TraeRolloutTurn | null>> {
  const input = createReadStream(file, { encoding: "utf8" });
  const lines = createInterface({ input, crlfDelay: Infinity });
  const turns = new Map<string, TraeRolloutTurn>();
  const aliases = new Map<string, TraeRolloutTurn | null>();
  let verified = false;
  try {
    for await (const line of lines) {
      if (!line.trim()) continue;
      if (verified && !/"(?:task_started|task_complete|turn_aborted|item_completed)"/u.test(line))
        continue;
      let record;
      try {
        record = JSON.parse(line);
      } catch {
        if (!verified) return new Map();
        continue;
      }
      if (!verified) {
        if (record?.type !== "session_meta" || record.payload?.id !== sessionId) return new Map();
        verified = true;
        continue;
      }
      const event = record?.payload;
      if (record?.type !== "event_msg" || typeof event?.turn_id !== "string") continue;
      if (
        event.type === "task_started" ||
        event.type === "task_complete" ||
        event.type === "turn_aborted"
      ) {
        const turn = turns.get(event.turn_id) ?? { order: turns.size };
        turns.set(event.turn_id, turn);
        if (event.type === "task_complete") turn.outcome = { status: "succeeded" };
        if (event.type === "turn_aborted") {
          turn.outcome = {
            status: "cancelled",
            ...(typeof event.reason === "string" ? { reason: event.reason } : {}),
          };
        }
      }
      const turn = turns.get(event.turn_id);
      if (turn && event.type === "item_completed" && typeof event.item?.id === "string") {
        const itemId = event.item.id;
        const previous = aliases.get(itemId);
        aliases.set(itemId, previous === undefined || previous === turn ? turn : null);
        if (event.item.type === "UserMessage") {
          turn.userMessageId ??= itemId;
          if (!turn.input && Array.isArray(event.item.content)) {
            const parts: unknown[] = event.item.content;
            const input = parts
              .flatMap((part) =>
                part && typeof part === "object" && "text" in part && typeof part.text === "string"
                  ? [part.text]
                  : [],
              )
              .join("");
            if (input) turn.input = input;
          }
        }
      }
    }
    for (const [turnId, turn] of turns) aliases.set(turnId, turn);
    return aliases;
  } finally {
    lines.close();
    input.destroy();
  }
}
