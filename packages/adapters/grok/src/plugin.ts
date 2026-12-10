import type { HarnessPluginContext } from "@codexhost/harness-adapter/plugin";

import { createHarnessInstaller, npmInstallation } from "@codexhost/harness-discovery";
import { harnessIdSchema } from "@codexhost/shared-contracts";
import { adoptedGrokHome, GrokAccountStore, grokDataDirectory } from "./accounts.js";
import { resolveGrokExecutable } from "./command.js";
import { isCursorMigrationActive } from "./cursor-migration.js";
import { GrokAdapter } from "./grok-adapter.js";
import { createGrokInstallation } from "./installation.js";

export const GROK_COMMAND_ENV = "CODEXHOST_GROK_COMMAND";

export async function createHarnessAdapter(context: HarnessPluginContext): Promise<GrokAdapter> {
  const environment = { ...context.environment };
  const accountStore = new GrokAccountStore(
    grokDataDirectory(environment),
    adoptedGrokHome(environment),
  );
  const migratedCursor = await isCursorMigrationActive(environment);
  return Object.assign(
    new GrokAdapter({
      ...(environment[GROK_COMMAND_ENV] ? { command: environment[GROK_COMMAND_ENV] } : {}),
      environment,
      accountStore,
    }),
    {
      ...(migratedCursor ? { supersedes: [harnessIdSchema.parse("cursor-cli")] } : {}),
      installation: createGrokInstallation(environment, environment[GROK_COMMAND_ENV]),
      async resolveUninstaller() {
        const command = environment[GROK_COMMAND_ENV];
        const executable = resolveGrokExecutable({ environment, ...(command ? { command } : {}) });
        return (
          (await npmInstallation(executable, ["@xai-official/grok"], environment))?.uninstall ??
          null
        );
      },
      install: createHarnessInstaller(environment, {
        npm: "@xai-official/grok",
        allowScripts: "@xai-official/grok",
      }),
    },
  );
}
