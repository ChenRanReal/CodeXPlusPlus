import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { HARNESS_STARTUP_INSTRUCTIONS_ENV } from "@codexhost/harness-adapter";
import { afterEach, describe, expect, it } from "vitest";

import { CURSOR_SESSION_TODO_RULE, syncCursorStartupRule } from "../src/cursor-startup-rule.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function workspace(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "cursor-startup-rule-"));
  roots.push(root);
  return root;
}

describe("Cursor session todo rule", () => {
  it("publishes the current note and removes it when recording is off", async () => {
    const cwd = await workspace();
    const note = "Record follow-up session todos with user_todo_add.";
    await syncCursorStartupRule(cwd, { [HARNESS_STARTUP_INSTRUCTIONS_ENV]: `  ${note}  ` });
    const file = path.join(cwd, CURSOR_SESSION_TODO_RULE);
    const text = await readFile(file, "utf8");
    expect(text).toContain("alwaysApply: true");
    expect(text).toContain(note);
    expect(text.startsWith("---\n")).toBe(true);

    await mkdir(path.dirname(file), { recursive: true });
    const other = path.join(path.dirname(file), "project.mdc");
    await writeFile(other, "keep\n");
    await syncCursorStartupRule(cwd, {});
    await expect(readFile(file, "utf8")).rejects.toThrow();
    expect(await readFile(other, "utf8")).toBe("keep\n");
  });
});
