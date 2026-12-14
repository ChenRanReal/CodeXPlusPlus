import path from "node:path";

import type {
  HarnessAccountDirectory,
  HarnessAdapter,
  HarnessInspection,
  HarnessResult,
  HarnessSession,
  InspectHarnessInput,
  OpenSessionInput,
  ReadStoredHistoryInput,
  StoredHistory,
} from "@codexplus/harness-adapter";
import {
  harnessIdSchema,
  harnessPermissionModeIdSchema,
  type HarnessAccountSnapshot,
} from "@codexplus/shared-contracts";

import { readTraeCreditBalance } from "./account-credits.js";
import { readTraePersonalSession } from "./account-auth.js";
import { readTraeEntitlementCredits } from "./account-entitlements.js";
import type { TraeAccountStore } from "./accounts.js";
import { adoptedTraeHome } from "./accounts.js";
import {
  resolveTraeExecutable,
  traeCliCompatible,
  traePersonalLoginCommand,
  TRAE_MINIMUM_VERSION,
} from "./command.js";
import type { TraeDailyCheckin } from "./daily-checkin.js";
import {
  traeAvailabilityCapabilities,
  traeCapabilities,
  traeCatalog,
  traeModes,
} from "./models.js";
import { readTraeRolloutTurns } from "./rollout-outcomes.js";
import { readTraeStoredHistory } from "./stored-history.js";
import { rejected, TraeSession, TraeSessionError, traeError } from "./session.js";
import {
  TraeTransport,
  traeSignedIn,
  traeVersion,
  type TraeTransportOptions,
} from "./transport.js";

export interface TraeAdapterOptions {
  command?: string;
  environment?: NodeJS.ProcessEnv;
  accountStore?: TraeAccountStore | null;
  dailyCheckin?: TraeDailyCheckin;
}

export interface TraeAdapterDependencies {
  createTransport?(options: TraeTransportOptions): TraeTransport;
  resolveExecutable?(): string;
  version?(command: string, environment: NodeJS.ProcessEnv): Promise<string>;
  signedIn?(command: string, environment: NodeJS.ProcessEnv): Promise<boolean>;
}

export class TraeAdapter implements HarnessAdapter {
  readonly harnessId = harnessIdSchema.parse("trae-cli");
  readonly accountDirectory?: HarnessAccountDirectory;
  readonly #accounts: TraeAccountStore | null;
  readonly #accountProbeLifetime = new AbortController();
  readonly #sessions = new Set<TraeSession>();
  #closed = false;

  constructor(
    readonly options: TraeAdapterOptions = {},
    readonly dependencies: TraeAdapterDependencies = {},
  ) {
    this.#accounts = options.accountStore ?? null;
    if (this.#accounts) {
      const store = this.#accounts;
      const checkin = options.dailyCheckin;
      const list = async () => {
        const accounts = await store.list();
        if (!checkin) return accounts;
        const homes = new Map(store.checkinAccounts().map(({ id, home }) => [id, home]));
        return Promise.all(
          accounts.map(async (account) => {
            const home = homes.get(account.id);
            const userId = home && (await readTraePersonalSession(home))?.userId;
            return home && userId
              ? {
                  ...account,
                  dailyCheckin: await checkin.refreshState({ id: account.id, home }, userId),
                }
              : account;
          }),
        );
      };
      this.accountDirectory = {
        addMode: "login",
        isInstalled: () => {
          try {
            this.#resolveExecutable(this.#environment());
            return true;
          } catch {
            return false;
          }
        },
        list,
        ...(checkin
          ? {
              setDailyCheckin: async (accountId: string, enabled: boolean) => {
                try {
                  return (await checkin.setEnabled(accountId, enabled))
                    ? { ok: true as const, value: await list() }
                    : rejected(
                        "invalidRequest",
                        "TRAE CN personal sign-in is required for daily check-in",
                      );
                } catch (error) {
                  return { ok: false as const, error: traeError(error) };
                }
              },
              claimDailyCheckin: async (accountId: string) => {
                const account = store.checkinAccounts().find((entry) => entry.id === accountId);
                try {
                  return account && (await checkin.claimNow(account))
                    ? { ok: true as const, value: await list() }
                    : rejected(
                        "invalidRequest",
                        "TRAE CN personal sign-in is required for daily check-in",
                      );
                } catch (error) {
                  return { ok: false as const, error: traeError(error) };
                }
              },
            }
          : {}),
        add: async () => {
          const env = this.#environment();
          let command: string;
          try {
            command = this.#resolveExecutable(env);
          } catch {
            return rejected("notInstalled", "TRAE CLI is not installed");
          }
          try {
            await store.beginLogin(command, env);
            return { ok: true, value: await store.list() };
          } catch (error) {
            return { ok: false, error: traeError(error) };
          }
        },
        select: async (accountId: string) => {
          try {
            await store.select(accountId);
            return { ok: true, value: await store.list() };
          } catch (error) {
            return rejected(
              "invalidRequest",
              error instanceof Error ? error.message : "TRAE account selection failed",
            );
          }
        },
        remove: async (accountId: string) => {
          try {
            await store.remove(accountId);
            checkin?.disable(accountId);
            return { ok: true, value: await store.list() };
          } catch (error) {
            return rejected(
              "invalidRequest",
              error instanceof Error ? error.message : "TRAE account removal failed",
            );
          }
        },
      };
    }
  }

