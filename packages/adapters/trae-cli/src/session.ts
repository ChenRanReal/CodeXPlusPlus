import { randomUUID } from "node:crypto";

import type { CreateElicitationRequest, RequestPermissionRequest } from "@agentclientprotocol/sdk";
import {
  HarnessOutputChannel,
  unsupportedSteer,
  validateHostApprovalResponse,
  validateHostQuestionResponse,
  type HarnessError,
  type HarnessOutput,
  type HarnessResult,
  type HarnessSession,
  type HarnessSessionState,
  type HostApprovalInteraction,
  type HostCommand,
  type HostQuestionInteraction,
  type HostThreadSnapshot,
  type HostTurnSnapshot,
  type InteractionRespondAccepted,
  type InteractionRespondCommand,
  type ModelSelectCommand,
  type ModelSelectCompleted,
  type PermissionModeSelectCommand,
  type PermissionModeSelectCompleted,
  type ThinkingSelectCommand,
  type ThinkingSelectCompleted,
  type TurnCancelAccepted,
  type TurnCancelCommand,
  type TurnOutcome,
  type TurnStartAccepted,
  type TurnStartCommand,
  type TurnSteerAccepted,
  type TurnSteerCommand,
} from "@codexhost/harness-adapter";
import {
  harnessIdSchema,
  hostInteractionIdSchema,
  hostTurnIdSchema,
  nativeSessionRefSchema,
  type NativeTurnRef,
} from "@codexhost/shared-contracts";

import { adoptedTraeHome } from "./accounts.js";
import {
  traeCapabilities,
  traeCatalog,
  traeModes,
  traeState,
  traeUsage,
  type TraeSessionInfo,
} from "./models.js";
import { TraeTurnOutput, traeHistory, traeTurnRef } from "./projection.js";
import {
  traeApprovalEffect,
  traeElicitationResponse,
  traePermissionAllows,
  traePermissionResponse,
  traePlanText,
  traeQuestions,
} from "./questions.js";
import { readTraeRolloutTurns, type TraeRolloutTurn } from "./rollout-outcomes.js";
import type { TraeTransport } from "./transport.js";

interface PendingApproval {
  kind: "approval";
  interaction: HostApprovalInteraction;
  resolve(value: string | undefined): void;
}

interface PendingQuestion {
  kind: "question";
  interaction: HostQuestionInteraction;
  resolve(value: Record<string, string[]> | undefined): void;
}

export class TraeSession implements HarnessSession {
  readonly harnessId = harnessIdSchema.parse("trae-cli");
  readonly initialUsage = null;
  readonly initialState: HarnessSessionState;
  readonly outputs;
  readonly #channel = new HarnessOutputChannel<HarnessOutput>();
  readonly #pending = new Map<string, PendingApproval | PendingQuestion>();
  readonly #history: HostTurnSnapshot[];
  #info: TraeSessionInfo;
  #active: { turnId: string; cancelled: boolean; task: Promise<void> } | undefined;
  #configuring = false;
  #closed = false;

  /** Projects ACP replay together with terminal evidence from the native rollout. */
  constructor(
    readonly transport: TraeTransport,
    info: TraeSessionInfo,
    readonly onClose: () => void,
    rolloutTurns?: ReadonlyMap<string, TraeRolloutTurn | null>,
    knownTurnRefs?: readonly NativeTurnRef[],
  ) {
    this.#info = info;
    this.outputs = this.#channel.outputs;
    this.#history = traeHistory(transport.sessionId, transport.replay, rolloutTurns, knownTurnRefs);
    this.initialState = {
      ...traeState(info),
      nativeRef: nativeSessionRefSchema.parse({
        harnessId: this.harnessId,
        nativeSessionId: transport.sessionId,
        formatVersion: 1,
      }),
    };
  }

