import {
  harnessIdSchema,
  type CodexhostError,
  type HarnessInstallationParams,
  type HarnessPluginDescriptor,
} from "@codexhost/shared-contracts";
import type { RendererAgentAvailability } from "../agent-selection-state.js";
import type { RendererModelClient } from "../renderer-model-client.js";
import type {
  RendererConnectionDiagnostics,
  RendererConnectionSnapshot,
} from "../settings/pages.js";

/** The console consumes the local Host directory, never a compiled Harness list. */
export function createConsoleConnectionDiagnostics(
  client: RendererModelClient,
): RendererConnectionDiagnostics {
  let plugins: readonly HarnessPluginDescriptor[] = [];
  let directoryError: string | undefined;
  const availability = new Map<string, RendererAgentAvailability>();
  const errors = new Map<string, CodexhostError | null>();
  const webUi = new Map<string, boolean>();
  const listeners = new Set<() => void>();
  let pending: { promise: Promise<void>; refresh: boolean; credentialAccess?: "retry" } | null =
    null;
  const inspections = new Map<string, { promise: Promise<void>; credentialAccess?: "retry" }>();
  const publish = (): void => {
    for (const listener of [...listeners]) listener();
  };
  /** Publish only the latest observation for a Harness when checks overlap. */
  const inspectAgent = (
    id: HarnessPluginDescriptor["id"],
    refresh: boolean,
    credentialAccess?: "retry",
  ): Promise<void> => {
    const active = inspections.get(id);
    if (active && (!credentialAccess || active.credentialAccess)) return active.promise;
    const promise = Promise.resolve()
      .then(async () => {
        try {
          const inspection = await client.inspectHarness({
            harnessId: id,
            refresh,
            purpose: "availability",
            ...(credentialAccess ? { credentialAccess } : {}),
          });
          if (inspections.get(id) !== request) return;
          availability.set(id, inspection.status);
          webUi.set(id, inspection.status === "ready" && inspection.webUi?.open === true);
          const error = inspection.status === "ready" ? null : inspection.error;
          errors.set(
            id,
            error
              ? {
                  code: error.code,
                  message: error.message,
                  retryable: error.retryable,
                  ...(error.diagnostic ? { diagnostic: error.diagnostic } : {}),
                  ...(error.stage ? { stage: error.stage } : {}),
                  ...(error.durationMs !== undefined ? { durationMs: error.durationMs } : {}),
                  ...(error.stderrTail ? { stderrTail: error.stderrTail } : {}),
                }
              : null,
          );
        } catch (error) {
          if (inspections.get(id) !== request) return;
          availability.set(id, "error");
          webUi.set(id, false);
          errors.set(id, {
            code: "internalError",
            message: error instanceof Error ? error.message : String(error),
            retryable: true,
            stage: "request",
          });
        }
      })
      .finally(() => {
        if (inspections.get(id) !== request) return;
        inspections.delete(id);
        publish();
      });
    const request = { promise, ...(credentialAccess ? { credentialAccess } : {}) };
    inspections.set(id, request);
    return promise;
  };
  const inspectAll = (refresh: boolean, credentialAccess?: "retry"): Promise<void> => {
    if (pending) {
      if (!refresh || (pending.refresh && (!credentialAccess || pending.credentialAccess)))
        return pending.promise;
      return pending.promise.then(() => inspectAll(refresh, credentialAccess));
    }
    const promise = Promise.resolve()
      .then(async () => {
        try {
          if (!client.listHarnessPlugins)
            throw new Error("This Host does not support Harness plugin discovery");
          plugins = (await client.listHarnessPlugins()).plugins.filter(
            ({ kind }) => kind !== "usage",
          );
          directoryError = undefined;
        } catch (error) {
          directoryError = error instanceof Error ? error.message : String(error);
          return;
        }
        for (const { id } of plugins) availability.set(id, "checking");
        publish();
        await Promise.all(plugins.map(({ id }) => inspectAgent(id, refresh, credentialAccess)));
      })
      .finally(() => {
        pending = null;
        publish();
      });
    pending = { promise, refresh, ...(credentialAccess ? { credentialAccess } : {}) };
    return promise;
  };
  let started = false;
  const installation = client.installation?.bind(client);
  return {
    ...(installation
      ? {
          installation: async (
            hostId: string,
            agent: string,
            action: HarnessInstallationParams["action"],
            confirmedVersion?: string,
          ) => {
            if (hostId !== "local")
              throw new Error("Web console installation only supports the local Host");
            return installation({
              harnessId: harnessIdSchema.parse(agent),
              action,
              ...(confirmedVersion === undefined ? {} : { confirmedVersion }),
            });
          },
        }
      : {}),
    snapshot(): RendererConnectionSnapshot {
      if (!started) {
        started = true;
        void inspectAll(false);
      }
      return {
        adapter: { state: "ready", reason: "ready", modelUpdates: 0, hook: "request-bridge" },
        hosts: [
          {
            hostId: "local",
            active: true,
            ...(directoryError ? { directoryError } : {}),
            agents: plugins.map((plugin) => ({
              agent: plugin.id,
              plugin,
              availability: availability.get(plugin.id) ?? "checking",
              error: errors.get(plugin.id) ?? null,
              ...(webUi.get(plugin.id) ? { webUiAvailable: true as const } : {}),
            })),
          },
        ],
      };
    },
    refresh: (_hostId, credentialAccess) => inspectAll(true, credentialAccess),
    async recheck(hostId, agent) {
      const plugin = hostId === "local" ? plugins.find(({ id }) => id === agent) : undefined;
      if (!plugin) return;
      const promise = inspectAgent(plugin.id, true, "retry");
      availability.set(agent, "checking");
      errors.delete(agent);
      webUi.delete(agent);
      publish();
      await promise;
    },
    async openWebUi(_hostId, agent) {
      if (!client.openHarnessWebUi) throw new Error("Harness Web UI is unavailable");
      await client.openHarnessWebUi({ harnessId: harnessIdSchema.parse(agent) });
    },
    async getLaunchSettings(_hostId, agent) {
      if (!client.getHarnessLaunchSettings) throw new Error("Launch settings are unavailable");
      return client.getHarnessLaunchSettings({ harnessId: harnessIdSchema.parse(agent) });
    },
    async getModelSource(_hostId, agent) {
      if (!client.getHarnessModelSource) throw new Error("Model sources are unavailable");
      return client.getHarnessModelSource({ harnessId: agent });
    },
    async setModelSource(_hostId, agent, sourceId) {
      if (!client.setHarnessModelSource) throw new Error("Model sources are unavailable");
      return client.setHarnessModelSource({ harnessId: agent, sourceId });
    },
    async setLaunchSettings(_hostId, agent, path) {
      if (!client.setHarnessLaunchSettings) throw new Error("Launch settings are unavailable");
      return client.setHarnessLaunchSettings({ harnessId: harnessIdSchema.parse(agent), path });
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
