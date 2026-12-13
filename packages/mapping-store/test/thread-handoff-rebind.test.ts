import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  harnessIdSchema,
  hostThreadIdSchema,
  nativeSessionRefSchema,
} from "@codexhost/shared-contracts";
import { afterEach, describe, expect, it } from "vitest";

import { MappingStore } from "../src/index.js";

const directories: string[] = [];
const stores: MappingStore[] = [];

afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

async function readyPi(): Promise<MappingStore> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "codexhost-rebind-"));
  directories.push(directory);
  const store = new MappingStore({ directory });
  stores.push(store);
  await store.initialize();
  const hostThreadId = hostThreadIdSchema.parse("thread-1");
  await store.createProvisional({
    hostThreadId,
    createRequestId: "create-1",
    harnessId: harnessIdSchema.parse("pi"),
    cwd: "/work/app",
    transportModelId: "codexhost/pi",
    ephemeral: false,
    historyMode: "paginated",
  });
  await store.commitReady({
    hostThreadId,
    nativeSessionRef: nativeSessionRefSchema.parse({
      harnessId: "pi",
      nativeSessionId: "pi-session",
      formatVersion: 1,
    }),
  });
  return store;
}

describe("Thread harness rebind", () => {
  it("keeps the thread id, switches harness, and remembers the session it left", async () => {
    const store = await readyPi();
    const current = await store.getThread(hostThreadIdSchema.parse("thread-1"));
    if (!current?.nativeSessionRef) throw new Error("expected a ready thread");
    const claude = nativeSessionRefSchema.parse({
      harnessId: "claude-code",
      nativeSessionId: "claude-session",
      formatVersion: 1,
    });
    const rebound = await store.rebindThreadHarness({
      hostThreadId: current.hostThreadId,
      expectedRevision: current.revision,
      expectedNativeSessionRef: current.nativeSessionRef,
      harnessId: harnessIdSchema.parse("claude-code"),
      nativeSessionRef: claude,
      turnMappings: [],
      transportModelId: "codexhost/claude-code",
    });
    expect(rebound.hostThreadId).toBe(current.hostThreadId);
    expect(rebound.harnessId).toBe("claude-code");
    expect(rebound.nativeSessionRef).toEqual(claude);
    expect(store.supersededNativeSessionIds(harnessIdSchema.parse("pi"))).toEqual(["pi-session"]);

    const returned = await store.rebindThreadHarness({
      hostThreadId: rebound.hostThreadId,
      expectedRevision: rebound.revision,
      expectedNativeSessionRef: claude,
      harnessId: harnessIdSchema.parse("pi"),
      nativeSessionRef: current.nativeSessionRef,
      turnMappings: [],
      transportModelId: "codexhost/pi",
    });
    expect(returned.harnessId).toBe("pi");
    expect(store.supersededNativeSessionIds(harnessIdSchema.parse("pi"))).toEqual([]);
    expect(store.supersededNativeSessionIds(harnessIdSchema.parse("claude-code"))).toEqual([
      "claude-session",
    ]);
  });

  it("remembers the left session even before the replacement session exists", async () => {
    const store = await readyPi();
    const current = await store.getThread(hostThreadIdSchema.parse("thread-1"));
    if (!current?.nativeSessionRef) throw new Error("expected a ready thread");
    const creating = await store.rebindThreadHarness({
      hostThreadId: current.hostThreadId,
      expectedRevision: current.revision,
      expectedNativeSessionRef: current.nativeSessionRef,
      harnessId: harnessIdSchema.parse("claude-code"),
      turnMappings: [],
      transportModelId: "codexhost/claude-code",
    });
    expect(creating.state).toBe("creating");
    expect(creating.nativeSessionRef).toBeUndefined();
    expect(store.supersededNativeSessionIds(harnessIdSchema.parse("pi"))).toEqual(["pi-session"]);
  });
});
