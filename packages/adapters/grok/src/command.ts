import { readFileSync } from "node:fs";
import path from "node:path";

import {
  commandInvocation,
  environmentValue,
  resolveHarnessExecutable,
  targetPath,
  VERSION_MANAGER_ROOTS,
  type HarnessDiscoverySpec,
} from "@codexhost/harness-discovery";

export class GrokExecutableError extends Error {
  readonly code = "GROK_NOT_FOUND";
}

const grokCommandEnvironmentVariable = "CODEXHOST_GROK_COMMAND";

export const grokDiscoverySpec: HarnessDiscoverySpec = {
  id: "grok",
  command: "grok",
  commandEnvironmentVariable: grokCommandEnvironmentVariable,
  installRoots: {
    posix: [
      "~/.grok/bin",
      "~/.local/bin",
      VERSION_MANAGER_ROOTS,
      "/opt/homebrew/bin",
      "/usr/local/bin",
    ],
    windows: ["~/.grok/bin", "${APPDATA}/npm", "~/.local/bin", VERSION_MANAGER_ROOTS],
  },
};

/** Cursor's Windows migration writes this launcher beside legacy Grok executables. */
const preferCursorManagedGrok: NonNullable<HarnessDiscoverySpec["runnableCandidate"]> = (
  candidate,
  { isExecutable },
) => {
  if (path.win32.basename(candidate).toLowerCase() !== "grok.exe") return candidate;
  const directory = path.win32.dirname(candidate);
  const launcher = path.win32.join(directory, "grok.cmd");
  if (!isExecutable(launcher) || !isExecutable(path.win32.join(directory, "agent-host.exe")))
    return candidate;
  try {
    if (/^rem cursor-agent-host-switch\s*$/imu.test(readFileSync(launcher, "utf8"))) {
      return launcher;
    }
  } catch {
    // A missing or unreadable launcher does not establish an active migration.
  }
  return candidate;
};

export function resolveGrokExecutable(
  input: {
    command?: string;
    environment?: NodeJS.ProcessEnv;
    homeDirectory?: string;
    platform?: NodeJS.Platform;
  } = {},
): string {
  const platform = input.platform ?? process.platform;
  const environment = input.environment ?? process.env;
  const configuredCommand =
    input.command ?? environmentValue(environment, grokCommandEnvironmentVariable);
  const spec =
    platform === "win32" && configuredCommand === undefined
      ? {
          ...grokDiscoverySpec,
          runnableCandidate: preferCursorManagedGrok,
        }
      : grokDiscoverySpec;
  const resolution = resolveHarnessExecutable(spec, {
    ...(input.command ? { command: input.command } : {}),
    environment,
    ...(input.homeDirectory ? { homeDirectory: input.homeDirectory } : {}),
    platform,
  });
  if (!resolution) throw new GrokExecutableError("Grok CLI is not installed");
  return targetPath(platform).isAbsolute(resolution.executable)
    ? resolution.executable
    : path.resolve(resolution.executable);
}

export function grokInvocation(
  command: string,
  platform = process.platform,
  modelId?: string,
): {
  command: string;
  arguments: string[];
  windowsVerbatimArguments: boolean;
} {
  const arguments_ = ["agent", "--no-leader"];
  if (modelId !== undefined) arguments_.push("--model", modelId);
  arguments_.push("stdio");
  return commandInvocation(command, arguments_, process.env, platform);
}
