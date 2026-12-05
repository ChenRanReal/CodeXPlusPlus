import { EventEmitter } from "node:events";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { createHostRestarter } from "../src/host-restarter.js";

const launcher = path.resolve("installation/bin/codexhost");
const dataDirectory = path.resolve("data");
const nodePath = path.resolve("runtime/node");
const runtimePath = path.resolve("app/host-runtime.mjs");

function fakeChild(code: number, stderr = "") {
  const process = Object.assign(new EventEmitter(), {
    stderr: new PassThrough(),
    kill: vi.fn(),
  });
  setImmediate(() => {
    process.stderr.end(stderr);
    process.emit("close", code);
  });
  return process;
}

describe("Host restarter", () => {
  it("delegates detached restart to the native Launcher with Host paths", async () => {
    const spawnProcess = vi.fn(() => fakeChild(0) as never);
    const environment = {
      CODEXHOST_LAUNCHER_EXECUTABLE: launcher,
      CODEXHOST_DATA_DIR: dataDirectory,
      CODEXHOST_HOST_NODE_PATH: nodePath,
      CODEXHOST_HOST_RUNTIME_PATH: runtimePath,
    };
    const restarter = createHostRestarter({ environment, spawnProcess });
    expect(restarter).toBeDefined();
    await expect(restarter?.restart()).resolves.toEqual({ restarting: true });
    expect(spawnProcess).toHaveBeenCalledTimes(1);
    expect(spawnProcess).toHaveBeenCalledWith(
      launcher,
      [
        "restart",
        "--detach",
        "--data",
        dataDirectory,
        "--node",
        nodePath,
        "--host-runtime",
        runtimePath,
      ],
      {
        env: environment,
        stdio: ["ignore", "ignore", "pipe"],
        windowsHide: true,
      },
    );
  });

  it("refuses remote SSH Hosts or non-absolute Launcher paths", () => {
    expect(createHostRestarter({})).toBeUndefined();
    expect(createHostRestarter({ CODEXHOST_LAUNCHER_EXECUTABLE: "codexhost" })).toBeUndefined();
    expect(
      createHostRestarter({
        CODEXHOST_LAUNCHER_EXECUTABLE: launcher,
        CODEXHOST_REMOTE_SSH_MANAGED: "1",
      }),
    ).toBeUndefined();
  });

  it("surfaces Launcher handoff failure and allows retry", async () => {
    let attempt = 0;
    const spawnProcess = vi.fn(() => {
      attempt += 1;
      return (attempt === 1 ? fakeChild(1, "restart failed: locked\n") : fakeChild(0)) as never;
    });
    const restarter = createHostRestarter({
      environment: { CODEXHOST_LAUNCHER_EXECUTABLE: launcher },
      nodePath,
      spawnProcess,
    });
    await expect(restarter?.restart()).rejects.toThrow("restart failed: locked");
    await expect(restarter?.restart()).resolves.toEqual({ restarting: true });
    expect(spawnProcess).toHaveBeenCalledTimes(2);
  });
});
