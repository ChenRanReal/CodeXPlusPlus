import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { CODEXPLUS_DELEGATION_SKILL, installDelegationSkills } from "../src/delegation-skill.js";

async function home(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), "codexplus-skill-test-"));
}

function paths(root: string): string[] {
  return [
    path.join(root, ".agents", "skills", "codexplus-delegation", "SKILL.md"),
    path.join(root, ".claude", "skills", "codexplus-delegation", "SKILL.md"),
  ];
}

describe("delegation Skill installation", () => {
  it("atomically installs identical managed copies", async () => {
    const root = await home();
    const results = await installDelegationSkills({ homeDirectory: root });
    expect(results.map((result) => result.status)).toEqual(["installed", "installed"]);
    const [agents, claude] = await Promise.all(paths(root).map((file) => readFile(file, "utf8")));
    expect(agents).toBe(CODEXPLUS_DELEGATION_SKILL);
    expect(claude).toBe(agents);
  });

  it("does not rewrite copies already at the current version", async () => {
    const root = await home();
    await installDelegationSkills({ homeDirectory: root });
    const file = paths(root)[0];
    if (!file) throw new Error("Missing Skill destination");
    const before = await stat(file);
    const results = await installDelegationSkills({ homeDirectory: root });
    const after = await stat(file);
    expect(results.map((result) => result.status)).toEqual(["current", "current"]);
    expect(after.mtimeMs).toBe(before.mtimeMs);
  });

  it("updates copies whose digest matches a previous managed version", async () => {
    const root = await home();
    const previous = "---\nname: codexplus-delegation\nversion: 0\n---\nold\n";
    const destinations = paths(root);
    for (const destination of destinations) {
      await import("node:fs/promises").then(({ mkdir }) =>
        mkdir(path.dirname(destination), { recursive: true }),
      );
      await writeFile(destination, previous, "utf8");
    }
    const { createHash } = await import("node:crypto");
    const results = await installDelegationSkills({
      homeDirectory: root,
      previousManagedDigests: [createHash("sha256").update(previous).digest("hex")],
    });
    expect(results.map((result) => result.status)).toEqual(["updated", "updated"]);
    await expect(readFile(destinations[0] ?? "", "utf8")).resolves.toBe(CODEXPLUS_DELEGATION_SKILL);
  });

  it.each([
    ["v16 Skill before file-input and retry safety guidance", "codexplus-delegation-v16.md"],
    ["v15 Skill with broad delegation triggers", "codexplus-delegation-v15.md"],
    ["upstream v14 Skill with split CLI help", "codexplus-delegation-v14.md"],
    ["fork v13 Skill with question instructions", "codexplus-delegation-fork-v13.md"],
    ["v4 Skill shipped in v0.4.0-v0.6.0", "codexplus-delegation-v4.md"],
    ["v8 Skill that ran codexplus from PATH", "codexplus-delegation-v8.md"],
    ["v9 Skill without child-session name guidance", "codexplus-delegation-v9.md"],
    ["v10 Skill without external-client credentials", "codexplus-delegation-v10.md"],
  ])("updates the %s", async (_name, fixture) => {
    const root = await home();
    const shipped = await readFile(new URL(`./fixtures/${fixture}`, import.meta.url), "utf8");
    const destinations = paths(root);
    for (const destination of destinations) {
      await mkdir(path.dirname(destination), { recursive: true });
      await writeFile(destination, shipped, "utf8");
    }
    const results = await installDelegationSkills({ homeDirectory: root });
    expect(results.map((result) => result.status)).toEqual(["updated", "updated"]);
    for (const destination of destinations) {
      await expect(readFile(destination, "utf8")).resolves.toBe(CODEXPLUS_DELEGATION_SKILL);
    }
  });

  it("preserves a user-modified copy while independently installing the other destination", async () => {
    const root = await home();
    const [agents] = paths(root);
    if (!agents) throw new Error("Missing Agent Skill destination");
    await import("node:fs/promises").then(({ mkdir }) =>
      mkdir(path.dirname(agents), { recursive: true }),
    );
    const edited =
      (await readFile(new URL("./fixtures/codexplus-delegation-v14.md", import.meta.url), "utf8")) +
      "\nUser instructions\n";
    await writeFile(agents, edited, "utf8");
    const results = await installDelegationSkills({ homeDirectory: root });
    expect(results.map((result) => result.status)).toEqual(["conflict", "installed"]);
    await expect(readFile(agents, "utf8")).resolves.toBe(edited);
  });

  it("briefly explains external integration and credentials without replacing Host access", () => {
    expect(CODEXPLUS_DELEGATION_SKILL).toContain("suggest the external CLI, HTTP or MCP");
    expect(CODEXPLUS_DELEGATION_SKILL).toContain("~/.codexplus/cli-credentials.json");
    expect(CODEXPLUS_DELEGATION_SKILL).toContain("same-user CLI calls read them automatically");
    expect(CODEXPLUS_DELEGATION_SKILL).toContain("Authorization: Bearer <token>");
    expect(CODEXPLUS_DELEGATION_SKILL).toContain("codexplus client add <name>");
    expect(CODEXPLUS_DELEGATION_SKILL).toContain(
      "Host-started sessions keep their injected credentials",
    );
  });

  it("uses existing Threads directly and keeps viewing requests read-only", () => {
    expect(CODEXPLUS_DELEGATION_SKILL).toContain("For a new delegation, create an independent");
    expect(CODEXPLUS_DELEGATION_SKILL).toContain("operate on that Thread directly");
    expect(CODEXPLUS_DELEGATION_SKILL).toContain("is ambiguous, ask the user to identify it");
    expect(CODEXPLUS_DELEGATION_SKILL).toContain("session read-only");
    expect(CODEXPLUS_DELEGATION_SKILL).toContain("short task name that tells it apart");
  });

  it("scopes delegation requests to CodeX++ and points execution to the authoritative help", () => {
    expect(CODEXPLUS_DELEGATION_SKILL).toContain("version: 20");
    expect(CODEXPLUS_DELEGATION_SKILL).toContain("task add --title");
    expect(CODEXPLUS_DELEGATION_SKILL).toContain("workflow run --template <id>");
    expect(CODEXPLUS_DELEGATION_SKILL).toContain("write the text to a UTF-8 file");
    expect(CODEXPLUS_DELEGATION_SKILL).toContain("instead of shell heredocs");
    expect(CODEXPLUS_DELEGATION_SKILL).toContain("never start a duplicate task");
    expect(CODEXPLUS_DELEGATION_SKILL).toContain("Use in a CodeX++-managed session");
    expect(CODEXPLUS_DELEGATION_SKILL).toContain(
      "when the user explicitly requests\n  delegation or Thread operations through the codexplus CLI bridge",
    );
    expect(CODEXPLUS_DELEGATION_SKILL).toContain("tasks to other coding agents (including @agent)");
    expect(CODEXPLUS_DELEGATION_SKILL).toContain("content, progress, or results");
    expect(CODEXPLUS_DELEGATION_SKILL).toContain("Not for recapping the current conversation");
    expect(CODEXPLUS_DELEGATION_SKILL).toContain('"$CODEXPLUS_CLI_PATH" delegate --help');
    expect(CODEXPLUS_DELEGATION_SKILL).toContain("& $env:CODEXPLUS_CLI_PATH delegate --help");
    expect(CODEXPLUS_DELEGATION_SKILL).toContain('"%CODEXPLUS_CLI_PATH%" delegate --help');
    expect(CODEXPLUS_DELEGATION_SKILL).toContain("If CODEXPLUS_CLI_PATH is unset, try");
    expect(CODEXPLUS_DELEGATION_SKILL).not.toContain("CODEXPLUS_CLI_NODE_PATH");
    expect(CODEXPLUS_DELEGATION_SKILL).toContain("send a follow-up");
    expect(CODEXPLUS_DELEGATION_SKILL).toContain("cancel,");
    expect(CODEXPLUS_DELEGATION_SKILL).not.toContain("--timeout-ms");
  });

  it("teaches the pending-Question read, answer, and re-watch workflow", () => {
    expect(CODEXPLUS_DELEGATION_SKILL).toContain("answer a pending question");
    expect(CODEXPLUS_DELEGATION_SKILL).toContain("stops or needs input");
    expect(CODEXPLUS_DELEGATION_SKILL).toContain("follow the answer command's help");
    expect(CODEXPLUS_DELEGATION_SKILL).toContain("After answering, read or watch again");
    expect(CODEXPLUS_DELEGATION_SKILL).toContain("additional authorization belong to");
    expect(CODEXPLUS_DELEGATION_SKILL).not.toContain("--answers-file");
    expect(CODEXPLUS_DELEGATION_SKILL).not.toContain("pendingQuestions");
  });
});
