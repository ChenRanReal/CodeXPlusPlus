import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";

import { harnessIdSchema } from "@codexplus/shared-contracts";

import { CURSOR_CAPABILITIES } from "../src/models.js";
import { readCursorNativeHistory } from "../src/native-history.js";
import { readCursorStoredHistory, rememberCursorSnapshot } from "../src/stored-history.js";

const temporary: string[] = [];

afterEach(() => {
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function varint(value: number): Buffer {
  const bytes: number[] = [];
  do {
    bytes.push((value & 127) | (value > 127 ? 128 : 0));
    value = Math.floor(value / 128);
  } while (value);
  return Buffer.from(bytes);
}

function field(id: number, value: Buffer | string) {
  const data = Buffer.isBuffer(value) ? value : Buffer.from(value);
  return Buffer.concat([varint(id * 8 + 2), varint(data.length), data]);
}

describe("Cursor stored history", () => {
  it("reuses a snapshot whose native revision still matches", () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "codexplus-cursor-stored-"));
    temporary.push(home);
    const sessionId = randomUUID();
    const directory = path.join(home, ".cursor", "acp-sessions", sessionId);
    mkdirSync(directory, { recursive: true });
    writeFileSync(path.join(directory, "meta.json"), JSON.stringify({ cwd: home }));
    const db = new DatabaseSync(path.join(directory, "store.db"));
    db.exec(
      "CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE blobs(id TEXT PRIMARY KEY,data BLOB)",
    );
    const insert = db.prepare("INSERT OR IGNORE INTO blobs VALUES(?,?)");
    const put = (data: Buffer) => {
      const id = createHash("sha256").update(data).digest();
      insert.run(id.toString("hex"), data);
      return id;
    };
    const turnId = randomUUID();
    const root = put(
      field(8, put(field(1, field(1, put(Buffer.concat([field(1, "hello"), field(2, turnId)])))))),
    );
    db.prepare("INSERT INTO meta VALUES('0',?)").run(
      Buffer.from(
        JSON.stringify({ agentId: sessionId, latestRootBlobId: root.toString("hex") }),
      ).toString("hex"),
    );
    db.close();
    const environment = { HOME: home, USERPROFILE: home };
    const native = readCursorNativeHistory(sessionId, home, environment);
    if (!native.revision) throw new Error("fixture has no revision");
    const nativeRef = {
      harnessId: harnessIdSchema.parse("cursor-cli"),
      nativeSessionId: sessionId,
      formatVersion: 1 as const,
    };
    const snapshot = { turns: [] };
    rememberCursorSnapshot(sessionId, environment, native.revision, snapshot, CURSOR_CAPABILITIES);
    expect(readCursorStoredHistory({ cwd: home, nativeRef, environment })).toMatchObject({
      ok: true,
      value: { snapshot },
    });
    rememberCursorSnapshot(sessionId, environment, "stale", snapshot, CURSOR_CAPABILITIES);
    expect(readCursorStoredHistory({ cwd: home, nativeRef, environment })).toMatchObject({
      ok: false,
    });
  });
});
