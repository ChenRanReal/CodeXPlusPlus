import { createCodeBuddyUsageStatistics } from "./usage-statistics.js";
import { stat } from "node:fs/promises";
import type {
  HarnessAccountDirectory,
  HarnessAdapter,
  HarnessDirectoryAccount,
  HarnessInspection,
  HarnessModelCatalog,
  HarnessResult,
  HarnessSession,
  InspectHarnessInput,
  OpenSessionInput,
  ReadStoredHistoryInput,
  StoredHistory,
} from "@codexhost/harness-adapter";
import { harnessInspectionSchema, type HarnessCommandCatalog } from "@codexhost/shared-contracts";

export interface CodeBuddyAccountStoreLike {
  readonly addMode?: "login" | "apiKey";
  environment(): Record<string, string>;
  list(): Promise<readonly HarnessDirectoryAccount[]>;
  beginLogin?(executable: string, environment: NodeJS.ProcessEnv): Promise<void>;
  addApiKey?(input: { label?: string; apiKey?: string }): Promise<void>;
  select(accountId: string): Promise<void>;
  remove(accountId: string): Promise<void>;
}
import {
  CodeBuddyAcpClient,
  type CodeBuddyClient,
  type CodeBuddyClientFactory,
  type CodeBuddyInvocationFactory,
} from "./acp-client.js";
import { codeBuddyDiscoverySpec, codeBuddyInvocation } from "./command.js";
import { resolveHarnessExecutable } from "@codexhost/harness-discovery";
import {
  CODEBUDDY_RUNTIME_PROFILE,
  CodeBuddyError,
  failure,
  nativeError,
  record,
  text,
  type CodeBuddyRuntimeProfile,
} from "./common.js";
import {
  capabilitiesForProfile,
  configuration,
  normalizeStoredCodeBuddyModelRef,
} from "./configuration.js";
import { deriveCodeBuddySession } from "./derivation.js";
import {
  codeBuddyCanonicalCwd,
  readNativeHistory,
  snapshotFromHistory,
  validateNativeRef,
} from "./history.js";
import { addCodeBuddyThinkingOptions, readCodeBuddyNativeModels } from "./native-model-metadata.js";
import { CodeBuddySessionImport } from "./session-import.js";
import { CodeBuddySession, type CodeBuddyHistoryReader } from "./session.js";
import { readCodeBuddyChild } from "./subagent-history.js";
import type { HarnessSubagentCapability } from "@codexhost/harness-adapter";
import { CODEBUDDY_COMMAND_CATALOG, nativeCommandsEnabled } from "./slash-commands.js";

export interface CodeBuddyAdapterOptions {
  environment?: NodeJS.ProcessEnv;
  clientFactory?: CodeBuddyClientFactory;
  readHistory?: CodeBuddyHistoryReader;
  profile?: CodeBuddyRuntimeProfile;
  invocationFactory?: CodeBuddyInvocationFactory;
  /** Model metadata transport to use with an alternate ACP client. */
  nativeModelMetadata?: (cwd: string, signal: AbortSignal) => Promise<readonly unknown[]>;
  accountStore?: CodeBuddyAccountStoreLike | null;
  accountDirectoryIsInstalled?: () => boolean | Promise<boolean>;
}

/** Full catalog checks reuse the disposable ACP inspection for this workspace. */
interface CodeBuddyInspectionEntry {
  configuration: Promise<HarnessInspection>;
  catalog?: Promise<HarnessInspection>;
}

