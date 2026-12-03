import {
  createInstallationManager,
  fetchInstallationText,
  installationVersion,
  newerInstallationVersion,
  runInstallationCommand,
  versionFromOutput,
  type InstallationState,
} from "@codexhost/harness-discovery";

import { resolveTraeExecutable } from "./command.js";

const LATEST_URL =
  "https://lf-cdn.trae.com.cn/obj/trae-com-cn/trae-cli/v2/public/stable/latest.json";

export function traeLatestVersion(body: string): string {
  const parsed = JSON.parse(body) as unknown;
  const record = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  const value = record.version ?? record.tag_name ?? record.tag ?? record.latest;
  return installationVersion(typeof value === "string" ? value : "");
}

export function createTraeInstallation(environment: NodeJS.ProcessEnv, command?: string) {
  const executable = () =>
    resolveTraeExecutable({
      ...(command ? { command } : {}),
      environment,
    });
  const run = (args: string[], timeout?: number) =>
    runInstallationCommand(executable(), args, environment, timeout);
  return createInstallationManager({
    async check(): Promise<InstallationState> {
      const currentVersion = versionFromOutput(await run(["--version"]));
      try {
        const latestVersion = traeLatestVersion(await fetchInstallationText(LATEST_URL));
        const updateAvailable = newerInstallationVersion(currentVersion, latestVersion);
        return {
          currentVersion,
          latestVersion,
          updateAvailable,
          canUpdate: updateAvailable,
          ...(updateAvailable ? { latestVerifiedVersion: latestVersion } : {}),
        };
      } catch {
        return {
          currentVersion,
          latestVersion: currentVersion,
          updateAvailable: false,
          canUpdate: false,
          message: "Could not read the TRAE CLI release feed",
        };
      }
    },
    async update() {
      await run(["update"], 120_000);
    },
  });
}
