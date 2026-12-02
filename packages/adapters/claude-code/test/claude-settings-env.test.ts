import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, expect, it } from "vitest";

import { applyClaudeModelSourceEnv } from "../src/claude-settings-env.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function directory(): Promise<string> {
  const created = await mkdtemp(path.join(tmpdir(), "claude-settings-"));
  directories.push(created);
  return created;
}

it("writes the proxy into Claude settings and restores the previous env", async () => {
  const config = await directory();
  const backup = path.join(config, "backup.json");
  await writeFile(
    path.join(config, "settings.json"),
    JSON.stringify({
      permissions: { allow: ["Read"] },
      env: { ANTHROPIC_BASE_URL: "https://old.example" },
    }),
  );
  await applyClaudeModelSourceEnv(
    {
      ANTHROPIC_BASE_URL: "http://127.0.0.1:8792",
      ANTHROPIC_API_KEY: "chm_test",
      ANTHROPIC_AUTH_TOKEN: "chm_test",
    },
    backup,
    config,
  );
  const written = JSON.parse(await readFile(path.join(config, "settings.json"), "utf8")) as {
    permissions: { allow: string[] };
    env: Record<string, string>;
  };
  expect(written.permissions.allow).toEqual(["Read"]);
  expect(written.env.ANTHROPIC_BASE_URL).toBe("http://127.0.0.1:8792");
  expect(written.env.ANTHROPIC_API_KEY).toBe("chm_test");

  await applyClaudeModelSourceEnv(null, backup, config);
  const restored = JSON.parse(await readFile(path.join(config, "settings.json"), "utf8")) as {
    permissions: { allow: string[] };
    env: Record<string, string>;
  };
  expect(restored.permissions.allow).toEqual(["Read"]);
  expect(restored.env).toEqual({ ANTHROPIC_BASE_URL: "https://old.example" });
  await expect(readFile(backup, "utf8")).rejects.toThrow();
});

it("leaves an unreadable settings file unchanged", async () => {
  const config = await directory();
  const file = path.join(config, "settings.json");
  await writeFile(file, "{");
  await expect(
    applyClaudeModelSourceEnv(
      { ANTHROPIC_BASE_URL: "http://127.0.0.1:8792", ANTHROPIC_API_KEY: "chm_test" },
      path.join(config, "backup.json"),
      config,
    ),
  ).rejects.toThrow("没有改写配置");
  expect(await readFile(file, "utf8")).toBe("{");
});