  get capabilities() {
    return traeCapabilities(this.#info);
  }

  modelCatalog() {
    return traeCatalog(this.#info);
  }

  async readSnapshot(): Promise<HarnessResult<HostThreadSnapshot>> {
    if (this.#closed) return rejected("invalidState", "TRAE session is closed");
    return { ok: true, value: { turns: this.#history, state: { ...this.initialState } } };
  }

  execute(command: TurnStartCommand): Promise<HarnessResult<TurnStartAccepted>>;
  execute(command: TurnSteerCommand): Promise<HarnessResult<TurnSteerAccepted>>;
  execute(command: TurnCancelCommand): Promise<HarnessResult<TurnCancelAccepted>>;
  execute(command: InteractionRespondCommand): Promise<HarnessResult<InteractionRespondAccepted>>;
  execute(command: ModelSelectCommand): Promise<HarnessResult<ModelSelectCompleted>>;
  execute(command: ThinkingSelectCommand): Promise<HarnessResult<ThinkingSelectCompleted>>;
  execute(
    command: PermissionModeSelectCommand,
  ): Promise<HarnessResult<PermissionModeSelectCompleted>>;
  async execute(
    command: HostCommand,
  ): Promise<
    HarnessResult<
      | TurnStartAccepted
      | TurnSteerAccepted
      | TurnCancelAccepted
      | InteractionRespondAccepted
      | ModelSelectCompleted
      | ThinkingSelectCompleted
      | PermissionModeSelectCompleted
    >
  > {
    if (this.#closed) return rejected("invalidState", "TRAE session is closed");
    if (command.type === "turn.steer") return unsupportedSteer("TRAE CLI");
    if (command.type === "interaction.respond") return this.#respond(command);
    if (command.type === "turn.cancel") return this.#cancel(command.turnId);
    if (this.#active || this.#configuring) return rejected("sessionBusy", "TRAE session is busy");
    if (command.type === "turn.start") return this.#start(command.turnId, command.input);
    if (command.type === "thinking.select") {
      return rejected("unsupported", "TRAE CLI does not advertise a Thinking selector");
    }
    this.#configuring = true;
    try {
      if (command.type === "model.select") await this.#selectModel(command.model);
      else await this.#selectMode(command.permissionModeId);
      return { ok: true, value: { completed: true } };
    } catch (error) {
      return { ok: false, error: traeError(error) };
    } finally {
      this.#configuring = false;
    }
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    for (const pending of this.#pending.values()) pending.resolve(undefined);
    this.#pending.clear();
    this.#channel.end();
    await this.transport.close();
    this.onClose();
  }

  async #start(
    turnId: string,
    input: readonly { type: "text"; text: string }[],
  ): Promise<HarnessResult<TurnStartAccepted>> {
    const text = input
      .map((part) => part.text)
      .join("\n")
      .trim();
    if (!text) return rejected("invalidRequest", "TRAE CLI requires nonempty text");
    const active = { turnId, cancelled: false, task: Promise.resolve() };
    this.#active = active;
    active.task = this.#run(turnId, text, active);
    return { ok: true, value: { turnId: hostTurnIdSchema.parse(turnId) } };
  }

  async #run(
    turnId: string,
    text: string,
    active: { turnId: string; cancelled: boolean },
  ): Promise<void> {
    const parsedTurnId = hostTurnIdSchema.parse(turnId);
    const output = new TraeTurnOutput(turnId, (event) =>
      this.#channel.emit({ kind: "event", event }),
    );
    this.#channel.emit({ kind: "event", event: { type: "turn.started", turnId: parsedTurnId } });
    let outcome: TurnOutcome = {
      status: "failed",
      error: { code: "nativeFailure", message: "TRAE turn failed", retryable: false },
    };
    let fault: HarnessError | undefined;
    try {
      const result = await this.transport.prompt(text, {
        update: (notification) => output.observe(notification),
        permission: (request) => this.#permission(turnId, request),
        elicitation: (request) => this.#question(turnId, request),
      });
      const usage = traeUsage(result);
      if (usage) {
        this.#channel.emit({
          kind: "event",
          event: { type: "session.usage.changed", usage, observedForTurnId: parsedTurnId },
        });
      }
      const stopReason =
        isRecord(result) && typeof result.stopReason === "string" ? result.stopReason : "";
      outcome =
        active.cancelled || stopReason === "cancelled"
          ? { status: "cancelled" }
          : stopReason === "end_turn"
            ? { status: "succeeded" }
            : {
                status: "failed",
                error: {
                  code: "nativeFailure",
                  message: `TRAE CLI stopped: ${stopReason || "unknown"}`,
                  retryable: false,
                },
              };
    } catch (error) {
      fault = traeError(error);
      outcome = active.cancelled ? { status: "cancelled" } : { status: "failed", error: fault };
    }
    this.#cancelPending();
    output.finish(
      outcome.status === "succeeded" ? { status: "succeeded" } : { status: "cancelled" },
    );
    const key = await this.#resolveLiveTurnKey(output, text);
    const nativeTurnRef = key ? traeTurnRef(this.transport.sessionId, key) : undefined;
    if (outcome.status === "succeeded" && !nativeTurnRef) {
      outcome = {
        status: "failed",
        error: {
          code: "protocolError",
          message: "TRAE CLI completed a turn without a native turn id",
          retryable: false,
        },
      };
    }
    if (nativeTurnRef) {
      this.#history.push({
        nativeTurnRef,
        input: [{ type: "text", text }],
        items: output.snapshots(
          outcome.status === "succeeded" ? { status: "succeeded" } : { status: "cancelled" },
        ),
        outcome:
          outcome.status === "failed"
            ? { status: "failed", error: outcome.error }
            : outcome.status === "cancelled"
              ? { status: "cancelled" }
              : { status: "succeeded" },
      });
    }
    this.#active = undefined;
    this.#channel.emit({
      kind: "event",
      event: {
        type: "turn.completed",
        turnId: parsedTurnId,
        outcome,
        ...(nativeTurnRef ? { nativeTurnRef } : {}),
      },
    });
    if (fault && !this.#closed) {
      this.#channel.emit({ kind: "event", event: { type: "session.faulted", error: fault } });
      void this.close();
    }
  }

