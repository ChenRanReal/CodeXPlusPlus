import type { HarnessAdapter } from "@codexhost/harness-adapter";
import type { HarnessPluginContext } from "@codexhost/harness-adapter/plugin";

import {
  createHarnessInstaller,
  resolveBinaryUninstaller,
  userInstallationPaths,
} from "@codexhost/harness-discovery";
import { AntigravityAccountStore, antigravityDataDirectory } from "./accounts.js";
import { AntigravityAdapter } from "./antigravity-adapter.js";
import { createAntigravityInstallation } from "./installation.js";
import { resolveAntigravityExecutable } from "./command.js";

export const ANTIGRAVITY_COMMAND_ENV = "CODEXHOST_ANTIGRAVITY_COMMAND";
/** agy's documented switch for its background self-updater. */
export const ANTIGRAVITY_DISABLE_AUTO_UPDATE_ENV = "AGY_CLI_DISABLE_AUTO_UPDATE";

/**
 * Environment for the agy processes the Adapter starts: Sessions, the Model catalog and quota.
 * On Windows, agy's background self-updater re-runs agy (`--version`) from a detached process,
 * and that console child opens a visible terminal window that `windowsHide` cannot reach. The
 * updater is disabled by default on Windows and macOS unless the user configured the switch.
 * Updates stay explicit through the Harness update action, which keeps the unmodified environment.
 */
export function antigravityProcessEnvironment(
  environment: NodeJS.ProcessEnv,
  platform: string,
): NodeJS.ProcessEnv {
  if (platform !== "win32" && platform !== "darwin") return environment;
  const isWindows = platform === "win32";
  const matchesSwitch = (name: string): boolean =>
    isWindows
      ? name.toUpperCase() === ANTIGRAVITY_DISABLE_AUTO_UPDATE_ENV
      : name === ANTIGRAVITY_DISABLE_AUTO_UPDATE_ENV;
  const entries = Object.entries(environment);
  const configured = entries.some(([name, value]) => matchesSwitch(name) && value !== undefined);
  const hasUndefinedSwitch = entries.some(
    ([name, value]) => matchesSwitch(name) && value === undefined,
  );
  // On Windows, an undefined case variant can win Node's case-insensitive environment merge and
  // hide a defined value. Remove undefined spellings before passing the environment to agy.
  const cleanEnvironment = hasUndefinedSwitch
    ? Object.fromEntries(
        entries.filter(([name, value]) => !matchesSwitch(name) || value !== undefined),
      )
    : environment;
  return configured
    ? cleanEnvironment
    : { ...cleanEnvironment, [ANTIGRAVITY_DISABLE_AUTO_UPDATE_ENV]: "true" };
}

export function createHarnessAdapter(context: HarnessPluginContext): AntigravityAdapter {
  const environment = { ...context.environment };
  const accountStore = new AntigravityAccountStore(
    antigravityDataDirectory(environment),
    undefined,
    context.platform,
  );
  return Object.assign(
    new AntigravityAdapter({
      ...(environment[ANTIGRAVITY_COMMAND_ENV]
        ? { command: environment[ANTIGRAVITY_COMMAND_ENV] }
        : {}),
      environment: antigravityProcessEnvironment(environment, context.platform),
      accountStore,
    }),
    {
      install: createHarnessInstaller(environment, {
        posix: "https://antigravity.google/cli/install.sh",
        windows: "https://antigravity.google/cli/install.ps1",
      }),
      resolveUninstaller: () => {
        const paths = userInstallationPaths(environment);
        const executable = resolveAntigravityExecutable({ environment });
        return context.platform === "win32"
          ? resolveBinaryUninstaller(executable, paths.localAppData, "agy", "bin", "agy.exe")
          : resolveBinaryUninstaller(executable, paths.home, ".local", "bin", "agy");
      },
      installation: createAntigravityInstallation(
        environment,
        environment[ANTIGRAVITY_COMMAND_ENV],
      ),
    },
  );
}

export async function warmup(adapter: Pick<HarnessAdapter, "inspect">): Promise<void> {
  try {
    await adapter.inspect();
  } catch {
    /* Optional prefetch cannot fail Host startup. */
  }
}
