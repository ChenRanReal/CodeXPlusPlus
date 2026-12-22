import type { HarnessAdapter } from "@codexplus/harness-adapter";
import {
  HarnessPreferenceConflict,
  type HarnessLaunchSettingsStore,
  type HarnessPreferencesStore,
} from "@codexplus/harness-plugin-files";
import type { ExternalHarnessId, JsonRpcRequest, JsonValue } from "@codexplus/protocol-core";
import {
  APP_LOGIN_METHOD,
  CONSOLE_OPEN_METHOD,
  HOST_RESTART_METHOD,
  WEB_OPEN_METHOD,
  appLoginRequestSchema,
  CREDENTIAL_IMPORTS_METHOD,
  credentialImportsParamsSchema,
  HARNESS_DISPLAY_CAPABILITIES_METHOD,
  HARNESS_DISPLAY_GET_METHOD,
  HARNESS_DISPLAY_SET_METHOD,
  HARNESS_INSTALLATION_METHOD,
  HARNESS_INSTALLATION_START_METHOD,
  HARNESS_INSTALLATION_STATUS_METHOD,
  HARNESS_LAUNCH_SETTINGS_GET_METHOD,
  HARNESS_LAUNCH_SETTINGS_SET_METHOD,
  HARNESS_PREFERENCES_GET_METHOD,
  HARNESS_PREFERENCES_PATCH_METHOD,
  harnessAccountInspectParamsSchema,
  harnessAccountInspectResultSchema,
  harnessAccountListParamsSchema,
  harnessAccountListResultSchema,
  harnessAccountSourceListParamsSchema,
  HARNESS_ACCOUNT_DIRECTORY_ADD_METHOD,
  HARNESS_ACCOUNT_DIRECTORY_LIST_METHOD,
  HARNESS_ACCOUNT_DIRECTORY_REMOVE_METHOD,
  HARNESS_ACCOUNT_DAILY_CHECKIN_METHOD,
  HARNESS_ACCOUNT_DIRECTORY_SELECT_METHOD,
  harnessAccountDirectoryListParamsSchema,
  harnessAccountDirectoryListResultSchema,
  harnessAccountDirectoryMutationParamsSchema,
  harnessDailyCheckinParamsSchema,
  harnessDisplayGetSchema,
  harnessDisplaySetSchema,
  harnessLaunchSettingsGetSchema,
  harnessLaunchSettingsSetSchema,
  harnessPluginListParamsSchema,
  harnessPluginListResultSchema,
  harnessPreferenceGetSchema,
  harnessPreferencePatchSchema,
  IDLE_RELEASE_SETTINGS_METHOD,
  idleReleaseSettingsSchema,
  isHostExtensionManagementMethod,
  jsonValueSchema,
  LOADED_SESSIONS_METHOD,
  RELEASE_ANNOUNCEMENT_GET_METHOD,
  RELEASE_ANNOUNCEMENT_ACKNOWLEDGE_METHOD,
  USAGE_STATISTICS_METHOD,
  usageStatisticsParamsSchema,
  isHostScheduleMethod,
  isWorkflowMethod,
  TASK_BOARD_METHOD,
  WORKFLOWS_LIST_METHOD,
  WORKFLOW_TEMPLATE_SAVE_METHOD,
  WORKFLOW_TEMPLATE_DELETE_METHOD,
  WORKFLOW_RUN_START_METHOD,
  WORKFLOW_RUN_ACTION_METHOD,
  workflowTemplateDraftSchema,
  workflowTemplateIdParamsSchema,
  workflowRunStartParamsSchema,
  workflowRunActionParamsSchema,
  workflowSnapshotSchema,
  workflowRunSchema,
  HOST_SCHEDULES_DELETE_METHOD,
  HOST_SCHEDULES_LIST_METHOD,
  HOST_SCHEDULES_RUN_METHOD,
  HOST_SCHEDULES_SAVE_METHOD,
  hostScheduleDraftSchema,
  hostScheduleIdSchema,
  hostScheduleListSchema,
  type HarnessModelCatalog,
  type HarnessAccountInspectResult,
  type HarnessPluginDescriptor,
  type HarnessPreferenceSnapshot,
  type LoadedSession,
} from "@codexplus/shared-contracts";

