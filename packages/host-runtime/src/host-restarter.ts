import { spawn } from "node:child_process";
import path from "node:path";
import type { HostRestartResult } from "@codexhost/shared-contracts";

const DETACH_TIMEOUT_MS = 15_000;
const OUTPUT_LIMIT = 16 * 1024;

export interface HostRestarter {
  restart(): Promise<HostRestartResult>;
}

export interface CreateHostRestarterOptions {
  environment: NodeJS.ProcessEnv;
  nodePath?: string;
  spawnProcess?: typeof spawn;
}

/**
 * The native Launcher owns stopping Desktop + Host and relaunching them outside
 * the Host's process supervision job.
 */
export function createHostRestarter(
  environmentOrOptions: NodeJS.ProcessEnv | CreateHostRestarterOptions,
): HostRestarter | undefined {
  const options: CreateHostRestarterOptions =
    "environment" in environmentOrOptions &&
    typeof environmentOrOptions.environment === "object" &&
    environmentOrOptions.environment !== null
      ? (environmentOrOptions as CreateHostRestarterOptions)
      : { environment: environmentOrOptions as NodeJS.ProcessEnv };
  const environment = options.environment;
  const launcher = environment.CODEXHOST_LAUNCHER_EXECUTABLE;
  if (!launcher || !path.isAbsolute(launcher) || environment.CODEXHOST_REMOTE_SSH_MANAGED === "1") {
    return undefined;
  }
  const spawnProcess = options.spawnProcess ?? spawn;
  let active: Promise<HostRestartResult> | null = null;
  return {
    restart() {
      if (active) return active;
      const args = ["restart", "--detach"];
      const dataDirectory = environment.CODEXHOST_DATA_DIR;
      if (dataDirectory && path.isAbsolute(dataDirectory)) {
        args.push("--data", dataDirectory);
      }
      const node = environment.CODEXHOST_HOST_NODE_PATH ?? options.nodePath ?? process.execPath;
      if (node && path.isAbsolute(node)) {
        args.push("--node", node);
      }
      const runtime = environment.CODEXHOST_HOST_RUNTIME_PATH;
      if (runtime && path.isAbsolute(runtime)) {
        args.push("--host-runtime", runtime);
      }
      const operation = new Promise<HostRestartResult>((resolve, reject) => {
        const child = spawnProcess(launcher, args, {
          env: environment,
          stdio: ["ignore", "ignore", "pipe"],
          windowsHide: true,
        });
        let stderr = "";
        child.stderr?.on("data", (chunk: Buffer) => {
          stderr = (stderr + chunk.toString("utf8")).slice(-OUTPUT_LIMIT);
        });
        const timer = setTimeout(() => {
          child.kill();
          reject(new Error("The restart handoff timed out"));
        }, DETACH_TIMEOUT_MS);
        child.once("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.once("close", (code) => {
          clearTimeout(timer);
          if (code === 0) {
            resolve({ restarting: true });
            return;
          }
          const detail = stderr.trim().split(/\r?\n/u).at(-1);
          reject(
            new Error(detail || `codexhost restart could not be started (${code ?? "error"})`),
          );
        });
      }).catch((error: unknown) => {
        active = null;
        throw error;
      });
      active = operation;
      return operation;
    },
  };
}
