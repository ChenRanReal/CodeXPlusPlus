import path from "node:path";

import type { HarnessPluginContext } from "@codexplus/harness-adapter/plugin";
import { createHarnessInstaller } from "@codexplus/harness-discovery";

import { adoptedTraeHome, traeDataDirectory, TraeAccountStore } from "./accounts.js";
import { TraeAdapter } from "./adapter.js";
import { TRAE_COMMAND_ENV } from "./command.js";
import { TraeDailyCheckin } from "./daily-checkin.js";
import { createTraeInstallation } from "./installation.js";

export function createHarnessAdapter(context: HarnessPluginContext): TraeAdapter {
  const environment = { ...context.environment };
  const command = environment[TRAE_COMMAND_ENV];
  const dataDirectory = traeDataDirectory(environment);
  const accountStore = new TraeAccountStore(dataDirectory, adoptedTraeHome(environment));
  const dailyCheckin = context.managedRemoteHost
    ? undefined
    : new TraeDailyCheckin(
        path.join(dataDirectory, "trae-cli-accounts", "daily-checkin"),
        () => accountStore.checkinAccounts(),
        undefined,
        undefined,
        undefined,
        context.notifyLocal,
      );
  return Object.assign(
    new TraeAdapter({
      environment,
      accountStore,
      ...(dailyCheckin ? { dailyCheckin } : {}),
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
