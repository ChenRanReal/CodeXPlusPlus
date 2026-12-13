import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import type { HarnessSession, HarnessSessionState } from "@codexhost/harness-adapter";
import type { RebindThreadHarnessInput, StoredThreadRecordV1 } from "@codexhost/mapping-store";
import { transportModelIdForHarness, type ExternalHarnessId } from "@codexhost/protocol-core";
import {
  harnessIdSchema,
  hostThreadIdSchema,
  hostTurnIdSchema,
  type NativeSessionRef,
} from "@codexhost/shared-contracts";

import {
  DelegationControlError,
  type ThreadHandoffInput,
  type ThreadHandoffResult,
} from "./delegation-types.js";
import type { ExternalThread, ExternalThreadLocation } from "./external-thread-runtime.js";
import {
  buildHandoffDocument,
  entriesAfter,
  handoffPreamble,
  handoffVisibleText,
  HANDOFF_NOTE_CHARS,
  rememberMessages,
  selectHandoffMessages,
  visibleHandoffMessages,
} from "./thread-handoff.js";
import {
  reconcileHandoffState,
  ThreadHandoffStore,
  type ParkedHarnessSession,
  type ThreadHandoffState,
} from "./thread-handoff-store.js";

export interface ThreadHandoffLive {
  record: StoredThreadRecordV1;
  turns: readonly unknown[];
  busy: boolean;
  pending: boolean;
}

export interface ThreadHandoffOpen {
  harnessId: ExternalHarnessId;
  threadId: string;
  cwd: string;
  /** Set when this Harness already has a parked Session in the same directory. */
  resume: ParkedHarnessSession | null;
}

/**
 * What the Host already does for an external Thread, so a handoff can switch the Harness
 * without growing the delegation coordinator.
 */
export interface ThreadHandoffDeps {
  now(): Date;
  dataDirectory: string;
  locate(threadId: string): Promise<ExternalThreadLocation>;
  readLive(threadId: string): Promise<ThreadHandoffLive>;
  open(input: ThreadHandoffOpen): Promise<HarnessSession>;
  releaseIdle(threadId: string): Promise<void>;
  /** Remove a Session registered for this handoff when the Turn never started. */
  dropLive(threadId: string): Promise<void>;
  rebind(input: RebindThreadHarnessInput): Promise<StoredThreadRecordV1>;
  commitNative(threadId: string, nativeSessionRef: NativeSessionRef): Promise<StoredThreadRecordV1>;
  register(input: {
    record: StoredThreadRecordV1;
    session: HarnessSession;
    restoredState?: HarnessSessionState;
  }): ExternalThread;
  refresh(thread: ExternalThread): Promise<unknown>;
  appendInjected(threadId: string, texts: readonly string[]): Promise<void>;
  startTurn(thread: ExternalThread, text: string, turnId: string): Promise<void>;
  waitForNativeRef(thread: ExternalThread): Promise<void>;
  notify(threadId: string): void;
}

