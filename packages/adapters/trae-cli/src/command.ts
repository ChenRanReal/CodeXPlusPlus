import { realpathSync } from "node:fs";
import path from "node:path";

import {
  commandInvocation,
  resolveHarnessExecutable,
  targetPath,
  VERSION_MANAGER_ROOTS,
  type CommandInvocation,
  type HarnessDiscoveryDependencies,
  type HarnessDiscoverySpec,
} from "@codexhost/harness-discovery";

export class TraeExecutableError extends Error {
  readonly code = "notInstalled";
}

export const TRAE_COMMAND_ENV = "CODEXHOST_TRAE_COMMAND";

/** Personal sign-in is hidden until this feature switch is enabled for the process. */
export const TRAE_PERSONAL_LOGIN_ARGUMENTS = [
  "--enable",
  "personal_user_login",
  "login",
  "--personal",
] as const;

export const TRAE_MINIMUM_VERSION = "0.217.0";

export const traeDiscoverySpec: HarnessDiscoverySpec = {
  id: "trae-cli",
  command: "traecli",
  commandEnvironmentVariable: TRAE_COMMAND_ENV,
  installRoots: {
    posix: ["~/.local/bin", VERSION_MANAGER_ROOTS, "/usr/local/bin", "/opt/homebrew/bin"],
    windows: [
      "${LOCALAPPDATA}/Programs/TraeCLI/bin",
      "${LOCALAPPDATA}/TraeCLI/bin",
      VERSION_MANAGER_ROOTS,
    ],
  },
};

export function resolveTraeExecutable(
  input: {
    command?: string;
    environment?: NodeJS.ProcessEnv;
    homeDirectory?: string;
    platform?: NodeJS.Platform;
  } = {},
  dependencies: HarnessDiscoveryDependencies = {},
): string {
  const platform = input.platform ?? process.platform;
  const resolution = resolveHarnessExecutable(
    traeDiscoverySpec,
    {
      ...(input.command ? { command: input.command } : {}),
      environment: input.environment ?? process.env,
      ...(input.homeDirectory ? { homeDirectory: input.homeDirectory } : {}),
      platform,
    },
    dependencies,
  );
  if (!resolution) throw new TraeExecutableError("TRAE CLI is not installed");
  return targetPath(platform).isAbsolute(resolution.executable)
    ? resolution.executable
    : path.resolve(resolution.executable);
}

/** TRAE CLI 1.0 has no ACP server. 0.217.0 is the first recorded compatible release. */
export function traeCliCompatible(version: string): boolean {
  const [major = 0, minor = 0] = version.split(".").map((part) => Number(part) || 0);
  return major > 0 || minor >= 217;
}

export function traePersonalLoginCommand(): string {
  return `traecli ${TRAE_PERSONAL_LOGIN_ARGUMENTS.join(" ")}`;
}

/**
 * Trust only this process's workspace. An untrusted folder makes TRAE run every command
 * read-only, and its trust prompt is not visible over ACP.
 */
export function traeAcpArguments(cwd: string): string[] {
  let folder = cwd;
  try {
    folder = realpathSync(cwd);
  } catch {
    folder = cwd;
  }
  return ["-c", `projects={${JSON.stringify(folder)}={trust_level="trusted"}}`, "acp", "serve"];
}

export function traeInvocation(
  command: string,
  cwd: string,
  environment: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): CommandInvocation {
  return commandInvocation(command, traeAcpArguments(cwd), environment, platform);
}
