import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { ClaudeAccountStore } from "../src/accounts.js";

const tempRoots: string[] = [];

function makeTempRoot(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "codexhost-claude-accounts-"));
  tempRoots.push(dir);
  return dir;
}

function writeSignedClaudeConfig(dir: string, email: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, ".claude.json"),
    JSON.stringify({ oauthAccount: { emailAddress: email } }),
    "utf8",
  );
}

afterEach(() => {
  for (const dir of tempRoots.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("ClaudeAccountStore", () => {
  it("adopts ~/.claude, isolates added accounts via CLAUDE_CONFIG_DIR, and preserves ~/.claude on remove", async () => {
    const root = makeTempRoot();
    const adopted = path.join(root, ".claude");
    writeSignedClaudeConfig(adopted, "alice@example.com");

    const store = new ClaudeAccountStore(path.join(root, "data"), adopted);
    expect(await store.list()).toEqual([
      {
        id: "adopted",
        label: "alice@example.com",
        signedIn: true,
        current: true,
        removable: false,
      },
    ]);
    expect(store.environment()).toEqual({});

    const launchedDirs: string[] = [];
    const fakeLaunch = ((
      _cmd: string,
      _args: readonly string[],
      options?: { env?: NodeJS.ProcessEnv },
    ) => {
      if (options?.env?.CLAUDE_CONFIG_DIR) launchedDirs.push(options.env.CLAUDE_CONFIG_DIR);
      return { unref() {} };
    }) as never;

    await store.beginLogin("claude", {}, fakeLaunch);
    const afterAdd = await store.list();
    expect(afterAdd).toHaveLength(2);
    const added = afterAdd.find((entry) => entry.id !== "adopted")!;
    expect(added.signedIn).toBe(false);
    expect(added.current).toBe(false);

    writeSignedClaudeConfig(launchedDirs[0]!, "bob@example.com");
    await store.select(added.id);
    expect(store.environment()).toEqual({ CLAUDE_CONFIG_DIR: launchedDirs[0] });
    expect((await store.list()).find((entry) => entry.id === added.id)).toMatchObject({
      label: "bob@example.com",
      signedIn: true,
      current: true,
    });

    await store.remove(added.id);
    expect(existsSync(launchedDirs[0]!)).toBe(false);
    expect(existsSync(path.join(adopted, ".claude.json"))).toBe(true);
  });
});
