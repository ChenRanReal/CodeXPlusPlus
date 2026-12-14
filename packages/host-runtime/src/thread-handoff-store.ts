import { readFile } from "node:fs/promises";

import { nativeSessionRefSchema, type NativeSessionRef } from "@codexplus/shared-contracts";
import {
  storedTurnMappingV1Schema,
  type InjectedTurnPrefix,
  type StoredTurnMappingV1,
} from "@codexplus/mapping-store";

import { writeJsonAtomically } from "./delegation-workflow-store.js";
import { type HandoffLogEntry } from "./thread-handoff.js";

/** A Harness that has already run in this Thread and can be resumed. */
export interface ParkedHarnessSession {
  harnessId: string;
  cwd: string;
  seenEntryId: string | null;
  nativeSessionRef: NativeSessionRef;
  turnMappings: StoredTurnMappingV1[];
  transportModelId: string;
  injectedTurnPrefixes: InjectedTurnPrefix[];
}

export interface ThreadHandoffState {
  entries: HandoffLogEntry[];
  currentHarnessId: string | null;
  currentSeenEntryId: string | null;
  parked: ParkedHarnessSession[];
}

interface HandoffFile {
  version: 1;
  threads: Array<ThreadHandoffState & { threadId: string }>;
}

export function emptyHandoffState(): ThreadHandoffState {
  return { entries: [], currentHarnessId: null, currentSeenEntryId: null, parked: [] };
}

/**
 * The record is the Thread's current Harness. A parked copy of that Harness is redundant;
 * a parked copy of the Harness the record now uses becomes the seen cursor.
 */
export function reconcileHandoffState(
  state: ThreadHandoffState,
  harnessId: string,
): ThreadHandoffState {
  const live = state.parked.find((stage) => stage.harnessId === harnessId);
  return {
    entries: state.entries,
    parked: state.parked.filter((stage) => stage.harnessId !== harnessId),
    currentHarnessId: harnessId,
    currentSeenEntryId:
      state.currentHarnessId === harnessId ? state.currentSeenEntryId : (live?.seenEntryId ?? null),
  };
}

/** One file for every Thread. Missing means nobody has handed a Thread off yet. */
export class ThreadHandoffStore {
  #tail: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string) {}

  read(threadId: string): Promise<ThreadHandoffState> {
    return this.#update(threadId, (state) => state);
  }

  write(threadId: string, state: ThreadHandoffState): Promise<ThreadHandoffState> {
    return this.#update(threadId, () => state);
  }

  async #update(
    threadId: string,
    change: (state: ThreadHandoffState) => ThreadHandoffState,
  ): Promise<ThreadHandoffState> {
    let result = emptyHandoffState();
    const run = this.#tail.then(async () => {
      const file = await this.#readFile();
      const index = file.threads.findIndex((thread) => thread.threadId === threadId);
      const existing = index >= 0 ? file.threads[index] : undefined;
      const current = existing ? stripId(existing) : emptyHandoffState();
      result = change(current);
      const stored = { threadId, ...result };
      if (index >= 0) file.threads[index] = stored;
      else file.threads.push(stored);
      await writeJsonAtomically(this.filePath, file);
    });
    this.#tail = run.catch(() => undefined);
    await run;
    return result;
  }

  async #readFile(): Promise<HandoffFile> {
    let text: string;
    try {
      text = await readFile(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") {
        return { version: 1, threads: [] };
      }
      throw error;
    }
    const parsed = JSON.parse(text) as Partial<HandoffFile>;
    if (parsed.version !== 1 || !Array.isArray(parsed.threads)) {
      throw new Error("Thread handoff file is not version 1");
    }
    return {
      version: 1,
      threads: parsed.threads.flatMap((thread) => {
        const stored = thread as Partial<HandoffFile["threads"][number]>;
        if (typeof stored.threadId !== "string" || !stored.threadId) return [];
        return [{ threadId: stored.threadId, ...normalizeState(stored) }];
      }),
    };
  }
}

function stripId(thread: HandoffFile["threads"][number]): ThreadHandoffState {
  return {
    entries: thread.entries,
    currentHarnessId: thread.currentHarnessId,
    currentSeenEntryId: thread.currentSeenEntryId,
    parked: thread.parked,
  };
}

function normalizeState(value: Partial<ThreadHandoffState>): ThreadHandoffState {
  return {
    entries: Array.isArray(value.entries) ? value.entries.filter(isEntry) : [],
    currentHarnessId: typeof value.currentHarnessId === "string" ? value.currentHarnessId : null,
    currentSeenEntryId:
      typeof value.currentSeenEntryId === "string" ? value.currentSeenEntryId : null,
    parked: Array.isArray(value.parked) ? value.parked.flatMap(parkedSession) : [],
  };
}

function isEntry(value: unknown): value is HandoffLogEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<HandoffLogEntry>;
  return (
    typeof entry.id === "string" &&
    (entry.role === "user" || entry.role === "agent") &&
    typeof entry.harnessId === "string" &&
    typeof entry.text === "string" &&
    typeof entry.complete === "boolean"
  );
}

function parkedSession(value: unknown): ParkedHarnessSession[] {
  if (!value || typeof value !== "object") return [];
  const stage = value as Partial<ParkedHarnessSession>;
  const native = nativeSessionRefSchema.safeParse(stage.nativeSessionRef);
  if (!native.success || typeof stage.harnessId !== "string" || typeof stage.cwd !== "string") {
    return [];
  }
  if (typeof stage.transportModelId !== "string" || !stage.transportModelId) return [];
  const turnMappings = Array.isArray(stage.turnMappings)
    ? stage.turnMappings.flatMap((mapping) => {
        const parsed = storedTurnMappingV1Schema.safeParse(mapping);
        return parsed.success ? [parsed.data] : [];
      })
    : [];
  const injectedTurnPrefixes = Array.isArray(stage.injectedTurnPrefixes)
    ? stage.injectedTurnPrefixes.filter(isPrefix)
    : [];
  return [
    {
      harnessId: stage.harnessId,
      cwd: stage.cwd,
      seenEntryId: typeof stage.seenEntryId === "string" ? stage.seenEntryId : null,
      nativeSessionRef: native.data,
      turnMappings,
      transportModelId: stage.transportModelId,
      injectedTurnPrefixes,
    },
  ];
}

function isPrefix(value: unknown): value is InjectedTurnPrefix {
  if (!value || typeof value !== "object") return false;
  const prefix = value as Partial<InjectedTurnPrefix>;
  return (
    typeof prefix.hostTurnId === "string" &&
    typeof prefix.length === "number" &&
    typeof prefix.sha256 === "string"
  );
}
