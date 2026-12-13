import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { HARNESS_STARTUP_INSTRUCTIONS_ENV } from "@codexhost/harness-adapter";

/** Cursor loads this always-apply rule from the session workspace on each process start. */
export const CURSOR_SESSION_TODO_RULE = path.join(
  ".cursor",
  "rules",
  "codexhost-session-todos.mdc",
);

function ruleFile(cwd: string): string {
  const root = path.resolve(cwd);
  const file = path.resolve(root, CURSOR_SESSION_TODO_RULE);
  const relative = path.relative(root, file);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Cursor startup rule escaped the session workspace");
  }
  return file;
}

function ruleText(instructions: string): string {
  return `---\nalwaysApply: true\n---\n\n${instructions}\n`;
}

/** Publish or remove the rule before Cursor starts, without writing the note into the user message. */
export async function syncCursorStartupRule(
  cwd: string,
  environment: NodeJS.ProcessEnv,
): Promise<void> {
  const file = ruleFile(cwd);
  const instructions = environment[HARNESS_STARTUP_INSTRUCTIONS_ENV]?.trim();
  if (!instructions) {
    await rm(file, { force: true });
    return;
  }
  const text = ruleText(instructions);
  if ((await readFile(file, "utf8").catch(() => "")) === text) return;
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, text, { flag: "wx" });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}
