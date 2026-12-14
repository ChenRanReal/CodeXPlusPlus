import { EventEmitter } from "node:events";
import path from "node:path";
import { PassThrough } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:child_process", () => ({ spawn: vi.fn() }));
import { spawn } from "node:child_process";
import { APP_LOGIN_METHOD } from "@codexplus/shared-contracts";
import { createHostAppLogin, type HostAppLogin } from "../src/app-login.js";
import { DesktopControlRequests } from "../src/desktop-control-requests.js";

const launcher = path.resolve("installation/bin/codexplus");

function child(code: number, stdout = "", stderr = "") {
  const process = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  setImmediate(() => {
    process.stdout.end(stdout);
    process.stderr.end(stderr);
    process.emit("close", code);
  });
  return process;
}

beforeEach(() => {
  vi.mocked(spawn).mockReset();
});

describe("Host app login", () => {
  it("reads the Launcher's structured status", async () => {
    vi.mocked(spawn).mockImplementation(
      () => child(0, '{"status":"off","officialCodexLogin":false}\n') as never,
    );
    const appLogin = createHostAppLogin({ CODEXPLUS_LAUNCHER_EXECUTABLE: launcher });

    await expect(appLogin?.read()).resolves.toEqual({
      status: "off",
      officialCodexLogin: false,
    });
    expect(spawn).toHaveBeenCalledExactlyOnceWith(launcher, ["autostart", "app-status", "--json"], {
      env: { CODEXPLUS_LAUNCHER_EXECUTABLE: launcher },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
  });

  it("enables the login item and reads the settled state", async () => {
    vi.mocked(spawn)
      .mockImplementationOnce(() => child(0) as never)
      .mockImplementationOnce(
        () => child(0, '{"status":"on","officialCodexLogin":false}\n') as never,
      );
    const appLogin = createHostAppLogin({ CODEXPLUS_LAUNCHER_EXECUTABLE: launcher });

    await expect(appLogin?.setEnabled(true)).resolves.toEqual({
      status: "on",
      officialCodexLogin: false,
    });
    expect(vi.mocked(spawn).mock.calls).toEqual([
      [launcher, ["autostart", "app-on"], expect.objectContaining({ windowsHide: true })],
      [
        launcher,
        ["autostart", "app-status", "--json"],
        expect.objectContaining({ windowsHide: true }),
      ],
    ]);
  });

  it("reports the Launcher's refusal instead of a partial state", async () => {
    vi.mocked(spawn).mockImplementation(
      () => child(1, "", "Codex Desktop is set to start at login. Turn that off first.\n") as never,
    );
    const appLogin = createHostAppLogin({ CODEXPLUS_LAUNCHER_EXECUTABLE: launcher });

    await expect(appLogin?.setEnabled(true)).rejects.toThrow(
      "Codex Desktop is set to start at login. Turn that off first.",
    );
    expect(spawn).toHaveBeenCalledExactlyOnceWith(
      launcher,
      ["autostart", "app-on"],
      expect.objectContaining({ windowsHide: true }),
    );
  });

  it("stays unavailable without a local absolute Launcher", () => {
    expect(createHostAppLogin({})).toBeUndefined();
    expect(createHostAppLogin({ CODEXPLUS_LAUNCHER_EXECUTABLE: "codexplus" })).toBeUndefined();
    expect(
      createHostAppLogin({
        CODEXPLUS_LAUNCHER_EXECUTABLE: launcher,
        CODEXPLUS_REMOTE_SSH_MANAGED: "1",
      }),
    ).toBeUndefined();
    expect(spawn).not.toHaveBeenCalled();
  });
});

function controlHost(appLogin: HostAppLogin | undefined) {
  const replies: unknown[] = [];
  const requests = new DesktopControlRequests({
    writeJson: async (value: unknown) => {
      replies.push(value);
    },
    dispatchReply: (_request: unknown, run: () => Promise<void>) => {
      void run();
    },
    appLogin,
  } as never);
  return { requests, replies };
}

describe("app login Desktop control", () => {
  it("returns the Launcher state for a status request", async () => {
    const appLogin: HostAppLogin = {
      read: vi.fn(async () => ({ status: "off" as const, officialCodexLogin: false })),
      setEnabled: vi.fn(),
    };
    const { requests, replies } = controlHost(appLogin);

    await expect(
      requests.handle({ id: 1, method: APP_LOGIN_METHOD, params: { action: "status" } }),
    ).resolves.toBe(true);
    await vi.waitFor(() => expect(replies).toHaveLength(1));
    expect(replies[0]).toMatchObject({
      id: 1,
      result: { status: "off", officialCodexLogin: false },
    });
    expect(appLogin.setEnabled).not.toHaveBeenCalled();
  });

  it("reports an unsupported Host instead of inventing a login state", async () => {
    const { requests, replies } = controlHost(undefined);

    await requests.handle({ id: 2, method: APP_LOGIN_METHOD, params: { action: "status" } });
    await vi.waitFor(() => expect(replies).toHaveLength(1));
    expect(replies[0]).toMatchObject({
      id: 2,
      result: { status: "unavailable", officialCodexLogin: false },
    });
  });

  it("rejects malformed requests before reaching the Launcher", async () => {
    const appLogin: HostAppLogin = { read: vi.fn(), setEnabled: vi.fn() };
    const { requests, replies } = controlHost(appLogin);

    await requests.handle({ id: 3, method: APP_LOGIN_METHOD, params: { action: "set" } });
    await vi.waitFor(() => expect(replies).toHaveLength(1));
    expect(replies[0]).toMatchObject({ id: 3, error: { code: -32602 } });
    expect(appLogin.setEnabled).not.toHaveBeenCalled();
  });
});
