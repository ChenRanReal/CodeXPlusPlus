import { spawn } from "node:child_process";
import path from "node:path";
import { appLoginStateSchema, type AppLoginState } from "@codexplus/shared-contracts";

const OUTPUT_LIMIT = 16 * 1024;
const COMMAND_TIMEOUT_MS = 15_000;

/** Reads and changes the login item that opens CodeX++ for the current user. */
export interface HostAppLogin {
  read(): Promise<AppLoginState>;
  setEnabled(enabled: boolean): Promise<AppLoginState>;
}

export interface CreateHostAppLoginOptions {
  environment: NodeJS.ProcessEnv;
  spawnProcess?: typeof spawn;
}

/**
 * The native Launcher owns the platform login entry. The Host never writes the
 * registry, LaunchAgent, or systemd unit itself.
 */
export function createHostAppLogin(
  environmentOrOptions: NodeJS.ProcessEnv | CreateHostAppLoginOptions,
): HostAppLogin | undefined {
  const options: CreateHostAppLoginOptions =
    "environment" in environmentOrOptions &&
    typeof environmentOrOptions.environment === "object" &&
    environmentOrOptions.environment !== null
      ? (environmentOrOptions as CreateHostAppLoginOptions)
      : { environment: environmentOrOptions as NodeJS.ProcessEnv };
  const environment = options.environment;
  const launcher = environment.CODEXPLUS_LAUNCHER_EXECUTABLE;
  if (!launcher || !path.isAbsolute(launcher) || environment.CODEXPLUS_REMOTE_SSH_MANAGED === "1") {
    return undefined;
  }
  const spawnProcess = options.spawnProcess ?? spawn;

  const run = (args: readonly string[]): Promise<string> =>
    new Promise((resolve, reject) => {
      const child = spawnProcess(launcher, [...args], {
        env: environment,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      let stdout = "";
      let stderr = "";
      child.stdout?.on("data", (chunk: Buffer) => {
        stdout = (stdout + chunk.toString("utf8")).slice(-OUTPUT_LIMIT);
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr = (stderr + chunk.toString("utf8")).slice(-OUTPUT_LIMIT);
      });
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error("The login startup operation timed out"));
      }, COMMAND_TIMEOUT_MS);
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        if (code === 0) {
          resolve(stdout);
          return;
        }
        const detail = stderr
          .split(/\r?\n/u)
          .map((line) => line.trim())
          .filter(Boolean)
          .at(-1);
        reject(
          new Error(detail || `codexplus autostart could not be changed (${code ?? "error"})`),
        );
      });
    });

  const read = async (): Promise<AppLoginState> => {
    const output = await run(["autostart", "app-status", "--json"]);
    return appLoginStateSchema.parse(JSON.parse(output.trim()));
  };

  return {
    read,
    async setEnabled(enabled) {
      await run(["autostart", enabled ? "app-on" : "app-off"]);
      return read();
    },
  };
}
