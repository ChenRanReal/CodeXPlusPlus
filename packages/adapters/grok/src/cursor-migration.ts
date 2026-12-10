import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

import { environmentValue, runInstallationCommand } from "@codexhost/harness-discovery";

import { resolveGrokExecutable } from "./command.js";

/** Checks that the Cursor migration is active and the selected Grok launcher is unified. */
export async function isCursorMigrationActive(environment: NodeJS.ProcessEnv): Promise<boolean> {
  if (environmentValue(environment, "CODEXHOST_CURSOR_COMMAND")?.trim()) return false;
  const home =
    environmentValue(environment, "HOME") ??
    environmentValue(environment, "USERPROFILE") ??
    homedir();
  try {
    const state: unknown = JSON.parse(
      await readFile(path.join(home, ".cursor", "grok-switch.json"), "utf8"),
    );
    if (
      typeof state !== "object" ||
      !state ||
      !("provider" in state) ||
      state.provider !== "cursor-cli" ||
      !("state" in state) ||
      state.state !== "active"
    ) {
      return false;
    }
    const executable = resolveGrokExecutable({ environment });
    const version = await runInstallationCommand(executable, ["--version"], environment, 3_000);
    return /^grok\s+2\.\S+.*\[unified\]$/imu.test(version);
  } catch {
    return false;
  }
}