  /** Read only the selected TRAE profile's personal credits without opening an ACP session. */
  async inspectAccount(): Promise<HarnessAccountSnapshot | null> {
    if (this.#closed) return null;
    try {
      const account = this.#accounts?.currentAccount();
      if (this.#accounts && !account) return null;
      const environment = {
        ...(this.options.environment ?? process.env),
        ...(account ? { TRAE_HOME: account.home } : {}),
      };
      const signal = AbortSignal.any([
        this.#accountProbeLifetime.signal,
        AbortSignal.timeout(10_500),
      ]);
      const home = environment.TRAE_HOME;
      const entitlements = home ? await readTraeEntitlementCredits(home, signal) : undefined;
      if (this.#closed) return null;
      const creditBalance =
        entitlements ??
        (await readTraeCreditBalance(this.#resolveExecutable(environment), environment, signal));
      if (this.#closed || !creditBalance) return null;
      return {
        creditBalance,
        ...(account ? { directoryAccountId: account.id } : {}),
      };
    } catch {
      return null;
    }
  }

  async inspect(input: InspectHarnessInput = {}): Promise<HarnessInspection> {
    if (this.#closed) {
      return {
        status: "unavailable",
        error: { code: "invalidState", message: "TRAE adapter is closed", retryable: false },
      };
    }
    const environment = this.#environment();
    let command: string;
    try {
      command = this.#resolveExecutable(environment);
    } catch {
      return {
        status: "notInstalled",
        error: { code: "notInstalled", message: "TRAE CLI is not installed", retryable: false },
      };
    }
    let version: string;
    try {
      version = await (this.dependencies.version ?? traeVersion)(command, environment);
    } catch (error) {
      return { status: "unavailable", error: traeError(error) };
    }
    if (!traeCliCompatible(version)) {
      return {
        status: "unavailable",
        error: {
          code: "unavailable",
          message: `TRAE CLI ${TRAE_MINIMUM_VERSION} or later is required; found ${version}`,
          retryable: false,
        },
      };
    }
    const signedIn = await (this.dependencies.signedIn ?? traeSignedIn)(command, environment);
    if (!signedIn) {
      return {
        status: "unavailable",
        error: {
          code: "authenticationRequired",
          message: `Sign in with a personal account: ${traePersonalLoginCommand()}`,
          retryable: false,
        },
      };
    }
    if (input.purpose === "availability") {
      return {
        status: "ready",
        catalog: { models: [], thinkingOptions: [] },
        capabilities: traeAvailabilityCapabilities(),
      };
    }
    const transport = this.#transport(path.resolve(input.cwd ?? process.cwd()));
    try {
      const info = await transport.open();
      const modes = traeModes(info);
      return {
        status: "ready",
        catalog: traeCatalog(info),
        capabilities: traeCapabilities(info),
        ...(modes ? { permissionModes: modes } : {}),
      };
    } catch (error) {
      const failure = traeError(error);
      return {
        status: failure.code === "notInstalled" ? "notInstalled" : "unavailable",
        error: failure,
      };
    } finally {
      await transport.close();
    }
  }

  /** Reuse a projection whose rollout file has not changed, without starting ACP. */
  readStoredHistory(input: ReadStoredHistoryInput): Promise<HarnessResult<StoredHistory>> {
    return readTraeStoredHistory(input);
  }

  /** Opens a native ACP session and restores terminal history for resumed Threads. */
  async open(input: OpenSessionInput): Promise<HarnessResult<HarnessSession>> {
    if (this.#closed) return rejected("invalidState", "TRAE adapter is closed");
    if (input.kind === "fork" || input.kind === "rollbackLastTurn") {
      return rejected("unsupported", "TRAE CLI fork and rollback are not used");
    }
    if ("thinkingOptionId" in input && input.thinkingOptionId) {
      return rejected("unsupported", "TRAE CLI does not advertise a Thinking selector");
    }
    if (input.kind === "resume" && input.nativeRef.harnessId !== this.harnessId) {
      return rejected("invalidRequest", "Session belongs to another Harness");
    }
    if (
      input.kind === "create" &&
      input.executionPolicy === "unattended-full-access" &&
      input.permissionModeId !== undefined &&
      input.permissionModeId !== "bypass_permissions"
    ) {
      return rejected("invalidRequest", "unattended-full-access requires TRAE bypass_permissions");
    }
    const transport = this.#transport(path.resolve(input.cwd), input.environment);
    let session: TraeSession | undefined;
    try {
      const info = await transport.open(
        input.kind === "resume" ? input.nativeRef.nativeSessionId : undefined,
      );
      const environment = transport.options.environment ?? process.env;
      const rolloutTurns =
        input.kind === "resume" && transport.replay.length > 0
          ? await readTraeRolloutTurns(
              environment.TRAE_HOME ?? adoptedTraeHome(environment),
              transport.sessionId,
            ).catch(() => undefined)
          : undefined;
      const opened = new TraeSession(
        transport,
        info,
        () => {
          this.#sessions.delete(opened);
        },
        rolloutTurns,
        input.kind === "resume" ? input.knownTurnRefs : undefined,
      );
      session = opened;
      if (input.kind === "resume" && input.knownTurnRefs?.length) {
        const snapshot = await opened.readSnapshot();
        if (!snapshot.ok) return snapshot;
        const known = new Set(snapshot.value.turns.map((turn) => turn.nativeTurnRef.nativeTurnKey));
        if (
          input.knownTurnRefs.some(
            (ref) =>
              ref.harnessId !== this.harnessId ||
              ref.nativeSessionId !== transport.sessionId ||
              !known.has(ref.nativeTurnKey),
          )
        ) {
          throw new Error("Saved TRAE turn identity no longer exists in native history");
        }
      }
      if (input.model) {
        const selected = await opened.execute({ type: "model.select", model: input.model });
        if (!selected.ok) throw new TraeSessionError(selected.error.code, selected.error.message);
      }
      const permissionModeId =
        input.permissionModeId ??
        (input.kind === "create" && input.executionPolicy === "unattended-full-access"
          ? harnessPermissionModeIdSchema.parse("bypass_permissions")
          : undefined);
      if (permissionModeId) {
        const selected = await opened.execute({ type: "permissionMode.select", permissionModeId });
        if (!selected.ok) throw new TraeSessionError(selected.error.code, selected.error.message);
      }
      this.#sessions.add(opened);
      return { ok: true, value: opened };
    } catch (error) {
      if (session) await session.close();
      else await transport.close();
      return { ok: false, error: traeError(error) };
    }
  }

  async close(): Promise<void> {
    this.options.dailyCheckin?.close();
    if (this.#closed) return;
    this.#closed = true;
    this.#accountProbeLifetime.abort();
    await Promise.allSettled([...this.#sessions].map((session) => session.close()));
  }

  /** Resolve the same TRAE executable for native account inspection and ACP sessions. */
  #resolveExecutable(environment: NodeJS.ProcessEnv): string {
    return (
      this.dependencies.resolveExecutable?.() ??
      resolveTraeExecutable({
        ...(this.options.command ? { command: this.options.command } : {}),
        environment,
      })
    );
  }

  #environment(extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    return {
      ...(this.options.environment ?? process.env),
      ...extra,
      ...(this.#accounts ? this.#accounts.environment() : {}),
    };
  }

  #transport(cwd: string, environment?: NodeJS.ProcessEnv): TraeTransport {
    const options: TraeTransportOptions = {
      cwd,
      environment: this.#environment(environment),
      ...(this.options.command ? { command: this.options.command } : {}),
    };
    return this.dependencies.createTransport?.(options) ?? new TraeTransport(options);
  }
}
