import { EventEmitter } from "node:events";
import path from "node:path";
import type { ChildProcess } from "node:child_process";
import { PassThrough } from "node:stream";

import { describe, expect, it, vi } from "vitest";

import {
  createLauncherNotifier,
  formatHarnessAutoUpdateDesktopNotification,
} from "../src/launcher-notifier.js";

type SpawnLauncher = NonNullable<Parameters<typeof createLauncherNotifier>[1]>;

function childThatExits(code?: number): ChildProcess {
  const child = new EventEmitter() as ChildProcess;
  Object.assign(child, { stdin: new PassThrough(), kill: vi.fn(() => true) });
  if (code !== undefined) queueMicrotask(() => child.emit("exit", code, null));
  return child;
}

describe("Launcher OS notifier", () => {
  it("sends a JSON notification payload to the native Launcher with scrubbed environment", async () => {
    const launcher = path.resolve("fixture-codexplus");
    const child = childThatExits(0);
    let input = "";
    child.stdin?.on("data", (chunk) => (input += chunk.toString()));
    const spawnLauncher = vi.fn<SpawnLauncher>(() => child);
    const notify = createLauncherNotifier(
      {
        CODEXPLUS_LAUNCHER_EXECUTABLE: launcher,
        CODEXPLUS_CONTROL_NONCE: "secret",
        CODEX_CLI_PATH: "secret",
        SystemRoot: String.raw`C:\Windows`,
      },
      spawnLauncher,
    );

    await expect(
      notify?.({ title: "CLI 自动更新", body: "已更新 Claude Code、TRAE" }),
    ).resolves.toBeUndefined();
    expect(spawnLauncher).toHaveBeenCalledWith(launcher, ["notify"], {
      env: { SystemRoot: String.raw`C:\Windows` },
      stdio: ["pipe", "ignore", "ignore"],
      windowsHide: true,
    });
    expect(JSON.parse(input)).toEqual({
      title: "CLI 自动更新",
      body: "已更新 Claude Code、TRAE",
    });
  });

  it("stays disabled for remote hosts or relative launcher paths and rejects empty text", async () => {
    const launcher = path.resolve("fixture-codexplus");
    expect(
      createLauncherNotifier({
        CODEXPLUS_LAUNCHER_EXECUTABLE: launcher,
        CODEXPLUS_REMOTE_SSH_MANAGED: "1",
      }),
    ).toBeUndefined();
    expect(createLauncherNotifier({ CODEXPLUS_LAUNCHER_EXECUTABLE: "relative" })).toBeUndefined();
    const notify = createLauncherNotifier(
      { CODEXPLUS_LAUNCHER_EXECUTABLE: launcher },
      vi.fn(() => childThatExits(0)),
    );
    await expect(notify?.({ title: " ", body: "ok" })).rejects.toThrow("non-empty");
  });

  it("formats CLI auto-update notifications by locale", () => {
    expect(
      formatHarnessAutoUpdateDesktopNotification({ updated: [], failed: [] }, "zh-CN"),
    ).toBeNull();
    expect(
      formatHarnessAutoUpdateDesktopNotification({ updated: ["Pi", "Grok"], failed: [] }, "zh-CN"),
    ).toEqual({
      title: "CLI 自动更新",
      body: "已更新 Pi、Grok",
    });
    expect(
      formatHarnessAutoUpdateDesktopNotification({ updated: ["Pi"], failed: ["Grok"] }, "zh-TW"),
    ).toEqual({
      title: "CLI 自動更新",
      body: "已更新 Pi。Grok 更新失敗。",
    });
    expect(
      formatHarnessAutoUpdateDesktopNotification({ updated: [], failed: ["Grok"] }, "en-US"),
    ).toEqual({
      title: "CLI auto-update",
      body: "Grok failed to update",
    });
  });
});
