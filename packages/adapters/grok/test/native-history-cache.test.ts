import { renameSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  ownedGrokHistoryMatches,
  readGrokNativeHistory,
  readOwnedGrokHistory,
} from "../src/acp-transport.js";

async function historyFile(root: string, sessionId: string, cwd: string): Promise<string> {
  const directory = path.join(root, "sessions", encodeURIComponent(path.resolve(cwd)), sessionId);
  await mkdir(directory, { recursive: true });
  return path.join(directory, "updates.jsonl");
}

function record(sessionId: string, text: string): string {
  return JSON.stringify({
    method: "session/update",
    params: {
      sessionId,
      update: {
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text },
      },
      _meta: { eventId: `user-${text}` },
    },
  });
}

function texts(events: readonly { type: string; text?: string }[]): string[] {
  return events.map((event) =>
    event.type === "user.text" ? (event.text ?? event.type) : event.type,
  );
}

describe("Grok native history identity", () => {
  it("does not reuse history after an atomic replacement with the same size and mtime", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "grok-history-replace-"));
    try {
      const cwd = path.join(root, "workspace");
      const sessionId = "01a0cache-0000-7000-8000-000000000001";
      const file = await historyFile(root, sessionId, cwd);
      const replacement = path.join(path.dirname(file), "replacement.jsonl");
      const options = { cwd, environment: { GROK_HOME: root } };
      const original = record(sessionId, "alpha-one");
      const next = record(sessionId, "bravo-two");
      expect(Buffer.byteLength(original)).toBe(Buffer.byteLength(next));
      await writeFile(file, original);
      await writeFile(replacement, next);
      const when = new Date();
      utimesSync(file, when, when);
      utimesSync(replacement, when, when);
      const loaded = await readOwnedGrokHistory(options, sessionId);
      expect(texts(loaded.events)).toEqual(["alpha-one"]);
      const before = statSync(file, { bigint: true });
      renameSync(replacement, file);
      const after = statSync(file, { bigint: true });
      expect(after.size).toBe(before.size);
      expect(after.mtimeNs).toBe(before.mtimeNs);
      expect(after.ino).not.toBe(before.ino);
      expect(await ownedGrokHistoryMatches(loaded.owned)).toBe(false);
      expect(texts(await readGrokNativeHistory(options, sessionId))).toEqual(["bravo-two"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rereads a same-length rewrite that restores the original mtime", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "grok-history-rewrite-"));
    try {
      const cwd = path.join(root, "workspace");
      const options = { cwd, environment: { GROK_HOME: root } };
      const firstId = "01a0cache-0000-7000-8000-000000000011";
      const secondId = "01a0cache-0000-7000-8000-000000000012";
      const firstFile = await historyFile(root, firstId, cwd);
      const secondFile = await historyFile(root, secondId, cwd);
      const original = record(firstId, "alpha-one");
      const rewritten = record(firstId, "bravo-two");
      expect(Buffer.byteLength(original)).toBe(Buffer.byteLength(rewritten));
      const when = new Date(Date.UTC(2020, 0, 1));
      writeFileSync(firstFile, original);
      utimesSync(firstFile, when, when);
      await writeFile(secondFile, record(secondId, "other-ok"));
      const first = await readOwnedGrokHistory(options, firstId);
      const second = await readOwnedGrokHistory(options, secondId);
      const before = statSync(firstFile, { bigint: true });
      await delay(40);
      writeFileSync(firstFile, rewritten);
      utimesSync(firstFile, when, when);
      const after = statSync(firstFile, { bigint: true });
      expect(after.size).toBe(before.size);
      expect(after.mtimeNs).toBe(before.mtimeNs);
      expect(after.ino).toBe(before.ino);
      expect(after.ctimeNs).not.toBe(before.ctimeNs);
      expect(await ownedGrokHistoryMatches(first.owned)).toBe(false);
      expect(await ownedGrokHistoryMatches(second.owned)).toBe(true);
      expect(texts(await readGrokNativeHistory(options, firstId))).toEqual(["bravo-two"]);
      expect(texts(await readGrokNativeHistory(options, secondId))).toEqual(["other-ok"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("does not keep a failed history read", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "grok-history-invalid-"));
    try {
      const cwd = path.join(root, "workspace");
      const sessionId = "01a0cache-0000-7000-8000-000000000002";
      const file = await historyFile(root, sessionId, cwd);
      const options = { cwd, environment: { GROK_HOME: root } };
      await writeFile(file, "{");
      await expect(readOwnedGrokHistory(options, sessionId)).rejects.toThrow(/invalid JSON/u);
      await writeFile(file, record(sessionId, "recovered"));
      expect(texts((await readOwnedGrokHistory(options, sessionId)).events)).toEqual(["recovered"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
