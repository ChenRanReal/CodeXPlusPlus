import { randomUUID } from "node:crypto";
import path from "node:path";
import type {
  HarnessAccountDirectory,
  HarnessAdapter,
  HarnessError,
  HarnessInspection,
  HarnessResult,
  HarnessSession,
  InspectHarnessInput,
  OpenSessionInput,
} from "@codexhost/harness-adapter";
import {
  harnessIdSchema,
  harnessPermissionModeIdSchema,
  nativeCheckpointRefSchema,
  nativeSessionRefSchema,
  type HarnessId,
} from "@codexhost/shared-contracts";
import { qoderEnvironment, resolveQoderExecutable } from "./qoder-command.js";
import type { QoderAccountStore } from "./accounts.js";
import { projectQoderAccount } from "./qoder-account.js";
import { mapQoderException } from "./qoder-errors.js";
import { checkQoderLogin, qoderLoginRequired } from "./qoder-login-check.js";
import { mapQoderSnapshot } from "./qoder-history.js";
import {
  normalizeStoredQoderModelRef,
  parseQoderModelCatalog,
  qoderModelValue,
} from "./qoder-models.js";
import {
  mapToQoderPermissionMode,
  QODER_PERMISSION_MODE_CATALOG,
} from "./qoder-permission-modes.js";
import { QODER_FALLBACK_COMMAND_CATALOG } from "./qoder-slash-commands.js";
import type {
  ForkSessionOptions,
  ForkSessionResult,
  GetSessionInfoOptions,
  GetSessionMessagesOptions,
  QoderModelInfo,
  QoderOptions,
  QoderQuery,
  QoderQueryFactory,
  SDKSessionInfo,
  SessionMessage,
} from "./qoder-sdk-types.js";
import {
  QoderDaemonPool,
  type QoderDaemonLease,
  type QoderStartDaemon,
} from "./qoder-daemon-pool.js";
import { QoderSession } from "./qoder-sdk-transport.js";
import { loadQoderModels } from "./qoder-model-inspection.js";
import { QoderSessionImport } from "./qoder-session-import.js";
import { createQoderUsageStatistics } from "./qoder-usage-statistics.js";

import { QODER_RUNTIMES, qoderAuthForEnvironment, type QoderVariant } from "./qoder-runtime.js";

export interface QoderAdapterOptions {
  variant?: QoderVariant;
  commandOverride?: string;
  environment?: Record<string, string | undefined>;
  accountStore?: QoderAccountStore | null;
  platform?: NodeJS.Platform;
  queryFactory?: QoderQueryFactory;
  forkSession?: (sessionId: string, options?: ForkSessionOptions) => Promise<ForkSessionResult>;
  getSessionMessages?: (
    sessionId: string,
    options?: GetSessionMessagesOptions,
  ) => Promise<SessionMessage[]>;
  getSessionInfo?: (
    sessionId: string,
    options?: GetSessionInfoOptions,
  ) => Promise<SDKSessionInfo | undefined>;
  listSessions?: () => Promise<SDKSessionInfo[]>;
  getAvailableModels?: () => Promise<QoderModelInfo[]>;
  resolveExecutable?: typeof resolveQoderExecutable;
  accountWorkerPath?: string;
  /**
   * Starts a config-scoped SDK daemon. Defaults to the SDK's startDaemon() when no
   * queryFactory is injected; an injected queryFactory runs without daemons unless
   * this is also given.
   */
  startDaemon?: QoderStartDaemon;
}

type QoderInspection =
  | Extract<HarnessInspection, { status: "ready" }>
  | { status: "unavailable" | "notInstalled"; error: HarnessError };

export class QoderAdapter implements HarnessAdapter {
  readonly normalizeStoredModelRef = normalizeStoredQoderModelRef;
  readonly harnessId: HarnessId;
  readonly #variant: QoderVariant;
  readonly commandCatalog = QODER_FALLBACK_COMMAND_CATALOG;
  readonly liveCommandCatalog = true;
  readonly accountDirectory?: HarnessAccountDirectory;
  readonly sessionImport: QoderSessionImport;
  readonly usageStatistics: ReturnType<typeof createQoderUsageStatistics>;