  async #permission(turnId: string, request: RequestPermissionRequest) {
    const plan = traePlanText(request);
    const interactionId = hostInteractionIdSchema.parse(randomUUID());
    const interaction: HostApprovalInteraction = {
      type: "approval",
      interactionId,
      turnId: hostTurnIdSchema.parse(turnId),
      title: plan ? "计划审批" : request.toolCall.title || "TRAE CLI",
      ...(plan ? { description: plan } : {}),
      subject: { type: "nativeAction" },
      actions: request.options.map((option) => ({
        id: option.optionId,
        label: option.name,
        effect: traeApprovalEffect(option.kind),
      })),
    };
    const actionId = await new Promise<string | undefined>((resolve) => {
      this.#pending.set(interactionId, { kind: "approval", interaction, resolve });
      this.#channel.emit({ kind: "interaction", interaction });
    });
    if (!actionId) return { outcome: { outcome: "cancelled" as const } };
    if (plan && traePermissionAllows(request, actionId))
      await this.transport.configure("mode", "default");
    return traePermissionResponse(request, actionId);
  }

  async #question(turnId: string, request: CreateElicitationRequest) {
    const questions = traeQuestions(request);
    if (questions.length === 0) return { action: "cancel" as const };
    const interactionId = hostInteractionIdSchema.parse(randomUUID());
    const interaction: HostQuestionInteraction = {
      type: "question",
      interactionId,
      turnId: hostTurnIdSchema.parse(turnId),
      title: "提问",
      questions,
    };
    const answers = await new Promise<Record<string, string[]> | undefined>((resolve) => {
      this.#pending.set(interactionId, { kind: "question", interaction, resolve });
      this.#channel.emit({ kind: "interaction", interaction });
    });
    if (!answers) return { action: "cancel" as const };
    return traeElicitationResponse(request, { type: "question", answers });
  }

  #respond(command: InteractionRespondCommand): HarnessResult<InteractionRespondAccepted> {
    const pending = this.#pending.get(command.interactionId);
    if (!pending) return rejected("invalidState", "TRAE interaction is no longer waiting");
    if (pending.kind === "approval") {
      if (command.response.type !== "approval") {
        return rejected("invalidRequest", "TRAE approval expects an approval response");
      }
      const error = validateHostApprovalResponse(pending.interaction, command.response);
      if (error) return { ok: false, error };
      pending.resolve(command.response.actionId);
    } else {
      if (command.response.type !== "question") {
        return rejected("invalidRequest", "TRAE question expects a question response");
      }
      const error = validateHostQuestionResponse(pending.interaction, command.response);
      if (error) return { ok: false, error };
      pending.resolve(command.response.cancelled ? undefined : command.response.answers);
    }
    this.#pending.delete(command.interactionId);
    return { ok: true, value: { accepted: true } };
  }

  async #cancel(turnId: string): Promise<HarnessResult<{ cancellationRequested: true }>> {
    if (!this.#active || this.#active.turnId !== turnId) {
      return rejected("invalidState", "TRAE turn is not active");
    }
    this.#active.cancelled = true;
    this.#cancelPending();
    try {
      await this.transport.cancel();
    } catch {
      await this.transport.close();
    }
    return { ok: true, value: { cancellationRequested: true } };
  }

  async #selectModel(model: ModelSelectCommand["model"]): Promise<void> {
    const catalog = traeCatalog(this.#info);
    if (!catalog.models.some((entry) => entry.ref.id === model.id)) {
      throw new TraeSessionError("invalidRequest", "Model is not in the TRAE CLI catalog");
    }
    this.#info = await this.transport.configure("model", model.id);
    const confirmed = traeState(this.#info).effectiveModel?.id;
    if (confirmed !== model.id)
      throw new TraeSessionError("protocolError", "TRAE CLI did not confirm the model");
    Object.assign(this.initialState, traeState(this.#info));
    this.#publishState();
  }

  async #selectMode(
    permissionModeId: PermissionModeSelectCommand["permissionModeId"],
  ): Promise<void> {
    const modes = traeModes(this.#info);
    if (!modes?.modes.some((mode) => mode.id === permissionModeId)) {
      throw new TraeSessionError("invalidRequest", "Unknown TRAE permission mode");
    }
    this.#info = await this.transport.configure("mode", permissionModeId);
    if (traeState(this.#info).effectivePermissionModeId !== permissionModeId) {
      throw new TraeSessionError("protocolError", "TRAE CLI did not confirm the permission mode");
    }
    Object.assign(this.initialState, traeState(this.#info));
    this.#publishState();
  }

  async #resolveLiveTurnKey(output: TraeTurnOutput, text: string): Promise<string | undefined> {
    if (output.explicitTurnId) return output.explicitTurnId;
    const environment = this.transport.options.environment ?? process.env;
    const rolloutTurns = await readTraeRolloutTurns(
      environment.TRAE_HOME ?? adoptedTraeHome(environment),
      this.transport.sessionId,
    ).catch(() => undefined);
    if (rolloutTurns && rolloutTurns.size > 0) {
      const existingKeys = new Set(this.#history.map((turn) => turn.nativeTurnRef.nativeTurnKey));
      for (const id of output.observedIds) {
        const turn = rolloutTurns.get(id);
        if (turn?.userMessageId && !existingKeys.has(turn.userMessageId)) {
          return turn.userMessageId;
        }
      }
      let latestMatch: TraeRolloutTurn | undefined;
      for (const turn of rolloutTurns.values()) {
        if (
          turn?.userMessageId &&
          !existingKeys.has(turn.userMessageId) &&
          turn.input === text &&
          (!latestMatch || turn.order > latestMatch.order)
        ) {
          latestMatch = turn;
        }
      }
      if (latestMatch?.userMessageId) return latestMatch.userMessageId;
    }
    return output.nativeTurnKey;
  }

  #publishState(): void {
    this.#channel.emit({
      kind: "event",
      event: { type: "session.state.changed", state: { ...this.initialState } },
    });
  }

  #cancelPending(): void {
    for (const pending of this.#pending.values()) pending.resolve(undefined);
    this.#pending.clear();
  }
}

export class TraeSessionError extends Error {
  constructor(
    readonly code: HarnessError["code"],
    message: string,
  ) {
    super(message);
    this.name = "TraeSessionError";
  }
}

export function traeError(error: unknown): HarnessError {
  if (error instanceof TraeSessionError)
    return { code: error.code, message: error.message, retryable: false };
  const message = error instanceof Error ? error.message : "TRAE CLI request failed";
  const kind = error instanceof Error && "kind" in error ? String(error.kind) : "";
  const code =
    kind === "notInstalled"
      ? "notInstalled"
      : kind === "authenticationRequired" || /authentication required|not logged in/iu.test(message)
        ? "authenticationRequired"
        : kind === "protocolError"
          ? "protocolError"
          : "nativeFailure";
  return { code, message, retryable: false };
}

export function rejected(code: HarnessError["code"], message: string): HarnessResult<never> {
  return { ok: false, error: { code, message, retryable: false } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
