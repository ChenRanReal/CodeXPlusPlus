import { execFile, spawnSync, type ChildProcess } from "node:child_process";
import { readFileSync, readlinkSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import {
  installationVersion,
  isExecutableFile,
  resolveHarnessExecutable,
  VERSION_MANAGER_ROOTS,
  withNodeRuntimeOnPath,
} from "@codexplus/harness-discovery";

function environmentValue(environment: NodeJS.ProcessEnv, name: string): string | undefined {
  return Object.entries(environment).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
}

export interface DeepSeekCommandInvocation {
  command: string;
  arguments: string[];
  kind: "configured" | "dsh" | "npx";
}

function linkedNodeDirectory(command: string, platform: NodeJS.Platform): string | undefined {
  if (platform === "win32" || !path.posix.isAbsolute(command)) return undefined;
  try {
    const target = path.posix.resolve(path.posix.dirname(command), readlinkSync(command));
    const directory = path.posix.dirname(target);
    if (isExecutableFile(path.posix.join(directory, "node"), platform)) return directory;
  } catch {
    // Regular executables have no link target.
  }
  return undefined;
}

export function deepSeekEnvironment(
  command: string,
  environment: NodeJS.ProcessEnv,
  platform = process.platform,
): NodeJS.ProcessEnv {
  const pathFlavor = platform === "win32" ? path.win32 : path.posix;
  const key = Object.keys(environment).find((name) => name.toLowerCase() === "path") ?? "PATH";
  const directory = pathFlavor.dirname(command);
  const linkedDirectory = linkedNodeDirectory(command, platform);
  const directories = (environment[key] ?? "")
    .split(pathFlavor.delimiter)
    .filter((entry) => entry && entry !== linkedDirectory);
  const equal =
    platform === "win32" ? (value: string) => value.toLowerCase() : (value: string) => value;
  if (
    pathFlavor.isAbsolute(command) &&
    !directories.some((entry) => equal(entry) === equal(directory))
  ) {
    directories.unshift(directory);
  }
  if (linkedDirectory && linkedDirectory !== directory) directories.unshift(linkedDirectory);
  return withNodeRuntimeOnPath(
    { ...environment, [key]: directories.join(pathFlavor.delimiter) },
    process.execPath,
    platform,
  );
}

export function deepSeekNpxVersionFile(environment: NodeJS.ProcessEnv): string {
  const dataDirectory =
    environment.CODEXPLUS_DATA_DIR ??
    path.join(environment.HOME ?? environment.USERPROFILE ?? homedir(), ".codexplus");
  return path.join(dataDirectory, "deepseek-npx-version");
}

function deepSeekNpxSpecifier(environment: NodeJS.ProcessEnv): string {
  try {
    const version = installationVersion(readFileSync(deepSeekNpxVersionFile(environment), "utf8"));
    return `@deepseek-ai/dsh@${version}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return "@deepseek-ai/dsh";
  }
}

export function resolveDeepSeekCommand(
  configured: string | undefined,
  environment: NodeJS.ProcessEnv,
): DeepSeekCommandInvocation | null {
  if (configured) {
    const command = resolveHarnessExecutable(
      { id: "deepseek-harness", command: "dsh" },
      { command: configured, environment },
    )?.executable;
    return command ? { command, arguments: [], kind: "configured" } : null;
  }
  const dsh = resolveHarnessExecutable(
    {
      id: "deepseek-harness",
      command: "dsh",
      installRoots: {
        posix: [
          VERSION_MANAGER_ROOTS,
          "~/.local/bin",
          "~/.npm-global/bin",
          "/opt/homebrew/bin",
          "/usr/local/bin",
        ],
        windows: [VERSION_MANAGER_ROOTS],
      },
    },
    { environment },
  )?.executable;
  if (dsh) return { command: dsh, arguments: [], kind: "dsh" };
  const npx = resolveHarnessExecutable(
    { id: "deepseek-harness", command: process.platform === "win32" ? "npx.cmd" : "npx" },
    { environment },
  )?.executable;
  return npx
    ? {
        command: npx,
        arguments: ["--offline", "--no-install", deepSeekNpxSpecifier(environment)],
        kind: "npx",
      }
    : null;
}

export function deepSeekProcessInvocation(
  command: string,
  arguments_: string[],
  environment: NodeJS.ProcessEnv,
  platform = process.platform,
): {
  command: string;
  arguments: string[];
  windowsVerbatimArguments: boolean;
} {
  const extension = path.win32.extname(command).toLowerCase();
  if (platform !== "win32" || ![".cmd", ".bat"].includes(extension)) {
    return { command, arguments: arguments_, windowsVerbatimArguments: false };
  }
  const quote = (value: string): string => `"${value.replaceAll("%", "%%").replaceAll('"', '""')}"`;
  const commandLine = [command, ...arguments_].map(quote).join(" ");
  return {
    command: environmentValue(environment, "ComSpec") ?? "cmd.exe",
    arguments: ["/d", "/v:off", "/s", "/c", `"${commandLine}"`],
    windowsVerbatimArguments: true,
  };
}

export function resolveWindowsTaskkillPath(environment: NodeJS.ProcessEnv): string {
  const systemRoot =
    environmentValue(environment, "SystemRoot") ?? environmentValue(environment, "windir");
  if (!systemRoot || !/^[A-Za-z]:[\\/]/u.test(systemRoot)) {
    throw new Error("Windows SystemRoot is unavailable or invalid");
  }
  return path.win32.join(systemRoot, "System32", "taskkill.exe");
}

export function killDeepSeekProcessTree(
  child: ChildProcess,
  platform: NodeJS.Platform,
  timeoutMs: number,
): void {
  if (!child.pid) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    return;
  }
  if (platform === "win32") {
    const result = spawnSync(
      resolveWindowsTaskkillPath(process.env),
      ["/pid", String(child.pid), "/t", "/f"],
      {
        stdio: "ignore",
        windowsHide: true,
        timeout: timeoutMs,
      },
    );
    if (result.error) throw result.error;
    if (result.signal) {
      throw new Error(`Windows taskkill terminated with signal ${result.signal}`);
    }
    if (result.status !== 0) {
      throw new Error(`Windows taskkill exited with status ${String(result.status)}`);
    }
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch (error) {
    if (typeof error !== "object" || error === null || Reflect.get(error, "code") !== "ESRCH") {
      throw error;
    }
  }
}

/**
 * Terminate an owned DeepSeek process tree without blocking the Host event loop on Windows.
 * Rejects whenever Windows `taskkill` fails, times out, or exits non-zero (including status 128).
 */
export function killDeepSeekProcessTreeAsync(
  child: ChildProcess,
  platform: NodeJS.Platform,
  timeoutMs: number,
): Promise<void> {
  if (!child.pid || platform !== "win32") {
    try {
      killDeepSeekProcessTree(child, platform, timeoutMs);
      return Promise.resolve();
    } catch (error) {
      return Promise.reject(error);
    }
  }
  let taskkillPath: string;
  try {
    taskkillPath = resolveWindowsTaskkillPath(process.env);
  } catch (error) {
    return Promise.reject(error);
  }
  return new Promise<void>((resolve, reject) => {
    execFile(
      taskkillPath,
      ["/pid", String(child.pid), "/t", "/f"],
      {
        windowsHide: true,
        timeout: timeoutMs,
      },
      (error) => {
        if (!error) {
          resolve();
          return;
        }
        if (error.killed) {
          reject(new Error(`Windows taskkill timed out after ${String(timeoutMs)}ms`));
          return;
        }
        const killedSignal =
          typeof error.signal === "string" && error.signal.length > 0 ? error.signal : null;
        if (killedSignal) {
          reject(new Error(`Windows taskkill terminated with signal ${killedSignal}`));
          return;
        }
        const status = error.code;
        if (typeof status === "number" && status !== 0) {
          reject(new Error(`Windows taskkill exited with status ${String(status)}`));
          return;
        }
        reject(error);
      },
    );
  });
}