export class CodeBuddyAdapter implements HarnessAdapter {
  /** Uses the CLI's native system prompt append. */
  readonly supportsStartupInstructions = true;
  readonly normalizeStoredModelRef = normalizeStoredCodeBuddyModelRef;
  readonly harnessId;
  readonly commandCatalog?: HarnessCommandCatalog;
  readonly liveCommandCatalog = true;
  readonly accountDirectory?: HarnessAccountDirectory;
  readonly sessionImport: CodeBuddySessionImport;
  readonly usageStatistics: ReturnType<typeof createCodeBuddyUsageStatistics>;
  readonly subagents: HarnessSubagentCapability = {
    readSnapshot: async ({ parent, nativeSubagentId, cwd }) => {
      try {
        if (this.#closed) return failure("invalidState", "Adapter is closed", this.#profile);
        const session = [...this.#sessions].find(
          (s) => s.initialState.nativeRef?.nativeSessionId === parent.nativeSessionId,
        );
        const snapshot = await readCodeBuddyChild(
          parent,
          nativeSubagentId,
          cwd,
          session?.environment ?? this.#environment,
          session?.subagents.state(nativeSubagentId)?.status,
          this.#profile,
        );
        return { ok: true, value: snapshot };
      } catch (error) {
        return { ok: false, error: nativeError(error, this.#profile) };
      }
    },
  };
  readonly #environment: NodeJS.ProcessEnv;
  readonly #accounts: CodeBuddyAccountStoreLike | null;
  readonly #profile: CodeBuddyRuntimeProfile;
  readonly #factory: CodeBuddyClientFactory;
  readonly #invocation: CodeBuddyInvocationFactory;
  readonly #sessions = new Set<CodeBuddySession>();
  readonly #inspections = new Set<CodeBuddyClient>();
  readonly #cache = new Map<string, CodeBuddyInspectionEntry>();
  readonly #modelMetadataReads = new Set<Promise<readonly unknown[]>>();
  readonly #nativeModelMetadata: CodeBuddyAdapterOptions["nativeModelMetadata"];
  #closed = false;
  readonly #abort = new AbortController();
  readonly #derivations = new Set<Promise<unknown>>();
  constructor(readonly options: CodeBuddyAdapterOptions = {}) {
    this.#profile = options.profile ?? CODEBUDDY_RUNTIME_PROFILE;
    this.harnessId = this.#profile.harnessId;
    if (nativeCommandsEnabled(this.#profile)) {
      const commandCatalog =
        this.#profile.staticCommandCatalog ??
        (this.#profile.harnessId === CODEBUDDY_RUNTIME_PROFILE.harnessId
          ? CODEBUDDY_COMMAND_CATALOG
          : undefined);
      if (commandCatalog) this.commandCatalog = commandCatalog;
    }
    this.#environment = { ...(options.environment ?? process.env) };
    this.#accounts = options.accountStore ?? null;
    if (this.#accounts) {
      const store = this.#accounts;
      const addMode = store.addMode ?? (store.beginLogin ? "login" : "apiKey");
      this.accountDirectory = {
        addMode,
        isInstalled:
          options.accountDirectoryIsInstalled ??
          (() =>
            resolveHarnessExecutable(codeBuddyDiscoverySpec, {
              environment: this.#environment,
            }) !== undefined),
        list: () => store.list(),
        add: async (input) => {
          try {
            if (addMode === "login" && store.beginLogin) {
              const resolved = resolveHarnessExecutable(codeBuddyDiscoverySpec, {
                environment: this.#environment,
              });
              if (!resolved) {
                return failure("notInstalled", "CodeBuddy CLI is not installed", this.#profile);
              }
              await store.beginLogin(resolved.executable, this.#environment);
            } else if (store.addApiKey) {
              await store.addApiKey(input ?? {});
            } else {
              return failure("invalidRequest", "Account addition is not supported", this.#profile);
            }
            this.#cache.clear();
            return { ok: true, value: await store.list() };
          } catch (error) {
            return failure(
              "invalidRequest",
              error instanceof Error ? error.message : "CodeBuddy account add failed",
              this.#profile,
            );
          }
        },
        select: async (accountId) => {
          try {
            await store.select(accountId);
            this.#cache.clear();
            return { ok: true, value: await store.list() };
          } catch (error) {
            return failure(
              "invalidRequest",
              error instanceof Error ? error.message : "CodeBuddy account select failed",
              this.#profile,
            );
          }
        },
        remove: async (accountId) => {
          try {
            await store.remove(accountId);
            this.#cache.clear();
            return { ok: true, value: await store.list() };
          } catch (error) {
            return failure(
              "invalidRequest",
              error instanceof Error ? error.message : "CodeBuddy account remove failed",
              this.#profile,
            );
          }
        },
      };
    }
    this.sessionImport = new CodeBuddySessionImport(this.#environment, this.#profile);
    this.usageStatistics = createCodeBuddyUsageStatistics(this.#environment, this.#profile);
    this.#invocation = options.invocationFactory ?? codeBuddyInvocation;
    this.#factory =
      options.clientFactory ??
      ((clientOptions) => new CodeBuddyAcpClient(clientOptions, undefined, this.#invocation));
    this.#nativeModelMetadata =
      options.nativeModelMetadata ??
      (options.clientFactory
        ? undefined
        : (cwd, signal) =>
            readCodeBuddyNativeModels(cwd, this.#activeEnvironment(), signal, this.#invocation));
  }

  #activeEnvironment(extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    return {
      ...this.#environment,
      ...(this.#accounts ? this.#accounts.environment() : {}),
      ...extra,
    };
  }

  /** Read ACP availability or the full model catalog for the current workspace. */
  inspect(input: InspectHarnessInput = {}): Promise<HarnessInspection> {
    const cwd = input.cwd ?? process.cwd();
    if (input.refresh) this.#cache.clear();
    let entry = this.#cache.get(cwd);
    if (!entry) {
      entry = { configuration: this.#inspect(cwd) };
      this.#cache.set(cwd, entry);
    }
    if (input.purpose === "availability") return entry.configuration;
    return (entry.catalog ??= this.#inspectModelCatalog(cwd, entry.configuration));
  }

  /** Allow a product using the same ACP client to add its own selectable models. */
  protected async extendInspectionCatalog(
    catalog: HarnessModelCatalog,
  ): Promise<HarnessModelCatalog> {
    return catalog;
  }

  /** Merge registered model efforts without changing the currently selected ACP model. */
  async #inspectModelCatalog(
    cwd: string,
    configuration: Promise<HarnessInspection>,
  ): Promise<HarnessInspection> {
    const inspection = await configuration;
    if (inspection.status !== "ready" || this.#closed) return inspection;
    // Older CLIs may reject the read-only metadata request. ACP still supplies the active model.
    const reading = this.#nativeModelMetadata?.(cwd, this.#abort.signal).catch(() => []);
    if (reading) this.#modelMetadataReads.add(reading);
    try {
      const [catalog, metadata] = await Promise.all([
        this.extendInspectionCatalog(inspection.catalog),
        reading ?? [],
      ]);
      return harnessInspectionSchema.parse({
        ...inspection,
        catalog: addCodeBuddyThinkingOptions(catalog, metadata),
      });
    } finally {
      if (reading) this.#modelMetadataReads.delete(reading);
    }
  }

  async #inspect(cwd: string): Promise<HarnessInspection> {
    let client: CodeBuddyClient | undefined;
    try {
      if (this.#closed) throw new CodeBuddyError("invalidState", "Adapter is closed");
      if (!(await stat(cwd)).isDirectory())
        throw new CodeBuddyError("invalidRequest", "Working directory is not a directory");
      // Protocol-only disposable Session: no prompt, transcript or user Session is persisted.
      client = this.#factory({
        cwd,
        environment: this.#activeEnvironment(),
        ephemeral: true,
        handlers: {
          update: () => {},
          fault: () => {},
          permission: async () => ({ outcome: { outcome: "cancelled" } }),
          question: async () => ({ outcome: "cancelled" }),
        },
      });
      this.#inspections.add(client);
      await client.initialize();
      const opened = await client.open(cwd);
      const config = configuration(opened.configOptions, this.#profile);
      return harnessInspectionSchema.parse({
        status: "ready",
        catalog: config.catalog,
        permissionModes: config.permissionModes,
        capabilities: capabilitiesForProfile(this.#profile),
      });
    } catch (error) {
      const issue = nativeError(error, this.#profile);
      return {
        status: issue.code === "notInstalled" ? "notInstalled" : "unavailable",
        error: issue,
      };
    } finally {
      if (client) {
        await client.close().catch(() => {});
        this.#inspections.delete(client);
      }
    }
  }

  /** Project the native JSONL without starting ACP. */
  async readStoredHistory(input: ReadStoredHistoryInput): Promise<HarnessResult<StoredHistory>> {
    if (this.#closed) return failure("invalidState", "Adapter is closed", this.#profile);
    try {
      const history = await (this.options.readHistory ?? readNativeHistory)(
        input.cwd,
        input.nativeRef,
        this.#activeEnvironment(input.environment),
        this.#profile,
      );
      return {
        ok: true,
        value: {
          snapshot: snapshotFromHistory(history, input.nativeRef, input.cwd, this.#profile),
          capabilities: capabilitiesForProfile(this.#profile),
        },
      };
    } catch (error) {
      return { ok: false, error: nativeError(error, this.#profile) };
    }
  }

  async open(input: OpenSessionInput): Promise<HarnessResult<HarnessSession>> {
    if (this.#closed) return failure("invalidState", "Adapter is closed", this.#profile);
    if (
      input.kind === "create" &&
      input.executionPolicy === "unattended-full-access" &&
      input.permissionModeId &&
      input.permissionModeId !== "fullAccess"
    )
      return failure(
        "invalidRequest",
        "Unattended execution requires native fullAccess permissions",
        this.#profile,
      );
    let session: CodeBuddySession | undefined;
    try {
      if (!(await stat(input.cwd)).isDirectory())
        throw new CodeBuddyError("invalidRequest", "Working directory is not a directory");
      if (this.#closed)
        throw new CodeBuddyError("invalidState", "Adapter closed while opening Session");
      if (input.kind === "resume") validateNativeRef(input.nativeRef, this.#profile);
      if (input.kind === "fork" || input.kind === "rollbackLastTurn") {
        const capabilities = capabilitiesForProfile(this.#profile).history;
        if (
          (input.kind === "fork" && !capabilities.fork) ||
          (input.kind === "rollbackLastTurn" && !capabilities.rollbackLastTurn)
        )
          throw new CodeBuddyError(
            "unsupported",
            `${this.#profile.displayName} does not expose this verified history operation`,
          );
        const sourceRef = input.sourceRef;
        validateNativeRef(sourceRef, this.#profile);
        const source = [...this.#sessions].find(
          (candidate) =>
            candidate.initialState.nativeRef?.nativeSessionId === sourceRef.nativeSessionId,
        );
        const snapshot = await source?.readSnapshot();
        if (this.#closed)
          throw new CodeBuddyError("invalidState", "Adapter closed while reading source Session");
        if (snapshot && !snapshot.ok) return snapshot;
        const boundCwd = text(record(sourceRef.locator).boundCwd);
        const sourceCwd = (source?.input.cwd ?? boundCwd) || input.cwd;
        if (
          input.kind === "fork" &&
          !capabilities.forkAcrossCwd &&
          codeBuddyCanonicalCwd(sourceCwd) !== codeBuddyCanonicalCwd(input.cwd)
        )
          throw new CodeBuddyError(
            "unsupported",
            `${this.#profile.displayName} does not support cross-directory Fork`,
          );
        const derivation = deriveCodeBuddySession({
          input,
          sourceCwd,
          environment: this.#activeEnvironment(input.environment),
          factory: this.#factory,
          invocationFactory: this.#invocation,
          profile: this.#profile,
          signal: this.#abort.signal,
          ...(snapshot?.ok && snapshot.value.state ? { state: snapshot.value.state } : {}),
        });
        this.#derivations.add(derivation);
        try {
          input = await derivation;
        } finally {
          this.#derivations.delete(derivation);
        }
      }
      if (this.#closed)
        throw new CodeBuddyError("invalidState", "Adapter closed while opening Session");
      session = new CodeBuddySession(
        input,
        this.#activeEnvironment(input.environment),
        this.#factory,
        this.options.readHistory,
        () => {
          if (session) this.#sessions.delete(session);
        },
        this.#profile,
      );
      this.#sessions.add(session);
      await session.initialize();
      if (this.#closed)
        throw new CodeBuddyError("invalidState", "Adapter closed while opening Session");
      return { ok: true, value: session };
    } catch (error) {
      if (session) {
        await session.close().catch(() => {});
        this.#sessions.delete(session);
      }
      const issue =
        record(error).code === "ENOENT"
          ? new CodeBuddyError("invalidRequest", "Working directory does not exist")
          : error;
      return { ok: false, error: nativeError(issue, this.#profile) };
    }
  }

  async close() {
    this.#closed = true;
    this.#abort.abort();
    await Promise.allSettled([
      this.sessionImport.close(),
      ...this.#derivations,
      ...this.#modelMetadataReads,
    ]);
    const results = await Promise.allSettled(
      [...this.#sessions, ...this.#inspections].map((resource) => resource.close()),
    );
    this.#sessions.clear();
    this.#inspections.clear();
    this.#cache.clear();
    const errors = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (errors.length)
      throw new AggregateError(errors, `${this.#profile.displayName} process cleanup failed`);
  }
}
