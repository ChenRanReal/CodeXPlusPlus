import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import type { HarnessLocalNotification } from "@codexplus/harness-adapter/plugin";
import type { HarnessAutoUpdateCompleted } from "@codexplus/shared-contracts";

type SpawnLauncher = (
  command: string,
  arguments_: string[],
  options: {
    env: NodeJS.ProcessEnv;
    stdio: ["pipe", "ignore", "ignore"];
    windowsHide: true;
  },
) => ChildProcess;

const NOTIFY_TIMEOUT_MS = 10_000;

function notificationLocaleFamily(locale?: string): "zh-Hant" | "zh-Hans" | "en" {
  const normalized = (locale ?? Intl.DateTimeFormat().resolvedOptions().locale)
    .toLowerCase()
    .replaceAll("_", "-");
  if (!normalized.startsWith("zh")) return "en";
  if (
    normalized.startsWith("zh-tw") ||
    normalized.startsWith("zh-hk") ||
    normalized.startsWith("zh-mo") ||
    normalized.includes("-hant")
  ) {
    return "zh-Hant";
  }
  return "zh-Hans";
}

/** Formats an OS notification center message for completed CLI auto-updates. */
export function formatHarnessAutoUpdateDesktopNotification(
  result: HarnessAutoUpdateCompleted,
  locale?: string,
): HarnessLocalNotification | null {
  if (!result.updated.length && !result.failed.length) return null;
  const family = notificationLocaleFamily(locale);
  const join = (names: readonly string[]) => names.join(family === "en" ? ", " : "、");
  const updated = join(result.updated);
  const failed = join(result.failed);
  if (family === "zh-Hant") {
    return {
      title: "CLI 自動更新",
      body:
        updated && failed
          ? `已更新 ${updated}。${failed} 更新失敗。`
          : updated
            ? `已更新 ${updated}`
            : `${failed} 更新失敗`,
    };
  }
  if (family === "zh-Hans") {
    return {
      title: "CLI 自动更新",
      body:
        updated && failed
          ? `已更新 ${updated}。${failed} 更新失败。`
          : updated
            ? `已更新 ${updated}`
            : `${failed} 更新失败`,
    };
  }
  return {
    title: "CLI auto-update",
    body:
      updated && failed
        ? `Updated ${updated}. ${failed} failed.`
        : updated
          ? `Updated ${updated}`
          : `${failed} failed to update`,
  };
}

/** Sends OS notification center alerts through the native Launcher. */
export function createLauncherNotifier(
  environment: NodeJS.ProcessEnv,
  spawnLauncher: SpawnLauncher = (command, arguments_, options) =>
    spawn(command, arguments_, options),
): ((notification: HarnessLocalNotification) => Promise<void>) | undefined {
  if (environment.CODEXPLUS_REMOTE_SSH_MANAGED === "1") return undefined;
  const launcher = environment.CODEXPLUS_LAUNCHER_EXECUTABLE;
  if (!launcher || !path.isAbsolute(launcher)) return undefined;
  const launcherEnvironment = Object.fromEntries(
    Object.entries(environment).filter(([name]) => {
      const normalized = name.toUpperCase();
      return normalized !== "CODEX_CLI_PATH" && !normalized.startsWith("CODEXPLUS_");
    }),
  );

  return (notification) => {
    const title = notification.title.trim();
    const body = notification.body.trim();
    if (!title || !body) {
      return Promise.reject(new Error("Desktop notification requires a non-empty title and body"));
    }

    return new Promise<void>((resolve, reject) => {
      let child: ChildProcess;
      try {
        child = spawnLauncher(launcher, ["notify"], {
          env: launcherEnvironment,
          stdio: ["pipe", "ignore", "ignore"],
          windowsHide: true,
        });
      } catch {
        reject(new Error("codexplus native notifier could not start"));
        return;
      }
      let settled = false;
      const finish = (error?: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        child.off("error", onError);
        child.off("exit", onExit);
        if (error) reject(error);
        else resolve();
      };
      const onError = (): void => finish(new Error("codexplus native notifier failed"));
      const onExit = (code: number | null): void =>
        finish(code === 0 ? undefined : new Error("codexplus native notifier failed"));
      const timeout = setTimeout(() => {
        child.kill();
        finish(new Error("codexplus native notifier timed out"));
      }, NOTIFY_TIMEOUT_MS);
      child.once("error", onError);
      child.once("exit", onExit);
      if (!child.stdin) {
        child.kill();
        finish(new Error("codexplus native notifier failed"));
        return;
      }
      child.stdin.once("error", onError);
      child.stdin.end(JSON.stringify({ title, body }));
    });
  };
}
