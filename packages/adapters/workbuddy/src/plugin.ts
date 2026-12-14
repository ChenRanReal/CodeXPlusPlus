import { BrokeredHarnessAdapter } from "@codexplus/harness-broker";
import type { HarnessPluginContext } from "@codexplus/harness-adapter/plugin";
import {
  adoptedWorkBuddyHome,
  defaultSiblingCodeBuddyAuthInfoPath,
  defaultWorkBuddyAuthInfoPath,
  WorkBuddyAccountStore,
  workBuddyDataDirectory,
} from "./accounts.js";
import { WorkBuddyAdapter } from "./workbuddy-adapter.js";
import { WORKBUDDY_COMMAND_CATALOG } from "./common.js";
import { resolveWorkBuddyLaunch, workBuddyInvocation } from "./command.js";
import { CodeBuddyError } from "@codexplus/adapter-codebuddy";
import {
  createWorkBuddyInstallation,
  createWorkBuddyInstaller,
  resolveWorkBuddyUninstaller,
} from "./installation.js";

export function createHarnessAdapter(context: HarnessPluginContext) {
  const environment = {
    ...context.environment,
    ...(context.launchCommand ? { CODEXPLUS_WORKBUDDY_COMMAND: context.launchCommand } : {}),
  };
  const install = environment.CODEXPLUS_WORKBUDDY_COMMAND
    ? undefined
    : createWorkBuddyInstaller(environment);
  const maintenance = {
    ...(install ? { install } : {}),
    resolveUninstaller: () => resolveWorkBuddyUninstaller(environment),
  };
  if (context.platform === "darwin" && context.managedRemoteHost) {
    return Object.assign(
      new BrokeredHarnessAdapter({
        sessionImport: true,
        accountCredits: false,
        harnessId: "workbuddy",
        commandCatalog: WORKBUDDY_COMMAND_CATALOG,
        forwardDelegationEnvironment: true,
        environment: { ...context.environment },
        isInstalled: () => {
          try {
            workBuddyInvocation(environment, true);
            return true;
          } catch (error) {
            return !(error instanceof CodeBuddyError && error.code === "notInstalled");
          }
        },
        ...(context.brokerDescriptorPath ? { descriptorPath: context.brokerDescriptorPath } : {}),
      }),
      maintenance,
    );
  }
  const accountStore = new WorkBuddyAccountStore(
    workBuddyDataDirectory(environment),
    adoptedWorkBuddyHome(environment),
    defaultWorkBuddyAuthInfoPath(environment, context.platform),
    defaultSiblingCodeBuddyAuthInfoPath(environment, context.platform),
    true,
    context.managedRemoteHost ? undefined : context.notifyLocal,
  );
  return Object.assign(
    new WorkBuddyAdapter({
      environment,
      accountStore,
      accountDirectoryIsInstalled: () => {
        try {
          resolveWorkBuddyLaunch(environment);
          return true;
        } catch {
          return false;
        }
      },
    }),
    {
      installation: createWorkBuddyInstallation(environment),
      ...maintenance,
    },
  );
}
