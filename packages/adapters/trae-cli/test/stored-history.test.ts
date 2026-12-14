import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { harnessIdSchema } from "@codexplus/shared-contracts";

import { readTraeStoredHistory, rememberTraeSnapshot } from "../src/stored-history.js";
import { traeAvailabilityCapabilities } from "../src/models.js";

const temporary: string[] = [];
const sessionId = "00000000-0000-7000-8000-000000000001";

afterEach(() => {
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("TRAE stored history", () => {
  it("reuses a projection until the rollout file changes", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "codexplus-trae-stored-"));
    temporary.push(root);
    const home = path.join(root, ".trae");
    const file = path.join(
      home,
      "cli",
      "sessions",
      "1970",
      "01",
      "01",
      `session-${sessionId}.jsonl`,
    );
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, '{"type":"session_meta"}\n');
    const environment = { HOME: root, USERPROFILE: root };
    const nativeRef = {
      harnessId: harnessIdSchema.parse("trae-cli"),
      nativeSessionId: sessionId,
      formatVersion: 1 as const,
    };
    const snapshot = { turns: [] };
    await rememberTraeSnapshot(home, sessionId, snapshot, traeAvailabilityCapabilities());
    expect(await readTraeStoredHistory({ cwd: root, nativeRef, environment })).toMatchObject({
      ok: true,
      value: { snapshot },
    });
    writeFileSync(file, '{"type":"session_meta"}\n{"type":"event_msg"}\n');
    expect(await readTraeStoredHistory({ cwd: root, nativeRef, environment })).toMatchObject({
      ok: false,
    });
  });
});
