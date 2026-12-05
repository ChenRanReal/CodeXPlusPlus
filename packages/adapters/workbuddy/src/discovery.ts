import { readFileSync, statSync } from "node:fs";
import {
  harnessCandidates,
  newestFirst,
  subdirectoryNames,
  targetPath,
  type HarnessDiscoverySpec,
} from "@codexhost/harness-discovery";

export const WORKBUDDY_MACOS_ELECTRON = "/Applications/WorkBuddy AI.app/Contents/MacOS/Electron";
export const WORKBUDDY_MACOS_CLI =
  "/Applications/WorkBuddy AI.app/Contents/Resources/app.asar.unpacked/cli/bin/codebuddy";

export interface WorkBuddyBundle {
  executable: string;
  cli: string;
  installRoot?: string;
}

export interface WorkBuddyDiscoveryDependencies {
  readTextFile?: (candidate: string) => string | undefined;
  listSubdirectories?: (directory: string) => string[];
}

const MAX_ACTIVATION_RECORD_BYTES = 64 * 1024;
const WINDOWS_APP_EXECUTABLES = [
  "WorkBuddy-app.exe",
  "WorkBuddy AI-app.exe",
  "WorkBuddyAI-app.exe",
  "WorkBuddy.exe",
  "WorkBuddy AI.exe",
  "WorkBuddyAI.exe",
] as const;

const windowsRoots = [
  "${LOCALAPPDATA}/Programs/WorkBuddy AI",
  "${LOCALAPPDATA}/Programs/WorkBuddy",
  "${LOCALAPPDATA}/Programs/WorkBuddyAI",
  "${ProgramFiles}/WorkBuddy AI",
  "${ProgramFiles}/WorkBuddy",
  "${ProgramFiles}/WorkBuddyAI",
];
const macSpec: HarnessDiscoverySpec = {
  id: "workbuddy",
  command: "Electron",
  installRoots: {
    posix: [
      "/Applications/WorkBuddy AI.app/Contents/MacOS",
      "/Applications/WorkBuddy.app/Contents/MacOS",
      "~/Applications/WorkBuddy AI.app/Contents/MacOS",
      "~/Applications/WorkBuddy.app/Contents/MacOS",
    ],
  },
};

function readSmallTextFile(filePath: string): string | undefined {
  try {
    const metadata = statSync(filePath);
    if (!metadata.isFile() || metadata.size <= 0 || metadata.size > MAX_ACTIVATION_RECORD_BYTES) {
      return undefined;
    }
    return readFileSync(filePath, "utf8");
  } catch {
    return undefined;
  }
}

function isSafeVersionSegment(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._+-]*$/u.test(value) && !value.includes("..");
}

function uniqueStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (!value || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

function activationVersions(
  root: string,
  paths: ReturnType<typeof targetPath>,
  readTextFile: (candidate: string) => string | undefined,
): string[] {
  const content = readTextFile(paths.join(root, "activation.record"));
  if (!content) return [];
  const lines = content.split(/\r?\n/u).map((line) => line.trim());
  if (lines[0] !== "WB-ACTIVATION-1") return [];
  return uniqueStrings(
    [lines[3], lines[4]].filter((value): value is string =>
      Boolean(value && isSafeVersionSegment(value)),
    ),
  );
}

function resolveVersionedWindowsBundle(
  root: string,
  launcherBasename: string | undefined,
  paths: ReturnType<typeof targetPath>,
  isExecutable: (candidate: string) => boolean,
  dependencies: WorkBuddyDiscoveryDependencies,
): WorkBuddyBundle | undefined {
  const readTextFile = dependencies.readTextFile ?? readSmallTextFile;
  const listSubdirectories = dependencies.listSubdirectories ?? subdirectoryNames;
  const versionsDir = paths.join(root, "versions");
  const versions = uniqueStrings([
    ...activationVersions(root, paths, readTextFile),
    ...newestFirst(listSubdirectories(versionsDir).filter(isSafeVersionSegment)),
  ]);
  const stem = launcherBasename
    ? paths.basename(launcherBasename, paths.extname(launcherBasename))
    : undefined;
  const executableNames = uniqueStrings([
    ...(stem && launcherBasename ? [`${stem}-app.exe`, launcherBasename] : []),
    ...WINDOWS_APP_EXECUTABLES,
  ]);
  for (const version of versions) {
    const versionDir = paths.join(versionsDir, version);
    const cli = paths.join(versionDir, "resources", "app.asar.unpacked", "cli", "bin", "codebuddy");
    if (!isExecutable(cli)) continue;
    for (const name of executableNames) {
      const executable = paths.join(versionDir, name);
      if (isExecutable(executable)) return { executable, cli, installRoot: root };
    }
  }
  return undefined;
}

/** Resolve only within the selected installation; never search PATH or another installation. */
export function resolveWorkBuddyInstallDirectory(
  directory: string,
  environment: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  isExecutable: (candidate: string) => boolean,
  dependencies: WorkBuddyDiscoveryDependencies = {},
): WorkBuddyBundle | undefined {
  const paths = targetPath(platform);
  const entries =
    platform === "win32"
      ? [
          "WorkBuddy.exe",
          "WorkBuddy AI.exe",
          "WorkBuddyAI.exe",
          "WorkBuddy-app.exe",
          "WorkBuddy AI-app.exe",
          "WorkBuddyAI-app.exe",
        ]
      : platform === "darwin"
        ? [paths.join("Contents", "MacOS", "Electron")]
        : [];
  for (const entry of entries) {
    const bundle = resolveWorkBuddyBundle(
      environment,
      platform,
      isExecutable,
      paths.join(directory, entry),
      dependencies,
    );
    if (bundle) return bundle;
  }
  if (platform === "win32") {
    return resolveVersionedWindowsBundle(directory, undefined, paths, isExecutable, dependencies);
  }
  return undefined;
}

/** Discover app-owned runtime/script pairs; an unrelated PATH CodeBuddy is never a candidate. */
export function resolveWorkBuddyBundle(
  environment: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  isExecutable: (candidate: string) => boolean,
  explicitExecutable?: string,
  dependencies: WorkBuddyDiscoveryDependencies = {},
): WorkBuddyBundle | undefined {
  const specs: HarnessDiscoverySpec[] =
    platform === "darwin"
      ? [macSpec]
      : platform === "win32"
        ? ["WorkBuddy AI", "WorkBuddy", "WorkBuddyAI"].map((command) => ({
            id: "workbuddy",
            command,
            installRoots: { windows: windowsRoots },
          }))
        : [];
  const paths = targetPath(platform);
  const candidates = explicitExecutable
    ? [{ candidate: explicitExecutable, source: "configured" as const }]
    : specs.flatMap((spec) => harnessCandidates(spec, { environment, platform }));
  for (const { candidate, source } of candidates) {
    // A random Electron on PATH is not WorkBuddy; Windows .cmd shims are not Electron runtimes.
    if (platform === "darwin" && source !== "install-root" && !explicitExecutable) continue;
    if (platform === "win32" && paths.extname(candidate).toLowerCase() !== ".exe") continue;
    if (!isExecutable(candidate)) continue;
    const executableDir = paths.dirname(candidate);
    const resources =
      platform === "darwin"
        ? paths.resolve(executableDir, "..", "Resources")
        : paths.join(executableDir, "resources");
    const cli = paths.join(resources, "app.asar.unpacked", "cli", "bin", "codebuddy");
    if (isExecutable(cli)) {
      const installRoot =
        platform === "win32"
          ? paths.basename(paths.dirname(executableDir)).toLowerCase() === "versions"
            ? paths.dirname(paths.dirname(executableDir))
            : executableDir
          : undefined;
      return { executable: candidate, cli, ...(installRoot ? { installRoot } : {}) };
    }
    if (platform === "win32") {
      const versioned = resolveVersionedWindowsBundle(
        executableDir,
        paths.basename(candidate),
        paths,
        isExecutable,
        dependencies,
      );
      if (versioned) return versioned;
    }
  }
  return undefined;
}
