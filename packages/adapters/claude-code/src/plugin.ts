import type { HarnessAdapter } from "@codexhost/harness-adapter";
import type { HarnessPluginContext } from "@codexhost/harness-adapter/plugin";
import { BrokeredHarnessAdapter } from "@codexhost/harness-broker";

import { adoptedClaudeConfigDir, ClaudeAccountStore, claudeDataDirectory } from "./accounts.js";
import { applyClaudeModelSourceEnv } from "./claude-settings-env.js";
import { ClaudeCodeAdapter, claudeCommandCatalog } from "./claude-code-adapter.js";
import { resolveClaudeConfigDirectory } from "./model-catalog.js";
import { ClaudeCodeExecutableError, resolveClaudeCodeExecutable } from "./command.js";
import { createClaudeInstallation } from "./installation.js";

import { createHarnessInstaller } from "@codexhost/harness-discovery";
import { resolveClaudeUninstaller } from "./uninstall.js";
import { withUserShellEnvironment } from "./user-shell-environment.js";

export const CLAUDE_CODE_COMMAND_ENV = "CODEXHOST_CLAUDE_COMMAND";

export async function createHarnessAdapter(context: HarnessPluginContext): Promise<HarnessAdapter> {
  const environment = await withUserShellEnvironment({ ...context.environment });
  const maintenance = {
    resolveUninstaller: () =>
      resolveClaudeUninstaller(environment, environment[CLAUDE_CODE_COMMAND_ENV]),
    install: createHarnessInstaller(environment, {
      posix: "https://claude.ai/install.sh",
      windows: "https://claude.ai/install.ps1",
    }),
  };
  const modelSource = {
    applyModelSourceEnv: (env: Readonly<Record<string, string>> | null, backupFile: string) =>
      applyClaudeModelSourceEnv(env, backupFile, resolveClaudeConfigDirectory(environment)),
  };
  if (context.platform === "darwin" && context.managedRemoteHost) {
    return Object.assign(
      new BrokeredHarnessAdapter({
        sessionImport: true,
        forwardDelegationEnvironment: true,
        commandCatalog: claudeCommandCatalog,
        liveCommandCatalog: true,
        environment,
        isInstalled: () => {
          try {
            resolveClaudeCodeExecutable({
              ...(environment[CLAUDE_CODE_COMMAND_ENV]
                ? { command: environment[CLAUDE_CODE_COMMAND_ENV] }
                : {}),
              environment,
            });
            return true;
          } catch (error) {
            return !(error instanceof ClaudeCodeExecutableError);
          }
        },
        ...(context.brokerDescriptorPath ? { descriptorPath: context.brokerDescriptorPath } : {}),
      }),
      maintenance,
      modelSource,
    );
  }
  const accountStore = new ClaudeAccountStore(
    claudeDataDirectory(environment),
    adoptedClaudeConfigDir(environment),
  );
  return Object.assign(
    new ClaudeCodeAdapter({
      ...(environment[CLAUDE_CODE_COMMAND_ENV]
        ? { command: environment[CLAUDE_CODE_COMMAND_ENV] }
        : {}),
      environment,
      accountStore,
    }),
    {
      installation: createClaudeInstallation(environment, environment[CLAUDE_CODE_COMMAND_ENV]),
      ...maintenance,
      ...modelSource,
    },
  );
}

export async function warmup(adapter: Pick<HarnessAdapter, "inspect">): Promise<void> {
  // A brokered adapter starts its Aqua broker on demand; prefetching at Host startup
  // would start (and keep resident) a broker no request needed.
  if (adapter instanceof BrokeredHarnessAdapter) return;
  try {
    await adapter.inspect();
  } catch {
    /* Optional prefetch cannot fail Host startup. */
  }
}
