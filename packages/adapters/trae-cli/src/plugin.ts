import type { HarnessPluginContext } from "@codexhost/harness-adapter/plugin";
import { createHarnessInstaller } from "@codexhost/harness-discovery";

import { adoptedTraeHome, traeDataDirectory, TraeAccountStore } from "./accounts.js";
import { TraeAdapter } from "./adapter.js";
import { TRAE_COMMAND_ENV } from "./command.js";
import { createTraeInstallation } from "./installation.js";

export function createHarnessAdapter(context: HarnessPluginContext): TraeAdapter {
  const environment = { ...context.environment };
  const command = environment[TRAE_COMMAND_ENV];
  const accountStore = new TraeAccountStore(
    traeDataDirectory(environment),
    adoptedTraeHome(environment),
  );
  return Object.assign(
    new TraeAdapter({
      environment,
      accountStore,
      ...(command ? { command } : {}),
    }),
    {
      installation: createTraeInstallation(environment, command),
      install: createHarnessInstaller(environment, {
        posix: "https://trae.cn/trae-cli/install_v2.sh",
        windows: "https://trae.cn/trae-cli/install_v2.ps1",
      }),
    },
  );
}
