import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  installedLauncherCandidates,
  launchCommand,
  parseInspectDocument,
  resolveLauncherExecutable,
  type ConsoleInstallation,
} from "../src/installation.js";

describe("console installation", () => {
  it("finds the Launcher beside release payloads", () => {
    expect(installedLauncherCandidates("/opt/codexplus/app", "linux")).toEqual([
      path.join("/opt/codexplus", "bin", "codexplus"),
    ]);
    expect(
      installedLauncherCandidates(
        "/Applications/codexplus.app/Contents/Resources/app",
        "darwin",
      )[0],
    ).toBe(path.join("/Applications/codexplus.app/Contents", "MacOS", "codexplus"));
    expect(installedLauncherCandidates("C:/codexplus/app", "win32")[0]).toBe(
      path.join("C:/codexplus", "bin", "codexplus.exe"),
    );
  });

  it("prefers the Launcher handed over by the caller", () => {
    const configured = path.resolve("/custom/codexplus");
    expect(
      resolveLauncherExecutable(
        "/opt/codexplus/app",
        { CODEXPLUS_LAUNCHER_EXECUTABLE: configured },
        "linux",
        (candidate) => candidate === configured,
      ),
    ).toBe(configured);
    expect(resolveLauncherExecutable("/opt/codexplus/app", {}, "linux", () => false)).toBeNull();
  });

  it("starts npm installations through the npm wrapper", () => {
    const installation: ConsoleInstallation = {
      appDirectory: "/pkg/app",
      distribution: {
        schemaVersion: 1,
        version: "1.0.0",
        distribution: "npm",
        target: "linux-x64",
      },
      launcherExecutable: "/pkg/bin/codexplus",
    };
    expect(
      launchCommand(installation, {
        CODEXPLUS_NPM_NODE_PATH: path.resolve("/usr/bin/node"),
        CODEXPLUS_NPM_LAUNCHER_PATH: path.resolve("/lib/cli/bin/codexplus.js"),
      }),
    ).toEqual({
      command: path.resolve("/usr/bin/node"),
      args: [path.resolve("/lib/cli/bin/codexplus.js")],
    });
    expect(launchCommand(installation, {})).toBeNull();
    expect(launchCommand({ ...installation, distribution: null }, {})).toEqual({
      command: "/pkg/bin/codexplus",
      args: ["launch"],
    });
  });

  it.each(["macos-arm64", "windows-x64"] as const)(
    "starts %s installer builds without the browser-opening no-argument entrypoint",
    (target) => {
      const launcher = path.resolve("/installed/codexplus");
      expect(
        launchCommand(
          {
            appDirectory: path.resolve("/installed/app"),
            distribution: { schemaVersion: 1, version: "1.0.0", distribution: "installer", target },
            launcherExecutable: launcher,
          },
          {},
        ),
      ).toEqual({ command: launcher, args: ["launch"] });
    },
  );

  it("rejects inspect output from an unknown schema", () => {
    expect(() => parseInspectDocument({ schemaVersion: 2, runtime: {} })).toThrow("schema");
  });
});