export async function runThreadHandoff(
  deps: ThreadHandoffDeps,
  input: ThreadHandoffInput,
): Promise<ThreadHandoffResult> {
  const threadId = hostThreadIdSchema.parse(input.threadId);
  const targetId = harnessIdSchema.parse(input.harnessId);
  if (input.note !== undefined && input.note.length > HANDOFF_NOTE_CHARS) {
    throw new DelegationControlError(
      "INVALID_ARGUMENT",
      `note must be at most ${HANDOFF_NOTE_CHARS} characters`,
    );
  }
  const location = await deps.locate(threadId);
  if (location.kind === "official") {
    throw new DelegationControlError(
      "UNSUPPORTED",
      "Official Codex threads stay on Codex. Hand off an external thread, or start another Harness with delegate start.",
    );
  }
  if (location.kind === "error") {
    throw new DelegationControlError("DELEGATION_FAILED", location.error.message);
  }
  if (String(targetId) === "codex") {
    throw new DelegationControlError(
      "HARNESS_NOT_FOUND",
      "Official Codex keeps its own threads. Hand off to an external Harness.",
    );
  }
  const target = targetId as ExternalHarnessId;
  const live = await deps.readLive(threadId);
  const record = live.record;
  if (record.archived || record.subagent || record.attachedToThreadId || record.ephemeral) {
    throw new DelegationControlError(
      "UNSUPPORTED",
      "Only an ordinary external thread can change Harness",
    );
  }
  if (record.state !== "ready" || !record.nativeSessionRef) {
    throw new DelegationControlError("DELEGATION_FAILED", "Thread is not ready to hand off");
  }
  if (record.harnessId === target) {
    throw new DelegationControlError("INVALID_ARGUMENT", "Thread is already on this Harness");
  }
  if (live.busy) {
    throw new DelegationControlError(
      "THREAD_BUSY",
      "Stop the running turn before handing the thread off",
    );
  }
  if (live.pending) {
    throw new DelegationControlError(
      "THREAD_BUSY",
      "Answer the pending question before handing the thread off",
    );
  }

  const store = new ThreadHandoffStore(path.join(deps.dataDirectory, "thread-handoffs.json"));
  const before = reconcileHandoffState(await store.read(threadId), record.harnessId);
  const entries = rememberMessages(
    before.entries,
    visibleHandoffMessages(live.turns, record.harnessId),
  );
  const parked = before.parked.find((stage) => stage.harnessId === target);
  const sameDirectory =
    parked !== undefined && path.resolve(parked.cwd) === path.resolve(record.cwd);
  let session: HarnessSession;
  let resumed = false;
  let resumeLost = false;
  if (parked && sameDirectory && parked.nativeSessionRef.harnessId === parked.harnessId) {
    try {
      session = await deps.open({ harnessId: target, threadId, cwd: record.cwd, resume: parked });
      resumed = true;
    } catch (error) {
      if (error instanceof DelegationControlError && error.code === "HARNESS_NOT_FOUND")
        throw error;
      session = await deps.open({ harnessId: target, threadId, cwd: record.cwd, resume: null });
      resumeLost = true;
    }
  } else {
    session = await deps.open({ harnessId: target, threadId, cwd: record.cwd, resume: null });
  }

  const shown = entriesAfter(entries, resumed && parked ? parked.seenEntryId : null);
  const selected = selectHandoffMessages(shown.entries);
  const resumeNote =
    parked && !resumed
      ? resumeLost
        ? "The previous native session for the target Harness could not be resumed, so this is a new session."
        : "The saved session for this Harness was for another directory, so this is a new session."
      : undefined;
  const filePath = path.join(
    deps.dataDirectory,
    "handoffs",
    safeSegment(threadId),
    `${randomUUID()}.md`,
  );
  const document = buildHandoffDocument({
    title: record.title,
    cwd: record.cwd,
    fromHarness: record.harnessId,
    toHarness: target,
    note: input.note,
    messages: selected.messages,
    omitted: selected.omitted,
    resumed,
    ...(resumeNote ? { resumeNote } : {}),
    trimmed: shown.trimmed,
    at: deps.now(),
  });
  await mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  await writeFile(filePath, document, { encoding: "utf8", mode: 0o600 });

  try {
    await deps.releaseIdle(threadId);
  } catch (error) {
    await session.close().catch(() => undefined);
    if (error instanceof Error && error.message === "Thread is busy") {
      throw new DelegationControlError(
        "THREAD_BUSY",
        "Stop the running turn before handing the thread off",
      );
    }
    throw new DelegationControlError(
      "DELEGATION_FAILED",
      error instanceof Error ? error.message : String(error),
    );
  }

  const lastEntryId = entries.at(-1)?.id ?? null;
  const sourcePark: ParkedHarnessSession = {
    harnessId: record.harnessId,
    cwd: record.cwd,
    seenEntryId: lastEntryId,
    nativeSessionRef: record.nativeSessionRef,
    turnMappings: record.turnMappings,
    transportModelId: record.transportModelId,
    injectedTurnPrefixes: record.injectedTurnPrefixes ?? [],
  };
  const prepared: ThreadHandoffState = {
    entries,
    currentHarnessId: before.currentHarnessId,
    currentSeenEntryId: before.currentSeenEntryId,
    parked: [...before.parked.filter((stage) => stage.harnessId !== record.harnessId), sourcePark],
  };
  await store.write(threadId, prepared);

  const resumeStage = resumed ? parked : undefined;
  let rebound: StoredThreadRecordV1;
  try {
    rebound = await deps.rebind({
      hostThreadId: threadId,
      expectedRevision: record.revision,
      expectedNativeSessionRef: record.nativeSessionRef,
      harnessId: targetId,
      ...(resumeStage ? { nativeSessionRef: resumeStage.nativeSessionRef } : {}),
      turnMappings: resumeStage ? resumeStage.turnMappings : [],
      transportModelId: resumeStage
        ? resumeStage.transportModelId
        : transportModelIdForHarness(target),
      ...(resumeStage && resumeStage.injectedTurnPrefixes.length > 0
        ? { injectedTurnPrefixes: resumeStage.injectedTurnPrefixes }
        : {}),
    });
  } catch (error) {
    await store.write(threadId, before);
    await session.close().catch(() => undefined);
    throw error instanceof DelegationControlError
      ? error
      : new DelegationControlError(
          "DELEGATION_FAILED",
          error instanceof Error ? error.message : String(error),
        );
  }

  if (!rebound.nativeSessionRef && session.initialState.nativeRef) {
    rebound = await deps.commitNative(threadId, session.initialState.nativeRef);
  }
  await store.write(threadId, {
    entries,
    currentHarnessId: target,
    currentSeenEntryId: lastEntryId,
    parked: prepared.parked.filter((stage) => stage.harnessId !== target),
  });

  const visible = handoffVisibleText(input.note);
  const turnId = hostTurnIdSchema.parse(randomUUID());
  let started = false;
  try {
    const thread = deps.register({
      record: rebound,
      session,
      ...(session.initialState.nativeRef ? {} : { restoredState: session.initialState }),
    });
    await deps.refresh(thread).catch(() => undefined);
    await deps.appendInjected(threadId, [handoffPreamble(filePath)]);
    await deps.startTurn(thread, visible, turnId);
    started = true;
    if (!thread.record.nativeSessionRef) await deps.waitForNativeRef(thread);
  } catch (error) {
    if (!started) {
      await deps.dropLive(threadId).catch(() => undefined);
      await session.close().catch(() => undefined);
      await deps
        .rebind({
          hostThreadId: threadId,
          expectedRevision: rebound.revision,
          expectedNativeSessionRef: rebound.nativeSessionRef ?? null,
          harnessId: harnessIdSchema.parse(sourcePark.harnessId),
          nativeSessionRef: sourcePark.nativeSessionRef,
          turnMappings: sourcePark.turnMappings,
          transportModelId: sourcePark.transportModelId,
          ...(sourcePark.injectedTurnPrefixes.length > 0
            ? { injectedTurnPrefixes: sourcePark.injectedTurnPrefixes }
            : {}),
        })
        .catch(() => undefined);
      await store.write(threadId, before).catch(() => undefined);
    }
    throw error instanceof DelegationControlError
      ? error
      : new DelegationControlError(
          "DELEGATION_FAILED",
          error instanceof Error ? error.message : String(error),
        );
  }

  deps.notify(threadId);
  return {
    threadId,
    turnId,
    harnessId: input.harnessId,
    status: "running",
    resumed,
    handoffPath: filePath,
  };
}

function safeSegment(threadId: string): string {
  return threadId.replace(/[^a-zA-Z0-9._-]/gu, "_").slice(0, 80);
}
