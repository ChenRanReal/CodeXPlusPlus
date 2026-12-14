import type { HarnessPluginContext } from "@codexplus/harness-adapter/plugin";

import { createHarnessInstaller } from "@codexplus/harness-discovery";
import { KiroAdapter } from "./kiro-adapter.js";
import { createKiroInstallation } from "./installation.js";
import { resolveKiroUninstaller } from "./uninstall.js";

export const CODEXPLUS_KIRO_COMMAND = "CODEXPLUS_KIRO_COMMAND";

export function createHarnessAdapter(context: HarnessPluginContext): KiroAdapter {
  const environment = { ...context.environment };
  return Object.assign(
    new KiroAdapter({
      ...(environment[CODEXPLUS_KIRO_COMMAND]
        ? { command: environment[CODEXPLUS_KIRO_COMMAND] }
        : {}),
      environment,
    }),
    {
      installation: createKiroInstallation(environment, environment[CODEXPLUS_KIRO_COMMAND]),
      resolveUninstaller: () => resolveKiroUninstaller(environment),
      install: createHarnessInstaller(environment, {
        posix: "https://cli.kiro.dev/install",
        windows: "https://cli.kiro.dev/install.ps1",
      }),
    },
  );
}
