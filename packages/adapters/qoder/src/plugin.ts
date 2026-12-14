import type { HarnessPluginContext } from "@codexplus/harness-adapter/plugin";
import { createHarnessInstaller } from "@codexplus/harness-discovery";
import { adoptedQoderHome, QoderAccountStore, qoderDataDirectory } from "./accounts.js";
import { QoderAdapter } from "./qoder-adapter.js";
import { createQoderInstallation } from "./installation.js";
import { CODEXPLUS_QODER_COMMAND, CODEXPLUS_QODERCN_COMMAND } from "./qoder-command.js";
import { resolveQoderCnAccountWorker, type QoderVariant } from "./qoder-runtime.js";
import { resolveQoderUninstaller } from "./uninstall.js";

export { CODEXPLUS_QODER_COMMAND };

export function createHarnessAdapter(
  context: HarnessPluginContext,
  variant: QoderVariant = "global",
): QoderAdapter {
  const environment = { ...context.environment };
  const command =
    environment[variant === "cn" ? CODEXPLUS_QODERCN_COMMAND : CODEXPLUS_QODER_COMMAND];
  const accountWorkerPath =
    variant === "cn" && context.platform === "win32" ? resolveQoderCnAccountWorker() : undefined;
  const accountStore = new QoderAccountStore(
    variant,
    qoderDataDirectory(environment),
    adoptedQoderHome(variant, environment),
  );
  return Object.assign(
    new QoderAdapter({
      ...(command ? { commandOverride: command } : {}),
      variant,
      environment,
      accountStore,
      ...(accountWorkerPath ? { accountWorkerPath } : {}),
      platform: context.platform as NodeJS.Platform,
    }),
    {
      installation: createQoderInstallation(environment, command, variant),
      resolveUninstaller: () => resolveQoderUninstaller(environment, variant, command),
      install: createHarnessInstaller(
        environment,
        variant === "cn"
          ? {
              posix: "https://static.qoder.com.cn/qoder-cli-cn/install.sh",
              windows: "https://static.qoder.com.cn/qoder-cli-cn/install.ps1",
            }
          : { posix: "https://qoder.com/install", windows: "https://qoder.com/install.ps1" },
      ),
    },
  );
}