import { storedPreferenceModelMigration } from "./stored-harness-preferences.js";
import type { HostAppLogin } from "./app-login.js";
import { handleCredentialImports } from "./credential-imports.js";
import type { HostExtensionManager } from "./host-extension-manager.js";
import type { HostSchedules } from "./host-schedules.js";
import type { DelegationWorkflowApi } from "./delegation-workflow-runner.js";
import { handleHostExtensionRequest } from "./host-extension-requests.js";
import { errorMessage, rpcEnvelope, rpcError } from "./desktop-rpc.js";
import { listedHarnessAccounts, listHarnessAccountSources } from "./harness-accounts.js";
import type { HarnessDisplaySettingsStore } from "./harness-display-settings.js";
import { handleHarnessInstallation, HarnessInstallationError } from "./harness-installation.js";
import { HarnessInstallationTasks } from "./harness-installation-tasks.js";
import {
  handleModelPriceOverridesRequest,
  isModelPriceOverridesMethod,
  ModelPriceOverridesError,
} from "./model-price-overrides-file.js";
import type { ModelPriceCatalog } from "./model-prices.js";
import { isSessionImportRequest } from "./session-import-requests.js";
import {
  handleReleaseAnnouncementRequest,
  type HostReleaseAnnouncement,
} from "./release-announcement.js";
import type { UsageStatistics } from "./usage-statistics.js";

/** The Host state and handlers that Host-level Desktop control requests act on. */
export interface DesktopControlRequestHost {
  writeJson(value: JsonValue): Promise<void>;
  /** Detaches `run` so it answers `request`, keeping the Host's failure fallback. */
  dispatchReply(request: JsonRpcRequest, run: () => Promise<void>, threadId?: string): void;
  waitForPlugins(): Promise<void>;
  diagnose(error: unknown): void;
  readonly environment: NodeJS.ProcessEnv;
  readonly hostExtensions: HostExtensionManager | undefined;
  readonly preferences: HarnessPreferencesStore;
  inspectCodexModels(): Promise<HarnessModelCatalog | undefined>;
  readonly displaySettings: HarnessDisplaySettingsStore;
  readonly launchSettings: HarnessLaunchSettingsStore;
  readonly modelPrices: ModelPriceCatalog;
  readonly usageStatistics: UsageStatistics | undefined;
  readonly externalAdapters: ReadonlyMap<ExternalHarnessId, HarnessAdapter>;
  /** Default targets for unscoped discovery and account operations. */
  discoverableAdapters(): ReadonlyMap<ExternalHarnessId, HarnessAdapter>;
  discoverablePluginDescriptors(): readonly HarnessPluginDescriptor[];
  pluginDescriptors(): readonly HarnessPluginDescriptor[];
  listLoadedSessions(): LoadedSession[];
  applyHarnessPreferences(snapshot: HarnessPreferenceSnapshot): void;
  attachUsageStatistics(): void;
  inspectHarnessAccount(
    adapter: HarnessAdapter,
    refresh?: boolean,
  ): Promise<HarnessAccountInspectResult>;
  readonly releaseAnnouncement: HostReleaseAnnouncement | undefined;
  handleUpdateRequest(request: JsonRpcRequest): Promise<void>;
  handleConsoleOpen(request: JsonRpcRequest): Promise<void>;
  handleWebOpen(request: JsonRpcRequest): Promise<void>;
  handleHostRestart(request: JsonRpcRequest): Promise<void>;
  readonly appLogin: HostAppLogin | undefined;
  handleCodexAccountRequest(request: JsonRpcRequest): Promise<void>;
  inspectHarness(request: JsonRpcRequest): Promise<void>;
  openHarnessWebUi(request: JsonRpcRequest): Promise<void>;
  handleSessionImport(request: JsonRpcRequest): Promise<void>;
  notifyHarnessInspectionChanged?(harnessId: string): void;
  hostSchedules?: HostSchedules;
  delegationWorkflows?: DelegationWorkflowApi;
}

/**
 * Host-level Desktop requests that are not about one Thread: Harness preferences, display and
 * launch settings, accounts, installation, plugin list, usage statistics, updates and announcements.
 */
export class DesktopControlRequests {
  readonly #host: DesktopControlRequestHost;
  readonly #installationTasks: HarnessInstallationTasks;
  readonly #observedCurrentAccounts = new Map<string, string | null>();

