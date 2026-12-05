import { describe, expect, it } from "vitest";
import { workBuddyInvocation } from "../src/command.js";

describe("WorkBuddy app discovery", () => {
  it.each(["WorkBuddy.exe", "WorkBuddy AI.exe", "WorkBuddyAI.exe"])(
    "finds %s inside a selected installation directory",
    (name) => {
      const directory = "D:\\自定义 WorkBuddy";
      const executable = `${directory}\\${name}`;
      const cli = `${directory}\\resources\\app.asar.unpacked\\cli\\bin\\codebuddy`;
      const dependencies = {
        platform: "win32" as const,
        isDirectory: (candidate: string) => candidate === directory,
        isExecutable: (candidate: string) => candidate === executable || candidate === cli,
      };
      const invocation = workBuddyInvocation(
        { CODEXHOST_WORKBUDDY_COMMAND: directory },
        false,
        dependencies,
      );
      expect(invocation.command).toBe(executable);
      expect(invocation.arguments).toEqual(["--eval", expect.any(String), cli, "--acp"]);
      expect(invocation.environment.ELECTRON_RUN_AS_NODE).toBe("1");
      expect(() =>
        workBuddyInvocation({ CODEXHOST_WORKBUDDY_COMMAND: directory }, false, {
          ...dependencies,
          isExecutable: (candidate) => candidate !== cli,
        }),
      ).toThrow("unavailable");
    },
  );
  it.each([
    [
      "win32",
      "D:\\Custom Apps\\WorkBuddy.exe",
      "D:\\Custom Apps\\resources\\app.asar.unpacked\\cli\\bin\\codebuddy",
    ],
    [
      "win32",
      "D:\\Custom Apps\\WorkBuddyAI.exe",
      "D:\\Custom Apps\\resources\\app.asar.unpacked\\cli\\bin\\codebuddy",
    ],
    [
      "darwin",
      "/custom/WorkBuddy AI.app/Contents/MacOS/Electron",
      "/custom/WorkBuddy AI.app/Contents/Resources/app.asar.unpacked/cli/bin/codebuddy",
    ],
  ] as const)(
    "pairs an explicit %s Desktop path with only its own CLI",
    (platform, executable, cli) => {
      const invocation = workBuddyInvocation({ CODEXHOST_WORKBUDDY_COMMAND: executable }, false, {
        platform,
        isExecutable: (file) => file === executable || file === cli,
      });
      expect(invocation.command).toBe(executable);
      expect(invocation.arguments).toEqual(["--eval", expect.any(String), cli, "--acp"]);
      expect(invocation.environment.ELECTRON_RUN_AS_NODE).toBe("1");
      expect(() =>
        workBuddyInvocation({ CODEXHOST_WORKBUDDY_COMMAND: executable }, false, {
          platform,
          isExecutable: (file) => file !== cli,
        }),
      ).toThrow("unavailable");
    },
  );
  it.each([
    ["C:\\Users\\Test\\AppData\\Local\\Programs\\WorkBuddy", "WorkBuddy.exe"],
    ["C:\\Users\\Test\\AppData\\Local\\Programs\\WorkBuddy AI", "WorkBuddy AI.exe"],
    ["C:\\Program Files\\WorkBuddy", "WorkBuddy.exe"],
    ["D:\\Portable WorkBuddy", "WorkBuddy.exe"],
    ["D:\\Portable WorkBuddy", "WorkBuddyAI.exe"],
  ])("finds a Windows app in %s", (root, name) => {
    const executable = `${root}\\${name}`;
    const cli = `${root}\\resources\\app.asar.unpacked\\cli\\bin\\codebuddy`;
    const invocation = workBuddyInvocation(
      {
        USERPROFILE: "C:\\Users\\Test",
        LOCALAPPDATA: "C:\\Users\\Test\\AppData\\Local",
        ProgramFiles: "C:\\Program Files",
        PATH: "D:\\Portable WorkBuddy",
      },
      true,
      {
        platform: "win32",
        isExecutable: (candidate) =>
          [executable, cli].some((file) => file.toLowerCase() === candidate.toLowerCase()),
        isFile: () => false,
      },
    );
    expect(invocation.command.toLowerCase()).toBe(executable.toLowerCase());
    expect(invocation.arguments).toEqual([
      "--eval",
      expect.any(String),
      cli,
      "--acp",
      "--no-session-persistence",
    ]);
    expect(invocation.environment).toMatchObject({
      ELECTRON_RUN_AS_NODE: "1",
      WORKBUDDY_CONFIG_DIR: "C:\\Users\\Test\\.workbuddy-ai",
      CODEBUDDY_CONFIG_DIR: "C:\\Users\\Test\\.workbuddy-ai",
    });
  });

  it.each([
    "/Applications/WorkBuddy.app",
    "/Users/test/Applications/WorkBuddy AI.app",
    "/Users/test/Applications/WorkBuddy.app",
  ])("finds the macOS bundle %s", (root) => {
    const executable = `${root}/Contents/MacOS/Electron`;
    const cli = `${root}/Contents/Resources/app.asar.unpacked/cli/bin/codebuddy`;
    const invocation = workBuddyInvocation({ HOME: "/Users/test" }, false, {
      platform: "darwin",
      isExecutable: (candidate) => [executable, cli].includes(candidate),
    });
    expect(invocation.command).toBe(executable);
    expect(invocation.arguments).toEqual(["--eval", expect.any(String), cli, "--acp"]);
  });

  it("never combines an app executable with another installation's CLI", () => {
    const files = [
      "C:\\Users\\Test\\AppData\\Local\\Programs\\WorkBuddy AI\\WorkBuddy AI.exe",
      "C:\\Users\\Test\\AppData\\Local\\Programs\\WorkBuddy\\resources\\app.asar.unpacked\\cli\\bin\\codebuddy",
    ];
    expect(() =>
      workBuddyInvocation({ USERPROFILE: "C:\\Users\\Test" }, false, {
        platform: "win32",
        isExecutable: (candidate) => files.includes(candidate),
      }),
    ).toThrow("unavailable");
  });

  it("does not replace a missing explicit command with an installed app", () => {
    expect(() =>
      workBuddyInvocation(
        { USERPROFILE: "C:\\Users\\Test", CODEXHOST_WORKBUDDY_COMMAND: "C:\\missing.exe" },
        false,
        {
          platform: "win32",
          isExecutable: (candidate) => candidate !== "C:\\missing.exe",
        },
      ),
    ).toThrow("unavailable");
  });

  it("forwards the Windows product snapshot using Windows paths", () => {
    const root = "C:\\Users\\Test\\AppData\\Local\\Programs\\WorkBuddy";
    const config = "C:\\Users\\Test\\.workbuddy-ai";
    const cache = `${config}\\cache`;
    const snapshot = `${cache}\\acc-product-config-v3.json`;
    const invocation = workBuddyInvocation({ USERPROFILE: "C:\\Users\\Test" }, false, {
      platform: "win32",
      isExecutable: (candidate) =>
        [
          `${root}\\WorkBuddy.exe`,
          `${root}\\resources\\app.asar.unpacked\\cli\\bin\\codebuddy`,
        ].includes(candidate),
      lstat: (candidate) => ({
        isDirectory: () => [config, cache].includes(candidate),
        isFile: () => candidate === snapshot,
        isSymbolicLink: () => false,
        mode: 0o666,
        size: 10,
        uid: 0,
      }),
    });
    expect(invocation.environment.ACC_PRODUCT_CONFIG_PATH).toBe(snapshot);
  });

  it("prefers the Windows activation.record version in versioned installations", () => {
    const root = "C:\\Program Files\\WorkBuddy";
    const launcher = `${root}\\WorkBuddy.exe`;
    const activeExe = `${root}\\versions\\5.12.2\\WorkBuddy-app.exe`;
    const activeCli = `${root}\\versions\\5.12.2\\resources\\app.asar.unpacked\\cli\\bin\\codebuddy`;
    const newerExe = `${root}\\versions\\5.12.3\\WorkBuddy-app.exe`;
    const newerCli = `${root}\\versions\\5.12.3\\resources\\app.asar.unpacked\\cli\\bin\\codebuddy`;
    const files = new Set([launcher, activeExe, activeCli, newerExe, newerCli]);
    const invocation = workBuddyInvocation(
      {
        USERPROFILE: "C:\\Users\\Test",
        LOCALAPPDATA: "C:\\Users\\Test\\AppData\\Local",
        ProgramFiles: "C:\\Program Files",
      },
      true,
      {
        platform: "win32",
        isExecutable: (candidate) => files.has(candidate),
        isFile: () => false,
        readTextFile: (candidate) =>
          candidate === `${root}\\activation.record`
            ? "WB-ACTIVATION-1\n1\nhealthy\n5.12.2\n-\n0\n"
            : undefined,
        listSubdirectories: (dir) => (dir === `${root}\\versions` ? ["5.12.2", "5.12.3"] : []),
      },
    );
    expect(invocation.command).toBe(activeExe);
    expect(invocation.bundledCliPath).toBe(activeCli);
    expect(invocation.arguments).toEqual([
      "--eval",
      expect.any(String),
      activeCli,
      "--acp",
      "--no-session-persistence",
    ]);
    expect(invocation.environment.ELECTRON_RUN_AS_NODE).toBe("1");
  });

  it("falls back to the newest valid version directory and rejects unsafe activation segments", () => {
    const root = "C:\\Program Files\\WorkBuddy";
    const launcher = `${root}\\WorkBuddy.exe`;
    const exe = `${root}\\versions\\5.12.3\\WorkBuddy-app.exe`;
    const cli = `${root}\\versions\\5.12.3\\resources\\app.asar.unpacked\\cli\\bin\\codebuddy`;
    const files = new Set([
      launcher,
      exe,
      cli,
      `${root}\\versions\\5.11.0\\WorkBuddy-app.exe`,
      `${root}\\versions\\5.11.0\\resources\\app.asar.unpacked\\cli\\bin\\codebuddy`,
    ]);
    const invocation = workBuddyInvocation(
      {
        USERPROFILE: "C:\\Users\\Test",
        ProgramFiles: "C:\\Program Files",
      },
      false,
      {
        platform: "win32",
        isExecutable: (candidate) => files.has(candidate),
        isFile: () => false,
        readTextFile: () => "WB-ACTIVATION-1\n1\nhealthy\n..\\escape\n-\n0\n",
        listSubdirectories: (dir) =>
          dir === `${root}\\versions` ? ["5.11.0", "5.12.3", ".."] : [],
      },
    );
    expect(invocation.command).toBe(exe);
    expect(invocation.bundledCliPath).toBe(cli);
  });

  it.each([
    ["install root directory", "D:\\Custom WorkBuddy", true],
    ["version subdirectory", "D:\\Custom WorkBuddy\\versions\\5.12.3", true],
    ["stub launcher exe", "D:\\Custom WorkBuddy\\WorkBuddy.exe", false],
    ["versioned app exe", "D:\\Custom WorkBuddy\\versions\\5.12.3\\WorkBuddy-app.exe", false],
  ] as const)(
    "resolves an explicit Windows versioned %s to the bundled app runtime",
    (_label, configured, configuredIsDirectory) => {
      const root = "D:\\Custom WorkBuddy";
      const launcher = `${root}\\WorkBuddy.exe`;
      const exe = `${root}\\versions\\5.12.3\\WorkBuddy-app.exe`;
      const cli = `${root}\\versions\\5.12.3\\resources\\app.asar.unpacked\\cli\\bin\\codebuddy`;
      const files = new Set([launcher, exe, cli]);
      const invocation = workBuddyInvocation({ CODEXHOST_WORKBUDDY_COMMAND: configured }, false, {
        platform: "win32",
        isDirectory: (candidate) => configuredIsDirectory && candidate === configured,
        isExecutable: (candidate) => files.has(candidate),
        isFile: () => false,
        readTextFile: (candidate) =>
          candidate === `${root}\\activation.record`
            ? "WB-ACTIVATION-1\n1\nhealthy\n5.12.3\n-\n0\n"
            : undefined,
        listSubdirectories: (dir) => (dir === `${root}\\versions` ? ["5.12.3"] : []),
      });
      expect(invocation.command).toBe(exe);
      expect(invocation.bundledCliPath).toBe(cli);
      expect(invocation.arguments).toEqual(["--eval", expect.any(String), cli, "--acp"]);
      expect(invocation.environment.ELECTRON_RUN_AS_NODE).toBe("1");
    },
  );
});
