import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

import { harnessIdSchema } from "@codexplus/shared-contracts";

import { runDelegationCli } from "../src/delegation-cli.js";
import { compactDelegationOutput } from "../src/delegation-cli-output.js";
import { textDelegationOutput } from "../src/delegation-cli-text.js";
import { DelegationControlRegistry } from "../src/delegation-control-registry.js";
import {
  DELEGATION_RUNTIME_ENDPOINT_ENV,
  DELEGATION_RUNTIME_TOKEN_ENV,
  type DelegationControlRegistration,
  type DelegationThreadSnapshot,
} from "../src/delegation-types.js";
import { readWorkspaceChanges } from "../src/delegation-workspace-changes.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function git(cwd: string, args: string[]): void {
  execFileSync("git", ["-C", cwd, ...args], { stdio: "ignore", windowsHide: true });
}

async function createTempRepo(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "codexplus-changes-"));
  tempDirs.push(dir);
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test"]);
  await writeFile(path.join(dir, "tracked.txt"), "v1\n", "utf8");
  await writeFile(path.join(dir, "staged.txt"), "v1\n", "utf8");
  git(dir, ["add", "tracked.txt", "staged.txt"]);
  git(dir, ["commit", "-m", "initial"]);
  return dir;
}

describe("readWorkspaceChanges", () => {
  it("reports branch, head, staged, modified, and untracked files with truncation bound", async () => {
    const repo = await createTempRepo();
    await writeFile(path.join(repo, "tracked.txt"), "v2\n", "utf8");
    await writeFile(path.join(repo, "staged.txt"), "v2\n", "utf8");
    git(repo, ["add", "staged.txt"]);
    await writeFile(path.join(repo, "new-file.txt"), "hello\n", "utf8");

    const changes = await readWorkspaceChanges(repo);
    expect(changes).toMatchObject({
      available: true,
      cwd: repo,
      branch: "main",
      staged: ["staged.txt"],
      modified: ["tracked.txt"],
      untracked: ["new-file.txt"],
    });
    expect(changes.head).toMatch(/^[0-9a-f]{7,}$/u);
    expect(changes.truncated).toBeUndefined();

    const capped = await readWorkspaceChanges(repo, { maxPaths: 2 });
    expect(capped.truncated).toBe(true);
    expect(
      (capped.staged?.length ?? 0) +
        (capped.modified?.length ?? 0) +
        (capped.untracked?.length ?? 0),
    ).toBe(2);
  });

  it("reports available=false for missing or non-Git directories without throwing", async () => {
    const nonGit = await mkdtemp(path.join(os.tmpdir(), "codexplus-nongit-"));
    tempDirs.push(nonGit);
    expect(await readWorkspaceChanges(undefined)).toMatchObject({ available: false });
    expect(await readWorkspaceChanges(nonGit)).toMatchObject({
      available: false,
      cwd: nonGit,
    });
  });

  it("attaches workspaceChanges via registry.read(includeChanges=true) and CLI --changes", async () => {
    const repo = await createTempRepo();
    await writeFile(path.join(repo, "extra.txt"), "x\n", "utf8");

    const snapshot: DelegationThreadSnapshot = {
      threadId: "child-1",
      harnessId: "pi",
      cwd: repo,
      status: "completed",
      turn: { turnId: "t1", status: "completed" },
      progress: [],
      result: { availability: "available", text: "done" },
    };
    const registration: DelegationControlRegistration = {
      listHarnesses: vi.fn(async () => ({
        harnesses: [harnessIdSchema.parse("codex"), harnessIdSchema.parse("pi")],
      })),
      inspect: vi.fn(),
      start: vi.fn(),
      send: vi.fn(),
      cancel: vi.fn(),
      read: vi.fn(async () => snapshot),
      wait: vi.fn(),
      answer: vi.fn(),
      list: vi.fn(async () => ({ threads: [], nextCursor: null })),
      canHandleStart: () => true,
      ownsThread: (id) => id === "child-1",
    };

    const registry = new DelegationControlRegistry();
    registry.register(registration);
    const plain = await registry.read({ threadId: "child-1", view: "result" });
    expect(plain.workspaceChanges).toBeUndefined();

    const enriched = await registry.read({
      threadId: "child-1",
      view: "result",
      includeChanges: true,
    });
    expect(enriched.workspaceChanges).toMatchObject({
      available: true,
      branch: "main",
      untracked: ["extra.txt"],
    });
    expect(compactDelegationOutput("thread read", enriched, "result")).toMatchObject({
      workspaceChanges: { available: true, untracked: ["extra.txt"] },
    });
    expect(textDelegationOutput("thread read", enriched, "result")).toContain(
      "workspaceChanges.untracked.0: extra.txt",
    );

    const output = new PassThrough();
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(enriched)));
    const code = await runDelegationCli({
      arguments: ["thread", "read", "child-1", "--changes"],
      environment: {
        [DELEGATION_RUNTIME_ENDPOINT_ENV]: "http://127.0.0.1:4321",
        [DELEGATION_RUNTIME_TOKEN_ENV]: "token",
      },
      output,
      fetchImpl,
    });
    expect(code).toBe(0);
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toEqual({
      threadId: "child-1",
      includeChanges: true,
      view: "result",
    });
    registry.close();
  });
});
