import { expect, it } from "vitest";
it.each([
  [
    "darwin",
    "/Applications/codexplus.app/Contents/Resources/app/host-runtime.mjs",
    "/Applications/codexplus.app/Contents/MacOS/codexplus",
  ],
  ["darwin", "/opt/pkg/app/host-runtime.mjs", "/opt/pkg/bin/codexplus"],
  ["linux", "/opt/pkg/app/host-runtime.mjs", "/opt/pkg/bin/codexplus"],
] as const)("resolves the %s shared Host launcher for %s", async (platform, runtime, launcher) => {
  const { sharedHostLauncherPath } = await import("../src/local-shared-host.js");
  expect(sharedHostLauncherPath(runtime, {}, platform)).toBe(launcher);
  expect(
    sharedHostLauncherPath(
      runtime,
      { CODEXPLUS_LAUNCHER_EXECUTABLE: "/explicit/launcher" },
      platform,
    ),
  ).toBe("/explicit/launcher");
});

it("does not let legacy listener environments select cwd for an empty shared directory", async () => {
  const { sharedHostDataDirectory } = await import("../src/local-shared-host.js");
  const path = await import("node:path");
  const home = path.resolve("/profile"),
    custom = path.join(home, "custom");
  expect(sharedHostDataDirectory({ HOME: home, CODEXPLUS_SHARED_DATA_DIR: "" })).toBe(
    path.join(home, ".codexplus"),
  );
  for (const value of [undefined, "", "  "])
    expect(sharedHostDataDirectory({ CODEXPLUS_SHARED_DATA_DIR: value }, home)).toBe(
      path.join(home, ".codexplus"),
    );
  expect(sharedHostDataDirectory({ CODEXPLUS_SHARED_DATA_DIR: custom }, home)).toBe(custom);
  expect(() => sharedHostDataDirectory({ CODEXPLUS_SHARED_DATA_DIR: "relative" }, home)).toThrow(
    "absolute path",
  );
});
