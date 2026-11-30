import { execFile } from "node:child_process";
import { promisify } from "node:util";

import type { DelegationWorkspaceChanges } from "./delegation-types.js";

const execFileAsync = promisify(execFile);

export const MAX_WORKSPACE_CHANGE_PATHS = 200;

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(
    "git",
    [
      "--no-optional-locks",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.quotepath=false",
      "-C",
      cwd,
      ...args,
    ],
    { timeout: 10_000, maxBuffer: 1_048_576, windowsHide: true },
  );
  return stdout;
}

function unquotePorcelainPath(raw: string): string {
  const trimmed = raw.trim();
  const renamed = trimmed.includes(" -> ") ? (trimmed.split(" -> ").at(-1) ?? trimmed) : trimmed;
  return renamed.startsWith('"') && renamed.endsWith('"') ? renamed.slice(1, -1) : renamed;
}

/**
 * Inspects a local Thread workspace's Git working tree state in read-only mode.
 * Never throws on missing or non-Git directories; reports `available: false` instead.
 */
export async function readWorkspaceChanges(
  cwd: string | undefined,
  options: { maxPaths?: number } = {},
): Promise<DelegationWorkspaceChanges> {
  if (!cwd || !cwd.trim()) {
    return { available: false, reason: "Thread workspace path is unavailable" };
  }
  const maxPaths = options.maxPaths ?? MAX_WORKSPACE_CHANGE_PATHS;
  try {
    await git(cwd, ["rev-parse", "--show-toplevel"]);
  } catch {
    return { available: false, cwd, reason: "Thread workspace is not a Git working tree" };
  }

  const [branch, head, statusOutput] = await Promise.all([
    git(cwd, ["symbolic-ref", "--short", "HEAD"])
      .then((value) => value.trim() || null)
      .catch(() => null),
    git(cwd, ["rev-parse", "--short", "HEAD"])
      .then((value) => value.trim() || undefined)
      .catch(() => undefined),
    git(cwd, ["status", "--porcelain=v1", "-uall"]),
  ]);

  const staged: string[] = [];
  const modified: string[] = [];
  const untracked: string[] = [];
  let total = 0;
  let truncated = false;

  const pushBounded = (bucket: string[], entry: string) => {
    if (total >= maxPaths) {
      truncated = true;
      return;
    }
    bucket.push(entry);
    total += 1;
  };

  for (const line of statusOutput.split(/\r?\n/u)) {
    if (line.length < 4) continue;
    const indexStatus = line[0] ?? " ";
    const worktreeStatus = line[1] ?? " ";
    const filePath = unquotePorcelainPath(line.slice(3));
    if (!filePath) continue;
    if (indexStatus === "?" && worktreeStatus === "?") {
      pushBounded(untracked, filePath);
      continue;
    }
    if (indexStatus !== " ") pushBounded(staged, filePath);
    if (worktreeStatus !== " ") pushBounded(modified, filePath);
  }

  return {
    available: true,
    cwd,
    branch,
    ...(head ? { head } : {}),
    staged,
    modified,
    untracked,
    ...(truncated ? { truncated: true } : {}),
  };
}
