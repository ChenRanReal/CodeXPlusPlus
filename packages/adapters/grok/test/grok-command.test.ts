import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { grokInvocation, resolveGrokExecutable } from "../src/command.js";
import { isCursorMigrationActive } from "../src/cursor-migration.js";

it("supersedes Cursor only when the migration and unified launcher agree", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "grok-migration-"));
  try {
    const cursor = path.join(home, ".cursor");
    mkdirSync(cursor);
    const switchFile = path.join(cursor, "grok-switch.json");
    const launcher = path.join(home, "grok.mjs");
    const environment = { ...process.env, HOME: home, CODEXHOST_GROK_COMMAND: launcher };
    writeFileSync(switchFile, JSON.stringify({ provider: "cursor-cli", state: "active" }));
    writeFileSync(launcher, 'console.log("grok 1.0.92");\n');
    expect(await isCursorMigrationActive(environment)).toBe(false);
    writeFileSync(launcher, 'console.log("grok 2.0.15 (abcdef) [unified]");\n');
    expect(await isCursorMigrationActive(environment)).toBe(true);
    expect(
      await isCursorMigrationActive({
        ...environment,
        CODEXHOST_CURSOR_COMMAND: path.join(home, "custom-cursor"),
      }),
    ).toBe(false);
    writeFileSync(switchFile, JSON.stringify({ provider: "cursor-cli", state: "inactive" }));
    expect(await isCursorMigrationActive(environment)).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

it.runIf(process.platform === "win32")(
  "prefers the Windows migration launcher over a sibling legacy executable",
  () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "grok-discovery-"));
    try {
      const bin = path.join(home, ".grok", "bin");
      mkdirSync(bin, { recursive: true });
      const legacy = path.join(bin, "grok.exe");
      const launcher = path.join(bin, "grok.cmd");
      const input = { environment: {}, homeDirectory: home };
      writeFileSync(legacy, "");
      writeFileSync(launcher, "@echo off\r\n");
      expect(resolveGrokExecutable(input)).toBe(legacy);
      writeFileSync(launcher, "@echo off\r\nrem cursor-agent-host-switch\r\n");
      expect(resolveGrokExecutable(input)).toBe(legacy);
      writeFileSync(path.join(bin, "agent-host.exe"), "");
      expect(resolveGrokExecutable(input)).toBe(launcher);
      expect(resolveGrokExecutable({ ...input, command: legacy })).toBe(legacy);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);

describe("Grok invocation", () => {
  it("starts ACP stdio without a Model flag by default", () => {
    expect(grokInvocation("/opt/grok", "darwin")).toMatchObject({
      command: "/opt/grok",
      arguments: ["agent", "--no-leader", "stdio"],
    });
  });

  it("passes the exact startup Model as one native argument", () => {
    const id = " xai/模型 [1m] & (test) ";
    expect(grokInvocation("/opt/grok", "darwin", id)).toMatchObject({
      command: "/opt/grok",
      arguments: ["agent", "--no-leader", "--model", id, "stdio"],
    });
    expect(grokInvocation("C:\\bin\\grok.cmd", "win32", id).arguments.at(-1)).toBe(
      `""C:\\bin\\grok.cmd" "agent" "--no-leader" "--model" "${id}" "stdio""`,
    );
  });
});
