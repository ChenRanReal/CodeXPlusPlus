import type {
  HarnessAdapter,
  HarnessError,
  HarnessSession,
  HarnessSessionState,
} from "@codexplus/harness-adapter";
import {
  mapExternalThreadHarnessError,
  type DecodedThreadRollbackRequest,
  type ExternalHarnessId,
  type ExternalThreadRpcError,
  type JsonObject,
} from "@codexplus/protocol-core";
import {
  permissionModeFixedAtCreate,
  sameHarnessModelRef,
  type HostTurnId,
  type NativeCheckpointRef,
  type NativeSessionRef,
} from "@codexplus/shared-contracts";

import {
  externalThreadValue,
  type ExternalThreadRepository,
} from "./external-thread-repository.js";
import { DELEGATION_THREAD_ID_ENV } from "./delegation-types.js";
import {
  externalHarnessFailureLine,
  type ExternalThread,
  type ExternalThreadRuntime,
} from "./external-thread-runtime.js";
import { ownTurns } from "./external-thread-side-chat.js";

export type ExternalThreadRollbackResult =
  { ok: false; error: ExternalThreadRpcError } | { ok: true; thread: JsonObject };

type Diagnose = (error: unknown) => void;

/** Logs the native failure before mapping it to the Desktop RPC error. */
function harnessFailure(
  diagnose: Diagnose | undefined,
  context: { harnessId: string; threadId: string; operation: string },
  error: HarnessError,
  mappedAs: "read" | "fork",
): ExternalThreadRpcError {
  diagnose?.(externalHarnessFailureLine({ ...context, error }));
  return mapExternalThreadHarnessError(error, mappedAs);
}

function currentConfiguration(current: ExternalThread): HarnessSessionState {
  const state = current.stateObserver.state;
  return {
    ...state,
    ...((state.effectiveModel ?? current.requestedModel)
      ? { effectiveModel: state.effectiveModel ?? current.requestedModel }
      : {}),
    ...((state.effectiveThinkingOptionId ?? current.requestedThinkingOptionId)
      ? {
          effectiveThinkingOptionId:
            state.effectiveThinkingOptionId ?? current.requestedThinkingOptionId,
        }
      : {}),
    ...((state.effectiveContextWindowOptionId ?? current.requestedContextWindowOptionId)
      ? {
          effectiveContextWindowOptionId:
            state.effectiveContextWindowOptionId ?? current.requestedContextWindowOptionId,
        }
      : {}),
    ...((state.effectivePermissionModeId ?? current.requestedPermissionModeId)
      ? {
          effectivePermissionModeId:
            state.effectivePermissionModeId ?? current.requestedPermissionModeId,
        }
      : {}),
  };
}

function sameCurrentConfiguration(
  current: HarnessSessionState,
  replacement: HarnessSessionState,
): boolean {
  return (
    sameHarnessModelRef(current.effectiveModel, replacement.effectiveModel) &&
    current.effectiveThinkingOptionId === replacement.effectiveThinkingOptionId &&
    current.effectiveContextWindowOptionId === replacement.effectiveContextWindowOptionId &&
    current.effectivePermissionModeId === replacement.effectivePermissionModeId
  );
}

async function restoreCurrentConfiguration(
  session: HarnessSession,
  configuration: HarnessSessionState,
  diagnose: Diagnose | undefined,
  context: { harnessId: string; threadId: string },
): Promise<ExternalThreadRpcError | null> {
  if (configuration.effectiveModel) {
    if (!session.capabilities.configuration.selectModel) {
      return { code: -32076, message: "External rollback cannot restore the current Model" };
    }
    const selected = await session.execute({
      type: "model.select",
      model: configuration.effectiveModel,
    });
    if (!selected.ok)
      return harnessFailure(
        diagnose,
        { ...context, operation: "rollback" },
        selected.error,
        "fork",
      );
  }
  if (configuration.effectiveThinkingOptionId) {
    if (!session.capabilities.configuration.selectThinkingOption) {
      return { code: -32076, message: "External rollback cannot restore current Thinking" };
    }
    const selected = await session.execute({
      type: "thinking.select",
      thinkingOptionId: configuration.effectiveThinkingOptionId,
    });
    if (!selected.ok)
      return harnessFailure(
        diagnose,
        { ...context, operation: "rollback" },
        selected.error,
        "fork",
      );
  }
  if (configuration.effectiveContextWindowOptionId) {
    if (!session.capabilities.configuration.selectContextWindow || !session.selectContextWindow) {
      return {
        code: -32076,
        message: "External rollback cannot restore current Context Window",
      };
    }
    const selected = await session.selectContextWindow(
      configuration.effectiveContextWindowOptionId,
    );
    if (!selected.ok)
      return harnessFailure(
        diagnose,
        { ...context, operation: "rollback" },
        selected.error,
        "fork",
      );
  }
  if (
    configuration.effectivePermissionModeId &&
    !permissionModeFixedAtCreate(session.capabilities.configuration)
  ) {
    if (!session.capabilities.configuration.selectPermissionMode) {
      return {
        code: -32076,
        message: "External rollback cannot restore the current Permission Mode",
      };
    }
    const selected = await session.execute({
      type: "permissionMode.select",
      permissionModeId: configuration.effectivePermissionModeId,
    });
    if (!selected.ok)
      return harnessFailure(
        diagnose,
        { ...context, operation: "rollback" },
        selected.error,
        "fork",
      );
  }
  return null;
}