  readonly #commandOverride: string | undefined;
  readonly #environment: Record<string, string | undefined>;
  readonly #accounts: QoderAccountStore | null;
  readonly #platform: NodeJS.Platform;
  readonly #queryFactory: QoderQueryFactory;
  readonly #forkSession: (
    sessionId: string,
    options?: ForkSessionOptions,
  ) => Promise<ForkSessionResult>;
  readonly #getSessionMessages: (
    sessionId: string,
    options?: GetSessionMessagesOptions,
  ) => Promise<SessionMessage[]>;
  readonly #getSessionInfo: (
    sessionId: string,
    options?: GetSessionInfoOptions,
  ) => Promise<SDKSessionInfo | undefined>;
  readonly #getAvailableModels: (() => Promise<QoderModelInfo[]>) | undefined;
  readonly #resolveExecutable: typeof resolveQoderExecutable;
  readonly #accountWorkerPath: string | undefined;

  readonly #sessions = new Set<HarnessSession>();
  readonly #inspections = new Map<string, Extract<HarnessInspection, { status: "ready" }>>();
  readonly #inFlightInspections = new Map<string, Promise<QoderInspection>>();
  readonly #inspectionTasks = new Set<Promise<QoderInspection>>();
  readonly #daemons: QoderDaemonPool | undefined;
  readonly #inspectionController = new AbortController();
  #closed = false;

  constructor(options: QoderAdapterOptions = {}) {
    this.#variant = options.variant ?? "global";
    const runtime = QODER_RUNTIMES[this.#variant];
    this.harnessId = harnessIdSchema.parse(runtime.harnessId);
    this.#commandOverride =
      options.commandOverride ?? options.environment?.[runtime.commandEnvironmentVariable];
    this.#environment = qoderEnvironment(options.environment);
    this.#accounts = options.accountStore ?? null;
    this.usageStatistics = createQoderUsageStatistics(
      { ...process.env, ...options.environment },
      this.#variant,
    );
    this.#platform = options.platform ?? process.platform;
    this.#accountWorkerPath = options.accountWorkerPath;
    const startDaemon =
      options.startDaemon ??
      (options.queryFactory === undefined && typeof runtime.sdk.startDaemon === "function"
        ? (config: Parameters<QoderStartDaemon>[0]) => runtime.sdk.startDaemon(config)
        : undefined);
    this.#daemons = startDaemon ? new QoderDaemonPool(startDaemon) : undefined;
    this.#queryFactory = options.queryFactory ?? ((input) => runtime.sdk.query(input));
    this.#forkSession = options.forkSession ?? runtime.sdk.forkSession;
    this.#getSessionMessages = options.getSessionMessages ?? runtime.sdk.getSessionMessages;
    this.#getSessionInfo = options.getSessionInfo ?? runtime.sdk.getSessionInfo;
    this.sessionImport = new QoderSessionImport({
      harnessId: this.harnessId,
      displayName: this.#variant === "cn" ? "Qoder CN" : "Qoder",
      listSessions: options.listSessions ?? (() => runtime.sdk.listSessions()),
      getSessionInfo: this.#getSessionInfo,
    });
    this.#getAvailableModels = options.getAvailableModels;
    this.#resolveExecutable =
      options.resolveExecutable ??
      ((input, dependencies) =>
        resolveQoderExecutable({ ...input, variant: this.#variant }, dependencies));
    if (this.#accounts) {
      const store = this.#accounts;
      this.accountDirectory = {
        addMode: "login",
        isInstalled: () => {
          try {
            this.#resolveExecutable({
              ...(this.#commandOverride ? { command: this.#commandOverride } : {}),
              environment: this.#environment as NodeJS.ProcessEnv,
              platform: this.#platform,
            });
            return true;
          } catch {
            return false;
          }
        },
        list: () => store.list(),
        add: async () => {
          let executable: string;
          try {
            executable = this.#resolveExecutable({
              ...(this.#commandOverride ? { command: this.#commandOverride } : {}),
              environment: this.#environment as NodeJS.ProcessEnv,
              platform: this.#platform,
            });
          } catch {
            return {
              ok: false,
              error: {
                code: "notInstalled",
                message:
                  this.#variant === "cn"
                    ? "Qoder CN CLI is not installed"
                    : "Qoder CLI is not installed",
                retryable: false,
              },
            };
          }
          try {
            await store.beginLogin(executable, this.#environment as NodeJS.ProcessEnv);
            return { ok: true, value: await store.list() };
          } catch (error) {
            return {
              ok: false,
              error: {
                code: "nativeFailure",
                message: error instanceof Error ? error.message : "Qoder login launch failed",
                retryable: false,
              },
            };
          }
        },
        select: async (accountId: string) => {
          try {
            await store.select(accountId);
            this.#inspections.clear();
            return { ok: true, value: await store.list() };
          } catch (error) {
            return {
              ok: false,
              error: {
                code: "invalidRequest",
                message: error instanceof Error ? error.message : "Qoder account selection failed",
                retryable: false,
              },
            };
          }
        },
        remove: async (accountId: string) => {
          try {
            await store.remove(accountId);
            this.#inspections.clear();
            return { ok: true, value: await store.list() };
          } catch (error) {
            return {
              ok: false,
              error: {
                code: "invalidRequest",
                message: error instanceof Error ? error.message : "Qoder account removal failed",
                retryable: false,
              },
            };
          }
        },
      };
    }
  }

  #effectiveEnvironment(): Record<string, string | undefined> {
    return {
      ...this.#environment,
      ...(this.#accounts?.environment() ?? {}),
    };
  }

  /** Leases a daemon owning this launch config, or undefined when daemons are not managed. */
  async #leaseDaemon(input: {
    environment: Record<string, string | undefined>;
    pathToQoderCLIExecutable?: string;
    pathToQoderWorkerRuntime?: string;
  }): Promise<QoderDaemonLease | undefined> {
    if (!this.#daemons) return undefined;
    return this.#daemons.acquire({
      auth: qoderAuthForEnvironment(this.#variant, input.environment),
      env: input.environment,
      ...(input.pathToQoderCLIExecutable
        ? { pathToQoderCLIExecutable: input.pathToQoderCLIExecutable }
        : {}),
      ...(input.pathToQoderWorkerRuntime
        ? { launchMode: "worker", pathToQoderWorkerRuntime: input.pathToQoderWorkerRuntime }
        : {}),
    });
  }

  /** Query options for a probe; launch config goes to the daemon when one is leased. */
  #probeLaunchOptions(
    lease: QoderDaemonLease | undefined,
    executable: string | undefined,
  ): Partial<QoderOptions> {
    if (lease) return { daemon: lease.daemon };
    const env = this.#effectiveEnvironment();
    return {
      ...(executable ? { pathToQoderCLIExecutable: executable } : {}),
      env,
      auth: qoderAuthForEnvironment(this.#variant, env),
    };
  }

  async inspectAccount() {
    let probe: QoderQuery | undefined;
    let lease: QoderDaemonLease | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const env = this.#effectiveEnvironment();
      // The Windows CN CLI's native process can open a visible terminal during startup.
      const accountWorkerPath = this.#daemons ? this.#accountWorkerPath : undefined;
      const executable = this.#resolveExecutable({
        ...(this.#commandOverride ? { command: this.#commandOverride } : {}),
        environment: env as NodeJS.ProcessEnv,
        platform: this.#platform,
      });
      lease = await this.#leaseDaemon({
        environment: env,
        pathToQoderCLIExecutable: executable,
        ...(accountWorkerPath ? { pathToQoderWorkerRuntime: accountWorkerPath } : {}),
      });
      if (!accountWorkerPath) {
        probe = this.#queryFactory({
          prompt: "",
          options: {
            cwd: process.cwd(),
            ...this.#probeLaunchOptions(lease, executable),
          },
        });
      }
      const account = probe ?? lease?.daemon;
      if (!account) return null;
      return await Promise.race([
        Promise.all([
          account.getUsageInfo?.(),
          account.accountInfo?.().catch(() => undefined),
        ]).then(([usage, identity]) => projectQoderAccount(usage, identity)),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), 10_000);
        }),
      ]);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      try {
        await probe?.close();
      } catch {
        // The quota probe must not leak a query process.
      }
      await lease?.release();
    }
  }

  async inspect(input?: InspectHarnessInput): Promise<QoderInspection> {
    const cacheKey = input?.cwd ?? "";
    if (this.#closed) {
      return {
        status: "unavailable",
        error: { code: "invalidState", message: "Qoder adapter is closed", retryable: false },
      };
    }

    if (input?.refresh) {
      this.#inspections.clear();
      this.#inFlightInspections.clear();
    } else {
      const cached = this.#inspections.get(cacheKey);
      if (cached) return cached;

      const inFlight = this.#inFlightInspections.get(cacheKey);
      if (inFlight) return inFlight;
    }

    const task = Promise.resolve().then(async (): Promise<QoderInspection> => {
      try {
        const executable = this.#resolveExecutable({
          ...(this.#commandOverride ? { command: this.#commandOverride } : {}),
          environment: this.#environment as NodeJS.ProcessEnv,
          platform: this.#platform,
        });

        let rawModels: QoderModelInfo[] | undefined;
        if (this.#getAvailableModels) {
          try {
            rawModels = await loadQoderModels(
              { getAvailableModels: this.#getAvailableModels },
              new AbortController(),
              this.#inspectionController.signal,
            );
          } catch (error) {
            return { status: "unavailable", error: mapQoderException(error) };
          }
        } else {
          let stderr = "";
          let lease: QoderDaemonLease | undefined;
          try {
            lease = await this.#leaseDaemon({
              environment: this.#environment,
              pathToQoderCLIExecutable: executable,
            });
            const controller = new AbortController();
            const probeQuery = this.#queryFactory({
              prompt: "",
              options: {
                cwd: input?.cwd ?? process.cwd(),
                abortController: controller,
                stderr: (chunk) => {
                  stderr = (stderr + chunk).slice(-8192);
                },
                ...this.#probeLaunchOptions(lease, executable),
              },
            });
            try {
              if (probeQuery.getAvailableModels) {
                rawModels = await loadQoderModels(
                  probeQuery,
                  controller,
                  this.#inspectionController.signal,
                  this.#variant === "cn" && this.#platform === "win32" ? 30_000 : undefined,
                );
              }
            } finally {
              // Stop an abandoned probe's daemon before waiting for its Session close handshake.
              if (controller.signal.aborted) await lease?.release();
              try {
                await probeQuery.close();
              } catch {
                // Ignore query close error
              }
            }
          } catch (error) {
            const needsLogin =
              qoderLoginRequired(stderr + (lease?.stderr() ?? "")) ||
              (error instanceof Error &&
                error.message === "Transport closed" &&
                qoderAuthForEnvironment(this.#variant, this.#environment).type === "qodercli" &&
                (await checkQoderLogin(executable, this.#environment, input?.cwd)));
            const result: QoderInspection = {
              status: "unavailable",
              error: needsLogin
                ? {
                    code: "authenticationRequired",
                    message: `Please run ${this.#variant === "cn" ? "qoderclicn" : "qodercli"} login to authenticate.`,
                    retryable: false,
                  }
                : mapQoderException(error),
            };
            return result;
          } finally {
            await lease?.release();
          }
        }

        const catalog = parseQoderModelCatalog(rawModels);
        const result: Extract<HarnessInspection, { status: "ready" }> = {
          status: "ready",
          catalog,
          permissionModes: QODER_PERMISSION_MODE_CATALOG,
          capabilities: {
            configuration: {
              selectModel: true,
              selectThinkingOption: catalog.thinkingOptions.length > 0,
              ...((catalog.contextWindowOptions?.length ?? 0) > 0
                ? { selectContextWindow: true }
                : {}),
              selectPermissionMode: true,
              permissionModeScope: "live",
            },
            history: {
              fork: true,
              forkAcrossCwd: false,
              rollbackLastTurn: true,
            },
          },
        };

        if (!this.#closed && this.#inFlightInspections.get(cacheKey) === task) {
          this.#inspections.set(cacheKey, result);
        }
        return result;
      } catch {
        const errorResult: QoderInspection = {
          status: "notInstalled",
          error: {
            code: "notInstalled",
            message: "Qoder CLI is not installed",
            retryable: false,
          },
        };
        return errorResult;
      } finally {
        this.#inspectionTasks.delete(task);
        if (this.#inFlightInspections.get(cacheKey) === task) {
          this.#inFlightInspections.delete(cacheKey);
        }
      }
    });

    this.#inspectionTasks.add(task);
    this.#inFlightInspections.set(cacheKey, task);
    return task;
  }

  async open(input: OpenSessionInput): Promise<HarnessResult<HarnessSession>> {
    if ("model" in input && input.model && !qoderModelValue(input.model)) {
      return {
        ok: false,
        error: { code: "invalidRequest", message: "Invalid Qoder Model Ref", retryable: false },
      };
    }
    if (
      "permissionModeId" in input &&
      input.permissionModeId &&
      !mapToQoderPermissionMode(input.permissionModeId)
    ) {
      return {
        ok: false,
        error: {
          code: "invalidRequest",
          message: "Invalid Qoder permission mode",
          retryable: false,
        },
      };
    }
    let permissionModeId = "permissionModeId" in input ? input.permissionModeId : undefined;
    if (input.kind === "create" && input.executionPolicy === "unattended-full-access") {
      if (permissionModeId && !["bypassPermissions", "yolo"].includes(permissionModeId)) {
        return {
          ok: false,
          error: {
            code: "invalidRequest",
            message: "unattended-full-access requires Qoder bypassPermissions",
            retryable: false,
          },
        };
      }
      permissionModeId = harnessPermissionModeIdSchema.parse("bypassPermissions");
    }
    const environment = qoderEnvironment(input.environment ?? this.#environment);
    let pathToQoderCLIExecutable: string | undefined;
    try {
      pathToQoderCLIExecutable = this.#resolveExecutable({
        ...(this.#commandOverride ? { command: this.#commandOverride } : {}),
        environment: environment as NodeJS.ProcessEnv,
        platform: this.#platform,
      });
    } catch {
      // Ignored if queryFactory is injected
    }

    let sessionId: string;
    let openResumeId: string | undefined;
    if (input.kind === "create") {
      sessionId = randomUUID();
    } else if (input.kind === "resume") {
      const id = input.nativeRef?.nativeSessionId;
      if (!id || typeof id !== "string" || input.nativeRef.harnessId !== this.harnessId) {
        return {
          ok: false,
          error: {
            code: "invalidRequest",
            message: "Native session ref missing nativeSessionId or belongs to another Harness",
            retryable: false,
          },
        };
      }
      sessionId = id;
      openResumeId = id;
    } else if (input.kind === "fork") {
      const sourceRef = nativeSessionRefSchema.safeParse(input.sourceRef);
      const checkpoint = nativeCheckpointRefSchema.safeParse(input.checkpoint);
      if (
        !sourceRef.success ||
        sourceRef.data.harnessId !== this.harnessId ||
        !checkpoint.success ||
        checkpoint.data.harnessId !== this.harnessId ||
        checkpoint.data.nativeSessionId !== sourceRef.data.nativeSessionId
      ) {
        return {
          ok: false,
          error: {
            code: "invalidRequest",
            message: "Qoder Fork identity does not belong to the source Session",
            retryable: false,
          },
        };
      }

      let sourceInfo: SDKSessionInfo | undefined;
      try {
        sourceInfo = await this.#getSessionInfo(sourceRef.data.nativeSessionId, { dir: input.cwd });
      } catch {
        // Ignore info lookup failure
      }
      if (sourceInfo?.cwd && path.resolve(sourceInfo.cwd) !== path.resolve(input.cwd)) {
        return {
          ok: false,
          error: {
            code: "unsupported",
            message: "Qoder cannot Fork across working directories",
            retryable: false,
          },
        };
      }

      let derivedSessionId: string;
      try {
        const forked = await this.#forkSession(sourceRef.data.nativeSessionId, {
          dir: input.cwd,
          upToMessageId: checkpoint.data.checkpointId,
        });
        derivedSessionId = forked.sessionId;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const isNotFound =
          message.toLowerCase().includes("not found") ||
          message.toLowerCase().includes("cannot find");
        return {
          ok: false,
          error: {
            code: isNotFound ? "checkpointNotFound" : "nativeFailure",
            message: `Qoder native fork failed: ${message}`,
            retryable: false,
          },
        };
      }

      sessionId = derivedSessionId;
      openResumeId = derivedSessionId;
    } else if (input.kind === "rollbackLastTurn") {
      const sourceRef = nativeSessionRefSchema.safeParse(input.sourceRef);
      if (!sourceRef.success || sourceRef.data.harnessId !== this.harnessId) {
        return {
          ok: false,
          error: {
            code: "invalidRequest",
            message: "Native session ref missing or invalid for Qoder rollbackLastTurn",
            retryable: false,
          },
        };
      }

      let sourceMessages: SessionMessage[];
      try {
        sourceMessages = await this.#getSessionMessages(sourceRef.data.nativeSessionId, {
          dir: input.cwd,
          view: "historical",
        });
      } catch (error) {
        return {
          ok: false,
          error: {
            code: "nativeFailure",
            message:
              error instanceof Error ? error.message : "Failed to read Qoder session history",
            retryable: false,
          },
        };
      }

      const snapshot = mapQoderSnapshot(
        sourceMessages,
        sourceRef.data.nativeSessionId,
        this.harnessId,
      );
      if (snapshot.turns.length === 0) {
        return {
          ok: false,
          error: {
            code: "invalidRequest",
            message: "Qoder session has no turn to roll back",
            retryable: false,
          },
        };
      }

      if (snapshot.turns.length === 1) {
        sessionId = randomUUID();
        openResumeId = undefined;
      } else {
        const retainedTurn = snapshot.turns[snapshot.turns.length - 2];
        const checkpointId =
          retainedTurn?.checkpoint?.checkpointId ?? retainedTurn?.nativeTurnRef?.nativeTurnKey;
        if (!checkpointId) {
          return {
            ok: false,
            error: {
              code: "checkpointNotFound",
              message: "Qoder rollback checkpoint is unavailable",
              retryable: false,
            },
          };
        }

        let derivedSessionId: string;
        try {
          const forked = await this.#forkSession(sourceRef.data.nativeSessionId, {
            dir: input.cwd,
            upToMessageId: checkpointId,
          });
          derivedSessionId = forked.sessionId;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const isNotFound =
            message.toLowerCase().includes("not found") ||
            message.toLowerCase().includes("cannot find");
          return {
            ok: false,
            error: {
              code: isNotFound ? "checkpointNotFound" : "nativeFailure",
              message: `Qoder native rollback fork failed: ${message}`,
              retryable: false,
            },
          };
        }

        sessionId = derivedSessionId;
        openResumeId = derivedSessionId;
      }
    } else {
      return {
        ok: false,
        error: {
          code: "unsupported",
          message: "Unsupported session kind",
          retryable: false,
        },
      };
    }

    // Desktop catalog discovery may omit cwd. Only a project-scoped inspection can
    // supply the configuration for this Session; a Host-cwd catalog is not a substitute.
    const inspection = await this.inspect({ cwd: input.cwd });
    if (inspection.status !== "ready") return { ok: false, error: inspection.error };
    const catalog = inspection.catalog;

    let session: QoderSession;
    let lease: QoderDaemonLease | undefined;
    try {
      // Each distinct launch config (including CODEXHOST_THREAD_ID) gets its own daemon.
      lease = await this.#leaseDaemon({
        environment,
        ...(pathToQoderCLIExecutable ? { pathToQoderCLIExecutable } : {}),
      });
      if (this.#closed) throw new Error("Qoder adapter is closed");
      const sessionLease = lease;
      session = new QoderSession({
        variant: this.#variant,
        sessionId,
        cwd: input.cwd,
        environment,
        ...("model" in input && input.model ? { model: input.model } : {}),
        ...(permissionModeId ? { permissionModeId } : {}),
        ...("thinkingOptionId" in input && input.thinkingOptionId
          ? { thinkingOptionId: input.thinkingOptionId }
          : {}),
        ...("contextWindowOptionId" in input && input.contextWindowOptionId
          ? { contextWindowOptionId: input.contextWindowOptionId }
          : {}),
        ...(catalog ? { catalog } : {}),
        ...(openResumeId ? { resume: openResumeId } : {}),
        queryFactory: this.#queryFactory,
        getSessionMessages: this.#getSessionMessages,
        ...(pathToQoderCLIExecutable ? { pathToQoderCLIExecutable } : {}),
        ...(sessionLease ? { daemon: sessionLease.daemon } : {}),
        onClosed: () => {
          this.#sessions.delete(session);
          void sessionLease?.release();
        },
      });
    } catch (error) {
      await lease?.release();
      return { ok: false, error: mapQoderException(error) };
    }

    this.#sessions.add(session);
    return { ok: true, value: session };
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#inspectionController.abort(new Error("Qoder adapter is closed"));
    const inspections = [...this.#inspectionTasks];
    const sessions = [...this.#sessions];
    this.#sessions.clear();
    this.#inspections.clear();
    this.#inFlightInspections.clear();
    await Promise.all([this.sessionImport.close(), ...sessions.map((s) => s.close())]);
    await this.#daemons?.close();
    await Promise.all(inspections);
  }
}
