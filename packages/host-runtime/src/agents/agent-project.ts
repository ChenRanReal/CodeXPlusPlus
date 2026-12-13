import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(
    "git",
    ["--no-optional-locks", "-c", "core.fsmonitor=false", "-C", cwd, ...args],
    { timeout: 30_000, maxBuffer: 1_048_576, windowsHide: true },
  );
  return stdout.trim();
}

/**
 * The project a directory's memory entries are kept under: its repository's main checkout, so a
 * linked worktree sits with the repository it belongs to. A folder outside Git is its own project.
 *
 * Returns null when the directory is not a Git working tree; the caller then files entries under
 * the resolved folder itself.
 */
export async function mainCheckout(directory: string): Promise<string | null> {
  let root: string;
  try {
    root = await git(directory, ["rev-parse", "--show-toplevel"]);
  } catch {
    // Not a repository, or no Git to ask: the folder is its own project.
    return null;
  }
  try {
    // The first entry is the main working tree, even when the directory is a linked worktree.
    const listed = await git(root, ["worktree", "list", "--porcelain", "-z"]);
    const main = listed.split("\0")[0]?.slice("worktree ".length);
    if (main && path.isAbsolute(main)) return main;
  } catch {
    // An older Git that cannot list worktrees still answers --show-toplevel.
  }
  return path.isAbsolute(root) ? root : null;
}
