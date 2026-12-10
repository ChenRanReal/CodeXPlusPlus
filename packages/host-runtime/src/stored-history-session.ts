import { HarnessOutputChannel } from "@codexhost/harness-adapter";
import type {
  HarnessCommandCapability,
  HarnessError,
  HarnessOutput,
  HarnessResult,
  HarnessSession,
  HarnessSessionState,
  HostCommand,
  HostThreadSnapshot,
  TurnCancelAccepted,
  TurnCancelCommand,
  TurnStartAccepted,
  TurnStartCommand,
  TurnSteerAccepted,
  TurnSteerCommand,
  InteractionRespondAccepted,
  InteractionRespondCommand,
  ModelSelectCommand,
  ModelSelectCompleted,
  PermissionModeSelectCommand,
  PermissionModeSelectCompleted,
  ThinkingSelectCommand,
  ThinkingSelectCompleted,
} from "@codexhost/harness-adapter";
import type {
  HarnessContextWindowOptionId,
  HarnessId,
  HarnessModelCatalog,
  HarnessSessionCapabilities,
  NativeSessionRef,
} from "@codexhost/shared-contracts";

/**
 * Serves a disk projection immediately. The native process starts on the first
 * command that needs a writable Session, then this object forwards to it.
 */
export class StoredHistorySession implements HarnessSession {
  readonly initialUsage = null;
  readonly outputs: AsyncIterable<HarnessOutput>;
  readonly initialState: HarnessSessionState;
  readonly #channel = new HarnessOutputChannel<HarnessOutput>();
  readonly #capabilities: HarnessSessionCapabilities;
  readonly #openLive: () => Promise<HarnessResult<HarnessSession>>;
  #snapshot: HostThreadSnapshot;
  #live: HarnessSession | undefined;
  #opening: Promise<HarnessResult<HarnessSession>> | undefined;
  #closed = false;

  constructor(input: {
    harnessId: HarnessId;
    nativeRef: NativeSessionRef;
    snapshot: HostThreadSnapshot;
    capabilities: HarnessSessionCapabilities;
    openLive: () => Promise<HarnessResult<HarnessSession>>;
  }) {
    this.harnessId = input.harnessId;
    this.#capabilities = input.capabilities;
    this.#snapshot = input.snapshot;
    this.#openLive = input.openLive;
    this.outputs = this.#channel.outputs;
    this.initialState = { ...input.snapshot.state, nativeRef: input.nativeRef };
  }

  readonly harnessId: HarnessId;
  commands?: HarnessCommandCapability;
  modelCatalog?: () => HarnessModelCatalog;

  get capabilities(): HarnessSessionCapabilities {
    return this.#live?.capabilities ?? this.#capabilities;
  }

  readCapabilities(): Promise<HarnessSessionCapabilities> {
    const live = this.#live;
    if (live?.readCapabilities) return live.readCapabilities();
    return Promise.resolve(live?.capabilities ?? this.#capabilities);
  }

  hasBackgroundWork(): boolean {
    return this.#live?.hasBackgroundWork?.() === true;
  }

  stopBackgroundWork(): Promise<HarnessResult<void>> {
    const live = this.#live;
    if (live?.stopBackgroundWork) return live.stopBackgroundWork();
    return Promise.resolve({ ok: true, value: undefined });
  }

  async readSnapshot(): Promise<HarnessResult<HostThreadSnapshot>> {
    if (this.#closed) return failed("invalidState", "Stored history session is closed");
    if (this.#live) return this.#live.readSnapshot();
    return { ok: true, value: structuredClone(this.#snapshot) };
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
  async execute(command: HostCommand) {
    const live = await this.#ensureLive();
    if (!live.ok) return live;
    switch (command.type) {
      case "turn.start":
        return live.value.execute(command);
      case "turn.steer":
        return live.value.execute(command);
      case "turn.cancel":
        return live.value.execute(command);
      case "interaction.respond":
        return live.value.execute(command);
      case "model.select":
        return live.value.execute(command);
      case "thinking.select":
        return live.value.execute(command);
      case "permissionMode.select":
        return live.value.execute(command);
    }
  }

  async selectContextWindow(contextWindowOptionId: HarnessContextWindowOptionId) {
    const live = await this.#ensureLive();
    if (!live.ok) return live;
    if (!live.value.selectContextWindow)
      return failed("unsupported", "Context window selection is unavailable");
    return live.value.selectContextWindow(contextWindowOptionId);
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    const pending = this.#opening;
    const opened = pending ? await pending : undefined;
    const live = this.#live ?? (opened?.ok ? opened.value : undefined);
    this.#channel.end();
    await live?.close().catch(() => undefined);
  }

  async #ensureLive(): Promise<HarnessResult<HarnessSession>> {
    if (this.#closed) return failed("invalidState", "Stored history session is closed");
    if (this.#live) return { ok: true, value: this.#live };
    this.#opening ??= this.#start();
    const opened = await this.#opening;
    if (!opened.ok) this.#opening = undefined;
    return opened;
  }

  async #start(): Promise<HarnessResult<HarnessSession>> {
    let opened: HarnessResult<HarnessSession>;
    try {
      opened = await this.#openLive();
    } catch (error) {
      this.#opening = undefined;
      return failed(
        "internalError",
        error instanceof Error ? error.message : "Native Session could not be opened",
      );
    }
    if (!opened.ok) {
      this.#opening = undefined;
      return opened;
    }
    if (this.#closed) {
      await opened.value.close().catch(() => undefined);
      return failed("invalidState", "Stored history session is closed");
    }
    this.#live = opened.value;
    if (opened.value.commands) this.commands = opened.value.commands;
    const readCatalog = opened.value.modelCatalog?.bind(opened.value);
    if (readCatalog) this.modelCatalog = () => readCatalog();
    void this.#pipe(opened.value);
    return opened;
  }

  async #pipe(session: HarnessSession): Promise<void> {
    try {
      for await (const output of session.outputs) {
        if (this.#closed || !this.#channel.emit(output)) return;
      }
    } catch {
      if (!this.#closed) {
        this.#channel.emit({
          kind: "event",
          event: {
            type: "session.faulted",
            error: {
              code: "processExited",
              message: "Native Session output ended",
              retryable: false,
            },
          },
        });
      }
    } finally {
      if (!this.#closed) this.#channel.end();
    }
  }
}

function failed(code: HarnessError["code"], message: string): HarnessResult<never> {
  return { ok: false, error: { code, message, retryable: code === "internalError" } };
}