async function executeCurrentLastTurnRollback(input: {
  current: ExternalThread;
  adapters: Map<ExternalHarnessId, HarnessAdapter>;
  repository: ExternalThreadRepository;
  runtime: ExternalThreadRuntime;
  environment?: NodeJS.ProcessEnv;
  diagnose?: Diagnose;
}): Promise<ExternalThreadRollbackResult> {
  const { current, adapters, repository, runtime } = input;
  // Keep the preparation version even if another Host operation replaces current.record.
  const currentRecord = current.record;
  if (currentRecord.turnMappings.length === 0) {
    return {
      ok: false,
      error: { code: -32076, message: "External Thread has no Turn to roll back" },
    };
  }
  const currentNativeRef = currentRecord.nativeSessionRef;
  const adapter = adapters.get(current.harnessId);
  if (!currentNativeRef || !adapter) {
    return {
      ok: false,
      error: { code: -32079, message: "External Native Session is unavailable" },
    };
  }

  const configuration = currentConfiguration(current);
  let opened: Awaited<ReturnType<HarnessAdapter["open"]>>;
  try {
    opened = await runtime.openWithStartup(adapter, currentRecord, {
      kind: "rollbackLastTurn",
      cwd: current.cwd,
      environment: {
        ...(input.environment ?? process.env),
        [DELEGATION_THREAD_ID_ENV]: current.id,
      },
      sourceRef: currentNativeRef as NativeSessionRef,
      ...(configuration.effectiveModel ? { model: configuration.effectiveModel } : {}),
      ...(configuration.effectiveThinkingOptionId
        ? { thinkingOptionId: configuration.effectiveThinkingOptionId }
        : {}),
      ...(configuration.effectiveContextWindowOptionId
        ? { contextWindowOptionId: configuration.effectiveContextWindowOptionId }
        : {}),
      ...(configuration.effectivePermissionModeId
        ? { permissionModeId: configuration.effectivePermissionModeId }
        : {}),
    });
  } catch {
    return { ok: false, error: { code: -32076, message: "External Thread rollback failed" } };
  }
  if (!opened.ok) {
    return {
      ok: false,
      error: harnessFailure(
        input.diagnose,
        { harnessId: current.harnessId, threadId: current.id, operation: "rollback" },
        opened.error,
        "fork",
      ),
    };
  }

  const session = opened.value;
  const finalNativeRef = session.initialState.nativeRef;
  if (!finalNativeRef || finalNativeRef.harnessId !== current.harnessId) {
    await session.close().catch(() => undefined);
    return {
      ok: false,
      error: { code: -32076, message: "External rollback did not return a valid Session" },
    };
  }
  const configurationError = await restoreCurrentConfiguration(
    session,
    configuration,
    input.diagnose,
    {
      harnessId: current.harnessId,
      threadId: current.id,
    },
  );
  if (configurationError) {
    await session.close().catch(() => undefined);
    return { ok: false, error: configurationError };
  }
  const snapshot = await session.readSnapshot();
  if (!snapshot.ok) {
    await session.close().catch(() => undefined);
    return {
      ok: false,
      error: harnessFailure(
        input.diagnose,
        { harnessId: current.harnessId, threadId: current.id, operation: "read" },
        snapshot.error,
        "read",
      ),
    };
  }
  if (snapshot.value.turns.length !== currentRecord.turnMappings.length - 1) {
    await session.close().catch(() => undefined);
    return {
      ok: false,
      error: { code: -32080, message: "External rollback did not remove exactly one Turn" },
    };
  }
  const replacementState = snapshot.value.state ?? session.initialState;
  if (!sameCurrentConfiguration(configuration, replacementState)) {
    await session.close().catch(() => undefined);
    return {
      ok: false,
      error: { code: -32080, message: "External rollback changed configuration" },
    };
  }

  let aligned;
  try {
    aligned = await repository.commitLastTurnRollback(
      currentRecord,
      finalNativeRef as NativeSessionRef,
      snapshot.value,
    );
  } catch {
    await session.close().catch(() => undefined);
    return {
      ok: false,
      error: { code: -32081, message: "External rollback could not be persisted" },
    };
  }
  // The response lists a Side Chat's own Turns; the runtime keeps the inherited ones as context.
  const thread = externalThreadValue({
    record: aligned.record,
    turns: ownTurns(aligned.record, aligned.turns),
    sessionId: current.sessionId,
  });
  const replaced = await runtime.replace(current, {
    record: aligned.record,
    session,
    sessionId: current.sessionId,
    thread,
    turns: aligned.turns,
    historicalPlans: aligned.historicalPlans,
    restoredState: replacementState,
  });
  return { ok: true, thread: replaced.thread };
}