  constructor(host: DesktopControlRequestHost, installationTasks = new HarnessInstallationTasks()) {
    this.#host = host;
    this.#installationTasks = installationTasks;
  }

  /** Returns false when `request` is not a control request, leaving it to Thread routing. */
  async handle(request: JsonRpcRequest): Promise<boolean> {
    const method = request.method;
    if (isHostExtensionManagementMethod(method)) {
      this.#host.dispatchReply(request, async () => {
        const reply = await handleHostExtensionRequest(
          this.#host.hostExtensions,
          method,
          request.params,
        );
        await this.#host.writeJson(rpcEnvelope(request, reply));
      });
      return true;
    }
    if (
      request.method === HARNESS_PREFERENCES_GET_METHOD ||
      request.method === HARNESS_PREFERENCES_PATCH_METHOD
    ) {
      this.#host.dispatchReply(request, async () => {
        try {
          const migrateModels = storedPreferenceModelMigration({
            adapters: this.#host.externalAdapters,
            loadAdapters: () => this.#host.waitForPlugins(),
            inspectCodex: () => this.#host.inspectCodexModels(),
          });
          const result =
            request.method === HARNESS_PREFERENCES_GET_METHOD
              ? await this.#host.preferences.get(
                  harnessPreferenceGetSchema.parse(request.params ?? {}).scope,
                  migrateModels,
                )
              : await this.#host.preferences.patch(
                  harnessPreferencePatchSchema.parse(request.params ?? {}),
                  migrateModels,
                );
          this.#host.applyHarnessPreferences(result);
          await this.#host.writeJson(
            rpcEnvelope(request, { result: jsonValueSchema.parse(result) }),
          );
        } catch (error) {
          await this.#host.writeJson(
            rpcError(
              request,
              error instanceof HarnessPreferenceConflict ? -32091 : -32602,
              errorMessage(error),
            ),
          );
        }
      });
      return true;
    }
    if (request.method === HARNESS_DISPLAY_CAPABILITIES_METHOD) {
      await this.#host.writeJson(
        rpcEnvelope(request, { result: { events: this.#host.displaySettings.eventsAvailable } }),
      );
      return true;
    }
    if (
      request.method === HARNESS_DISPLAY_GET_METHOD ||
      request.method === HARNESS_DISPLAY_SET_METHOD
    ) {
      const parsed = (
        request.method === HARNESS_DISPLAY_SET_METHOD
          ? harnessDisplaySetSchema
          : harnessDisplayGetSchema
      ).safeParse(request.params ?? {});
      if (!parsed.success) {
        await this.#host.writeJson(rpcError(request, -32602, "Invalid Harness display settings"));
        return true;
      }
      try {
        const store = this.#host.displaySettings;
        const result =
          request.method === HARNESS_DISPLAY_SET_METHOD
            ? await store.set(harnessDisplaySetSchema.parse(parsed.data))
            : await store.get();
        await this.#host.writeJson(rpcEnvelope(request, { result: jsonValueSchema.parse(result) }));
      } catch {
        await this.#host.writeJson(
          rpcError(request, -32000, "Could not save or read Harness display settings"),
        );
      }
      return true;
    }
    if (request.method === USAGE_STATISTICS_METHOD) {
      const parsed = usageStatisticsParamsSchema.safeParse(request.params ?? {});
      const statistics = this.#host.usageStatistics;
      if (!parsed.success || !statistics) {
        await this.#host.writeJson(
          parsed.success
            ? rpcError(request, -32000, "Usage statistics are unavailable on this Host")
            : rpcError(request, -32602, "Invalid usage statistics request"),
        );
        return true;
      }
      try {
        await this.#host.waitForPlugins();
        this.#host.attachUsageStatistics();
        const result = await statistics.get(parsed.data);
        await this.#host.writeJson(rpcEnvelope(request, { result: jsonValueSchema.parse(result) }));
      } catch (error) {
        this.#host.diagnose(error);
        await this.#host.writeJson(rpcError(request, -32000, errorMessage(error)));
      }
      return true;
    }
    if (isModelPriceOverridesMethod(request.method)) {
      try {
        const result = await handleModelPriceOverridesRequest(
          this.#host.modelPrices,
          request.method,
          request.params,
        );
        await this.#host.writeJson(rpcEnvelope(request, { result: jsonValueSchema.parse(result) }));
      } catch (error) {
        if (!(error instanceof ModelPriceOverridesError)) this.#host.diagnose(error);
        await this.#host.writeJson(rpcError(request, -32000, errorMessage(error)));
      }
      return true;
    }
    if (request.method === LOADED_SESSIONS_METHOD) {
      await this.#host.writeJson(rpcEnvelope(request, { result: this.#host.listLoadedSessions() }));
      return true;
    }
    if (request.method === IDLE_RELEASE_SETTINGS_METHOD) {
      const parsed = idleReleaseSettingsSchema.safeParse(request.params);
      if (!parsed.success) {
        await this.#host.writeJson(rpcError(request, -32602, "Invalid idle release settings"));
      } else {
        try {
          const saved = await this.#host.preferences.patch({
            scope: "external",
            operations: [{ kind: "idleRelease", value: parsed.data }],
          });
          this.#host.applyHarnessPreferences(saved);
          await this.#host.writeJson(rpcEnvelope(request, { result: parsed.data }));
        } catch (error) {
          await this.#host.writeJson(rpcError(request, -32000, errorMessage(error)));
        }
      }
      return true;
    }
    if (
      request.method === "codexplus/update/check" ||
      request.method === "codexplus/update/start" ||
      request.method === "codexplus/update/status"
    ) {
      this.#host.dispatchReply(request, () => this.#host.handleUpdateRequest(request));
      return true;
    }
    if (
      method === RELEASE_ANNOUNCEMENT_GET_METHOD ||
      method === RELEASE_ANNOUNCEMENT_ACKNOWLEDGE_METHOD
    ) {
      this.#host.dispatchReply(request, async () => {
        await this.#host.writeJson(
          await handleReleaseAnnouncementRequest(this.#host.releaseAnnouncement, request),
        );
      });
      return true;
    }
    if (request.method === WEB_OPEN_METHOD) {
      this.#host.dispatchReply(request, () => this.#host.handleWebOpen(request));
      return true;
    }
    if (request.method === CONSOLE_OPEN_METHOD) {
      this.#host.dispatchReply(request, () => this.#host.handleConsoleOpen(request));
      return true;
    }
    if (request.method === HOST_RESTART_METHOD) {
      this.#host.dispatchReply(request, () => this.#host.handleHostRestart(request));
      return true;
    }
    if (request.method === APP_LOGIN_METHOD) {
      this.#host.dispatchReply(request, async () => {
        const parsed = appLoginRequestSchema.safeParse(request.params ?? {});
        if (!parsed.success) {
          await this.#host.writeJson(rpcError(request, -32602, "Invalid login startup request"));
          return;
        }
        const appLogin = this.#host.appLogin;
        if (!appLogin) {
          await this.#host.writeJson(
            rpcEnvelope(request, {
              result: jsonValueSchema.parse({
                status: "unavailable",
                reason: "Login startup requires a local Launcher-managed Host",
                officialCodexLogin: false,
              }),
            }),
          );
          return;
        }
        try {
          const result =
            parsed.data.action === "set"
              ? await appLogin.setEnabled(parsed.data.enabled)
              : await appLogin.read();
          await this.#host.writeJson(
            rpcEnvelope(request, { result: jsonValueSchema.parse(result) }),
          );
        } catch (error) {
          await this.#host.writeJson(rpcError(request, -32092, errorMessage(error).slice(0, 2048)));
        }
      });
      return true;
    }
    if (
      request.method === "codexplus/account/usage/inspect" ||
      request.method === "codexplus/account/list" ||
      request.method === "codexplus/account/refresh"
    ) {
      this.#host.dispatchReply(request, () => this.#host.handleCodexAccountRequest(request));
      return true;
    }
    if (request.method === CREDENTIAL_IMPORTS_METHOD) {
      this.#host.dispatchReply(request, async () => {
        if (!credentialImportsParamsSchema.safeParse(request.params).success) {
          await this.#host.writeJson(
            rpcError(request, -32602, "Invalid credential import request"),
          );
          return;
        }
        await this.#host.waitForPlugins();
        try {
          const result = await handleCredentialImports(
            request.params,
            this.#host.externalAdapters.values(),
            this.#host.environment,
          );
          await this.#host.writeJson(
            rpcEnvelope(request, { result: jsonValueSchema.parse(result) }),
          );
        } catch {
          // Credential/native SDK exceptions can include sensitive input. Never forward them.
          await this.#host.writeJson(
            rpcError(
              request,
              -32077,
              "Credential operation failed. Check the source login, choose an unused Provider name, and verify Pi configuration access.",
            ),
          );
        }
      });
      return true;
    }
    if (request.method === "codexplus/harness/accounts/sources") {
      this.#host.dispatchReply(request, async () => {
        if (!harnessAccountSourceListParamsSchema.safeParse(request.params).success) {
          await this.#host.writeJson(
            rpcError(request, -32602, "Invalid Harness account source list params"),
          );
          return;
        }
        await this.#host.waitForPlugins();
        const result = listHarnessAccountSources(
          this.#host.discoverableAdapters().values(),
          this.#host.pluginDescriptors(),
        );
        await this.#host.writeJson(rpcEnvelope(request, { result: jsonValueSchema.parse(result) }));
      });
      return true;
    }
    if (request.method === "codexplus/harness/accounts/inspect") {
      this.#host.dispatchReply(request, async () => {
        const params = harnessAccountInspectParamsSchema.safeParse(request.params);
        if (!params.success) {
          await this.#host.writeJson(
            rpcError(request, -32602, "Invalid Harness account inspection params"),
          );
          return;
        }
        await this.#host.waitForPlugins();
        const adapter = this.#host.externalAdapters.get(params.data.harnessId);
        if (!adapter) {
          await this.#host.writeJson(
            rpcError(request, -32077, `Harness '${params.data.harnessId}' is unavailable`),
          );
          return;
        }
        const result = harnessAccountInspectResultSchema.parse(
          await this.#host.inspectHarnessAccount(adapter, params.data.refresh === true),
        );
        await this.#host.writeJson(rpcEnvelope(request, { result: jsonValueSchema.parse(result) }));
      });
      return true;
    }
    if (request.method === "codexplus/harness/accounts/list") {
      this.#host.dispatchReply(request, async () => {
        const params = harnessAccountListParamsSchema.safeParse(request.params);
        if (!params.success) {
          await this.#host.writeJson(
            rpcError(request, -32602, "Invalid Harness account list params"),
          );
          return;
        }
        await this.#host.waitForPlugins();
        const inspections = await Promise.all(
          [...this.#host.discoverableAdapters().values()].map((adapter) =>
            this.#host.inspectHarnessAccount(adapter, params.data.refresh === true),
          ),
        );
        const result = harnessAccountListResultSchema.parse({
          accounts: inspections.flatMap((inspection) => listedHarnessAccounts(inspection)),
        });
        await this.#host.writeJson(rpcEnvelope(request, { result: jsonValueSchema.parse(result) }));
      });
      return true;
    }
    if (
      request.method === HARNESS_ACCOUNT_DIRECTORY_LIST_METHOD ||
      request.method === HARNESS_ACCOUNT_DIRECTORY_ADD_METHOD ||
      request.method === HARNESS_ACCOUNT_DIRECTORY_SELECT_METHOD ||
      request.method === HARNESS_ACCOUNT_DIRECTORY_REMOVE_METHOD ||
      request.method === HARNESS_ACCOUNT_DAILY_CHECKIN_METHOD
    ) {
      this.#host.dispatchReply(request, () => this.#accountDirectory(request));
      return true;
    }
    if (request.method === "codexplus/harness/inspect") {
      this.#host.dispatchReply(request, () => this.#host.inspectHarness(request));
      return true;
    }
    if (
      request.method === HARNESS_INSTALLATION_METHOD ||
      request.method === HARNESS_INSTALLATION_START_METHOD ||
      request.method === HARNESS_INSTALLATION_STATUS_METHOD
    ) {
      this.#host.dispatchReply(request, async () => {
        try {
          if (request.method !== HARNESS_INSTALLATION_STATUS_METHOD)
            await this.#host.waitForPlugins();
          const result =
            request.method === HARNESS_INSTALLATION_START_METHOD
              ? this.#installationTasks.start(request.params, this.#host.externalAdapters)
              : request.method === HARNESS_INSTALLATION_STATUS_METHOD
                ? this.#installationTasks.status(request.params)
                : await handleHarnessInstallation(request.params, this.#host.externalAdapters);
          await this.#host.writeJson(
            rpcEnvelope(request, { result: jsonValueSchema.parse(result) }),
          );
        } catch (error) {
          await this.#host.writeJson(
            rpcError(
              request,
              error instanceof HarnessInstallationError ? error.code : -32077,
              error instanceof HarnessInstallationError
                ? error.message
                : "Harness version management failed",
            ),
          );
        }
      });
      return true;
    }
    if (request.method === "codexplus/harness/web-ui/open") {
      this.#host.dispatchReply(request, () => this.#host.openHarnessWebUi(request));
      return true;
    }
    if (
      request.method === HARNESS_LAUNCH_SETTINGS_GET_METHOD ||
      request.method === HARNESS_LAUNCH_SETTINGS_SET_METHOD
    ) {
      this.#host.dispatchReply(request, async () => {
        const schema =
          request.method === HARNESS_LAUNCH_SETTINGS_SET_METHOD
            ? harnessLaunchSettingsSetSchema
            : harnessLaunchSettingsGetSchema;
        const params = schema.safeParse(request.params);
        if (!params.success) {
          await this.#host.writeJson(rpcError(request, -32602, "Invalid Harness launch settings"));
          return;
        }
        await this.#host.waitForPlugins();
        if (
          !this.#host
            .pluginDescriptors()
            .some((plugin) => plugin.id === params.data.harnessId && plugin.launchCommand)
        ) {
          await this.#host.writeJson(
            rpcError(request, -32602, "Harness launch settings are unavailable"),
          );
          return;
        }
        try {
          const result =
            request.method === HARNESS_LAUNCH_SETTINGS_SET_METHOD
              ? await this.#host.launchSettings.set(
                  params.data.harnessId,
                  harnessLaunchSettingsSetSchema.parse(request.params).path,
                )
              : await this.#host.launchSettings.get(params.data.harnessId);
          await this.#host.writeJson(
            rpcEnvelope(request, { result: jsonValueSchema.parse(result) }),
          );
        } catch {
          await this.#host.writeJson(
            rpcError(
              request,
              -32602,
              "Could not read or save launch settings. Use an existing absolute installation directory on this Host, without arguments, and check configuration permissions.",
            ),
          );
        }
      });
      return true;
    }
    if (isHostScheduleMethod(request.method)) {
      this.#host.dispatchReply(request, () => this.#handleHostSchedule(request));
      return true;
    }
    if (request.method === TASK_BOARD_METHOD) {
      this.#host.dispatchReply(request, async () => {
        try {
          const board = this.#host.delegationWorkflows?.taskBoard;
          if (!board) throw new Error("Task board is unavailable on this Host");
          const result = jsonValueSchema.parse(await board.request(request.params));
          await this.#host.writeJson(rpcEnvelope(request, { result }));
        } catch (error) {
          await this.#host.writeJson(rpcError(request, -32000, errorMessage(error)));
        }
      });
      return true;
    }
    if (isWorkflowMethod(request.method)) {
      this.#host.dispatchReply(request, () => this.#handleWorkflow(request));
      return true;
    }
    if (request.method === "codexplus/harness/plugins/list") {
      this.#host.dispatchReply(request, async () => {
        const params = harnessPluginListParamsSchema.safeParse(request.params);
        if (!params.success) {
          await this.#host.writeJson(
            rpcError(request, -32602, "Invalid Harness plugin list params"),
          );
          return;
        }
        await this.#host.waitForPlugins();
        const descriptors = this.#host.pluginDescriptors();
        const result = harnessPluginListResultSchema.parse({
          plugins: params.data.includeSupersession
            ? descriptors
            : this.#host.discoverablePluginDescriptors(),
        });
        await this.#host.writeJson(rpcEnvelope(request, { result: jsonValueSchema.parse(result) }));
      });
      return true;
    }
    if (isSessionImportRequest(request.method)) {
      this.#host.dispatchReply(request, () => this.#host.handleSessionImport(request));
      return true;
    }
    return false;
  }

  async #accountDirectory(request: JsonRpcRequest): Promise<void> {
    const listing = request.method === HARNESS_ACCOUNT_DIRECTORY_LIST_METHOD;
    const params = (
      listing
        ? harnessAccountDirectoryListParamsSchema
        : request.method === HARNESS_ACCOUNT_DAILY_CHECKIN_METHOD
          ? harnessDailyCheckinParamsSchema
          : harnessAccountDirectoryMutationParamsSchema
    ).safeParse(request.params);
    if (!params.success) {
      await this.#host.writeJson(
        rpcError(request, -32602, "Invalid Harness account directory params"),
      );
      return;
    }
    await this.#host.waitForPlugins();
    if ("harnessId" in params.data) {
      const mutation = this.#host.externalAdapters.get(params.data.harnessId)?.accountDirectory;
      if (!mutation) {
        await this.#host.writeJson(
          rpcError(request, -32077, "Harness account directory is unavailable"),
        );
        return;
      }
      const updated = await this.#mutateAccountDirectory(
        request,
        mutation,
        request.method,
        params.data,
      );
      if (!updated) return;
      this.#host.notifyHarnessInspectionChanged?.(params.data.harnessId);
    }
    const descriptors = this.#host.pluginDescriptors();
    const groups = [];
    const adapters =
      "includeSuperseded" in params.data && params.data.includeSuperseded
        ? this.#host.externalAdapters
        : this.#host.discoverableAdapters();
    const explicitId = "harnessId" in params.data ? params.data.harnessId : undefined;
    const explicit =
      explicitId && !adapters.has(explicitId)
        ? this.#host.externalAdapters.get(explicitId)
        : undefined;
    for (const adapter of explicit ? [...adapters.values(), explicit] : adapters.values()) {
      const directory = adapter.accountDirectory;
      if (!directory) continue;
      try {
        if (directory.isInstalled && !(await directory.isInstalled())) continue;
        const accounts = await directory.list();
        const currentAccountId = accounts.find((account) => account.current)?.id ?? null;
        const previousCurrentId = this.#observedCurrentAccounts.get(adapter.harnessId);
        this.#observedCurrentAccounts.set(adapter.harnessId, currentAccountId);
        if (
          previousCurrentId !== undefined &&
          previousCurrentId !== currentAccountId &&
          explicitId !== adapter.harnessId
        ) {
          this.#host.notifyHarnessInspectionChanged?.(adapter.harnessId);
        }
        groups.push({
          harnessId: adapter.harnessId,
          harnessName:
            descriptors.find((descriptor) => descriptor.id === adapter.harnessId)?.name ??
            adapter.harnessId,
          ...(directory.addMode ? { addMode: directory.addMode } : {}),
          accounts,
        });
      } catch {
        if (!listing) {
          await this.#host.writeJson(rpcError(request, -32077, "Harness account update failed"));
          return;
        }
      }
    }
    const result = harnessAccountDirectoryListResultSchema.parse({ groups });
    await this.#host.writeJson(rpcEnvelope(request, { result: jsonValueSchema.parse(result) }));
  }

  async #mutateAccountDirectory(
    request: JsonRpcRequest,
    directory: NonNullable<HarnessAdapter["accountDirectory"]>,
    method: string,
    params: {
      accountId?: string | undefined;
      label?: string | undefined;
      apiKey?: string | undefined;
      enabled?: boolean | undefined;
      claim?: true | undefined;
    },
  ): Promise<
    | readonly {
        id: string;
        label: string;
        detail?: string;
        signedIn: boolean;
        current: boolean;
        removable?: boolean;
      }[]
    | null
  > {
    const accountId = params.accountId;
    const addInput =
      params.label || params.apiKey
        ? {
            ...(params.label ? { label: params.label } : {}),
            ...(params.apiKey ? { apiKey: params.apiKey } : {}),
          }
        : undefined;
    const updated =
      method === HARNESS_ACCOUNT_DIRECTORY_ADD_METHOD
        ? await directory.add(addInput)
        : accountId && method === HARNESS_ACCOUNT_DIRECTORY_SELECT_METHOD
          ? await directory.select(accountId)
          : accountId && method === HARNESS_ACCOUNT_DIRECTORY_REMOVE_METHOD
            ? await directory.remove(accountId)
            : accountId && method === HARNESS_ACCOUNT_DAILY_CHECKIN_METHOD && params.claim === true
              ? await directory.claimDailyCheckin?.(accountId)
              : accountId &&
                  method === HARNESS_ACCOUNT_DAILY_CHECKIN_METHOD &&
                  typeof params.enabled === "boolean"
                ? await directory.setDailyCheckin?.(accountId, params.enabled)
                : null;
    if (!updated) {
      await this.#host.writeJson(
        rpcError(request, -32602, "Invalid Harness account directory params"),
      );
      return null;
    }
    if (!updated.ok) {
      await this.#host.writeJson(
        rpcError(request, -32077, updated.error.message || "Harness account update failed"),
      );
      return null;
    }
    return updated.value;
  }

  async #handleHostSchedule(request: JsonRpcRequest): Promise<void> {
    const schedules = this.#host.hostSchedules;
    if (!schedules) {
      await this.#host.writeJson(rpcError(request, -32601, "Automatic tasks are unavailable"));
      return;
    }
    try {
      const params = request.params ?? {};
      const result =
        request.method === HOST_SCHEDULES_LIST_METHOD
          ? await schedules.list()
          : request.method === HOST_SCHEDULES_SAVE_METHOD
            ? await schedules.save(hostScheduleDraftSchema.parse(params))
            : request.method === HOST_SCHEDULES_DELETE_METHOD
              ? await schedules.delete(hostScheduleIdSchema.parse(params).id)
              : request.method === HOST_SCHEDULES_RUN_METHOD
                ? await schedules.run(hostScheduleIdSchema.parse(params).id)
                : undefined;
      if (!result) {
        await this.#host.writeJson(rpcError(request, -32601, "Unknown automatic task method"));
        return;
      }
      await this.#host.writeJson(
        rpcEnvelope(request, {
          result: jsonValueSchema.parse(hostScheduleListSchema.parse(result)),
        }),
      );
    } catch (error) {
      await this.#host.writeJson(rpcError(request, -32000, errorMessage(error)));
    }
  }

  async #handleWorkflow(request: JsonRpcRequest): Promise<void> {
    const workflows = this.#host.delegationWorkflows;
    if (!workflows) {
      await this.#host.writeJson(rpcError(request, -32601, "Sequential workflows are unavailable"));
      return;
    }
    try {
      const params = request.params ?? {};
      if (request.method === WORKFLOWS_LIST_METHOD) {
        const result = workflowSnapshotSchema.parse(await workflows.list());
        await this.#host.writeJson(rpcEnvelope(request, { result: jsonValueSchema.parse(result) }));
        return;
      }
      if (request.method === WORKFLOW_TEMPLATE_SAVE_METHOD) {
        const result = workflowSnapshotSchema.parse(
          await workflows.saveTemplate(workflowTemplateDraftSchema.parse(params)),
        );
        await this.#host.writeJson(rpcEnvelope(request, { result: jsonValueSchema.parse(result) }));
        return;
      }
      if (request.method === WORKFLOW_TEMPLATE_DELETE_METHOD) {
        const { id } = workflowTemplateIdParamsSchema.parse(params);
        const result = workflowSnapshotSchema.parse(await workflows.deleteTemplate(id));
        await this.#host.writeJson(rpcEnvelope(request, { result: jsonValueSchema.parse(result) }));
        return;
      }
      if (request.method === WORKFLOW_RUN_START_METHOD) {
        const result = workflowRunSchema.parse(
          await workflows.startRun(workflowRunStartParamsSchema.parse(params)),
        );
        await this.#host.writeJson(rpcEnvelope(request, { result: jsonValueSchema.parse(result) }));
        return;
      }
      if (request.method === WORKFLOW_RUN_ACTION_METHOD) {
        const result = workflowRunSchema.parse(
          await workflows.actionRun(workflowRunActionParamsSchema.parse(params)),
        );
        await this.#host.writeJson(rpcEnvelope(request, { result: jsonValueSchema.parse(result) }));
        return;
      }
      await this.#host.writeJson(rpcError(request, -32601, "Unknown workflow method"));
    } catch (error) {
      await this.#host.writeJson(rpcError(request, -32000, errorMessage(error)));
    }
  }
}
