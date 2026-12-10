import type { HarnessAdapter, HarnessSessionCapabilities } from "@codexhost/harness-adapter";
import { FakeHarnessAdapter } from "@codexhost/harness-adapter/testing";
import type { StoredThreadRecordV1 } from "@codexhost/mapping-store";
import { harnessIdSchema, hostThreadIdSchema } from "@codexhost/shared-contracts";
import { describe, expect, it, vi } from "vitest";

import type { ExternalThreadRepository } from "../src/external-thread-repository.js";
import { ExternalThreadRuntime } from "../src/external-thread-runtime.js";

const harnessId = harnessIdSchema.parse("pi");
const capabilities: HarnessSessionCapabilities = {
  configuration: {
    selectModel: true,
    selectThinkingOption: false,
    selectPermissionMode: false,
    permissionModeScope: "live",
  },
  history: { fork: false, forkAcrossCwd: false, rollbackLastTurn: false },
  subagents: { observe: false, readTranscript: false },
};

async function fixture(
  stored: Awaited<ReturnType<NonNullable<HarnessAdapter["readStoredHistory"]>>>,
) {
  const adapter = new FakeHarnessAdapter(harnessId);
  const created = await adapter.open({ kind: "create", cwd: "/synthetic" });
  if (!created.ok || !created.value.initialState.nativeRef)
    throw new Error("fixture session is missing");
  const id = hostThreadIdSchema.parse("stored-history");
  const record = {
    formatVersion: 1,
    revision: 1,
    hostThreadId: id,
    createRequestId: "create-stored",
    harnessId,
    state: "ready",
    nativeSessionRef: created.value.initialState.nativeRef,
    cwd: "/synthetic",
    title: "Stored",
    archived: false,
    transportModelId: "codexhost/pi-native",
    ephemeral: false,
    historyMode: "legacy",
    turnMappings: [],
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
  } as StoredThreadRecordV1;
  (adapter as HarnessAdapter).readStoredHistory = vi.fn(async () => stored);
  const open = vi.spyOn(adapter, "open");
  const runtime = new ExternalThreadRuntime({
    adapters: new Map([["pi", adapter]]),
    repository: {
      find: async () => record,
      alignSnapshot: async (current: StoredThreadRecordV1) => ({
        record: current,
        turns: [{ id: "stored-turn" }],
        historicalPlans: new Map(),
      }),
      sessionTreeId: async () => id,
      setTransportModelId: async (_threadId: string, transportModelId: string) => ({
        ...record,
        transportModelId,
      }),
    } as unknown as ExternalThreadRepository,
    consumeOutputs: async (thread) => {
      for await (const output of thread.session.outputs) void output;
    },
    diagnose: () => undefined,
  });
  return { adapter, runtime, open, id, record };
}

describe("stored external history", () => {
  it("shows saved history without opening a native session", async () => {
    const f = await fixture({
      ok: true,
      value: { snapshot: { turns: [] }, capabilities },
    });
    try {
      const resolved = await f.runtime.resolve(f.id);
      expect(resolved).toMatchObject({
        kind: "external",
        historyFresh: true,
        thread: { turns: [{ id: "stored-turn" }] },
      });
      expect(f.open).not.toHaveBeenCalled();
      if (resolved.kind !== "external") throw new Error("expected an external thread");
      expect(resolved.thread.session.capabilities.history.fork).toBe(false);
      const model = f.adapter.catalog.models[0]?.ref;
      if (!model) throw new Error("fake catalog has no model");
      expect(await resolved.thread.session.execute({ type: "model.select", model })).toMatchObject({
        ok: true,
      });
      expect(f.open).toHaveBeenCalledTimes(1);
      expect(f.open.mock.calls[0]?.[0]).toMatchObject({ kind: "resume" });
    } finally {
      const loaded = f.runtime.get(f.id);
      await loaded?.session.close();
      f.runtime.idleRelease.stop();
      await f.runtime.drain();
      await f.adapter.close();
    }
  });

  it("opens the native session when stored history is unavailable", async () => {
    const f = await fixture({
      ok: false,
      error: { code: "sessionNotFound", message: "missing", retryable: false },
    });
    try {
      const resolved = await f.runtime.resolve(f.id);
      expect(resolved.kind).toBe("external");
      expect(f.open).toHaveBeenCalledTimes(1);
      expect(f.open.mock.calls[0]?.[0]).toMatchObject({ kind: "resume" });
    } finally {
      const loaded = f.runtime.get(f.id);
      await loaded?.session.close();
      f.runtime.idleRelease.stop();
      await f.runtime.drain();
      await f.adapter.close();
    }
  });
});