export async function executeExternalThreadRollback(input: {
  derived: ExternalThread;
  rollback: DecodedThreadRollbackRequest;
  adapters: Map<ExternalHarnessId, HarnessAdapter>;
  repository: ExternalThreadRepository;
  runtime: ExternalThreadRuntime;
  expectedLastTurnId?: HostTurnId;
  environment?: NodeJS.ProcessEnv;
  diagnose?: Diagnose;
}): Promise<ExternalThreadRollbackResult> {
  const { derived, rollback, adapters, repository, runtime, expectedLastTurnId } = input;
  if (derived.running) {
    return { ok: false, error: { code: -32072, message: "External Thread has an active Turn" } };
  }
  // Native history may have split a steered Turn that Desktop still shows whole. Only the undone
  // Turns matter: Turns after a split still map one-to-one to native Turns.
  const undone = derived.record.turnMappings.slice(-rollback.numTurns);
  if (undone.some((mapping) => derived.steeredTurnIds.has(mapping.hostTurnId))) {
    return {
      ok: false,
      error: {
        code: -32080,
        message: "A Turn here took steered input; reopen the Thread before undoing Turns",
      },
    };
  }
  const refreshError = await runtime.refresh(derived);
  if (refreshError) return { ok: false, error: refreshError };
  const displayedLastTurn = derived.turns.at(-1);
  if (
    displayedLastTurn?.status === "failed" &&
    displayedLastTurn.id !== derived.record.turnMappings.at(-1)?.hostTurnId
  ) {
    return {
      ok: false,
      error: { code: -32080, message: "The last Turn has no Native history to roll back" },
    };
  }
  if (
    expectedLastTurnId !== undefined &&
    derived.record.turnMappings.at(-1)?.hostTurnId !== expectedLastTurnId
  ) {
    return {
      ok: false,
      error: { code: -32080, message: "External Revert boundary is unavailable" },
    };
  }
  // A Side Chat lists only its own Turns, so only those can be undone.
  const inherited = derived.record.attachedToThreadId
    ? (derived.record.inheritedTurnCount ?? 0)
    : 0;
  if (inherited > 0 && rollback.numTurns > derived.record.turnMappings.length - inherited) {
    return {
      ok: false,
      error: { code: -32602, message: "A Side Chat cannot undo the history it inherited" },
    };
  }
  if (rollback.numTurns === 1 && derived.session.capabilities.history.rollbackLastTurn) {
    return executeCurrentLastTurnRollback({
      current: derived,
      adapters,
      repository,
      runtime,
      ...(input.environment ? { environment: input.environment } : {}),
      ...(input.diagnose ? { diagnose: input.diagnose } : {}),
    });
  }

  const derivedRecord = derived.record;
  const forkSource = derivedRecord.forkSource;
  if (!forkSource) {
    return {
      ok: false,
      error: {
        code: -32076,
        message: "External rollback requires an untouched Fork-derived Thread",
      },
    };
  }
  const sourceResolution = await runtime.resolve(forkSource.hostThreadId);
  if (sourceResolution.kind === "error") {
    return { ok: false, error: sourceResolution.error };
  }
  if (sourceResolution.kind !== "external") {
    return {
      ok: false,
      error: { code: -32080, message: "External Fork source is unavailable" },
    };
  }
  const source = sourceResolution.thread;
  if (
    source.id === derived.id ||
    source.harnessId !== derived.harnessId ||
    !source.session.capabilities.history.fork ||
    (source.cwd !== derived.cwd && !source.session.capabilities.history.forkAcrossCwd)
  ) {
    return {
      ok: false,
      error: { code: -32076, message: "External rollback source lineage is unsupported" },
    };
  }
  if (!source.running) {
    const sourceRefreshError = await runtime.refresh(source);
    if (sourceRefreshError) return { ok: false, error: sourceRefreshError };
  }

  const sourceRecord = source.record;
  const sourceBoundaryIndex = sourceRecord.turnMappings.findIndex(
    ({ hostTurnId }) => hostTurnId === forkSource.hostTurnId,
  );
  if (sourceBoundaryIndex < 0 || derivedRecord.turnMappings.length !== sourceBoundaryIndex + 1) {
    return {
      ok: false,
      error: {
        code: -32076,
        message: "External rollback requires an untouched Fork-derived Thread",
      },
    };
  }
  const excludedActiveTurnCount =
    source.running || sourceRecord.turnMappings.length > derivedRecord.turnMappings.length ? 1 : 0;
  const retainedCount =
    derivedRecord.turnMappings.length - rollback.numTurns + excludedActiveTurnCount;
  if (retainedCount === derivedRecord.turnMappings.length) {
    return { ok: true, thread: derived.thread };
  }
  const boundary = sourceRecord.turnMappings[retainedCount - 1];
  if (retainedCount < 1 || !boundary?.nativeCheckpointRef) {
    return {
      ok: false,
      error: { code: -32080, message: "External Fork Checkpoint is unavailable" },
    };
  }
  const sourceNativeRef = sourceRecord.nativeSessionRef;
  const adapter = adapters.get(source.harnessId);
  if (!sourceNativeRef || !adapter) {
    return {
      ok: false,
      error: { code: -32079, message: "External Native Session is unavailable" },
    };
  }

  let opened: Awaited<ReturnType<HarnessAdapter["open"]>>;
  try {
    opened = await runtime.openWithStartup(adapter, derivedRecord, {
      kind: "fork",
      cwd: derived.cwd,
      environment: {
        ...(input.environment ?? process.env),
        [DELEGATION_THREAD_ID_ENV]: derived.id,
      },
      sourceRef: sourceNativeRef as NativeSessionRef,
      checkpoint: boundary.nativeCheckpointRef as NativeCheckpointRef,
    });
  } catch {
    return { ok: false, error: { code: -32076, message: "External Thread fork failed" } };
  }
  if (!opened.ok) {
    return {
      ok: false,
      error: harnessFailure(
        input.diagnose,
        { harnessId: derived.harnessId, threadId: derived.id, operation: "fork" },
        opened.error,
        "fork",
      ),
    };
  }

  const session = opened.value;
  const finalNativeRef = session.initialState.nativeRef;
  if (
    !finalNativeRef ||
    finalNativeRef.nativeSessionId === sourceNativeRef.nativeSessionId ||
    finalNativeRef.nativeSessionId === derivedRecord.nativeSessionRef?.nativeSessionId
  ) {
    await session.close().catch(() => undefined);
    return {
      ok: false,
      error: { code: -32076, message: "External rollback did not create a distinct Session" },
    };
  }
  const snapshot = await session.readSnapshot();
  if (!snapshot.ok) {
    await session.close().catch(() => undefined);
    return {
      ok: false,
      error: harnessFailure(
        input.diagnose,
        { harnessId: derived.harnessId, threadId: derived.id, operation: "read" },
        snapshot.error,
        "read",
      ),
    };
  }
  if (snapshot.value.turns.length !== retainedCount) {
    await session.close().catch(() => undefined);
    return {
      ok: false,
      error: { code: -32080, message: "External Fork result does not match the rollback boundary" },
    };
  }

  let aligned;
  try {
    aligned = await repository.commitForkRollback(
      derivedRecord,
      sourceRecord,
      finalNativeRef as NativeSessionRef,
      snapshot.value,
    );
  } catch {
    await session.close().catch(() => undefined);
    return {
      ok: false,
      error: { code: -32081, message: "External rollback could not be persisted" },
    };
  }
  const thread = externalThreadValue({
    record: aligned.record,
    turns: ownTurns(aligned.record, aligned.turns),
    sessionId: derived.sessionId,
  });
  const replaced = await runtime.replace(derived, {
    record: aligned.record,
    session,
    sessionId: derived.sessionId,
    thread,
    turns: aligned.turns,
    historicalPlans: aligned.historicalPlans,
  });
  return { ok: true, thread: replaced.thread };
}
