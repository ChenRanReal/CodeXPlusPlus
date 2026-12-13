import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ScheduledSendService } from "../src/scheduled-sends.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

describe("ScheduledSendService", () => {
  it("sends an at-mode message once the clock passes sendAt", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "schedule-"));
    temporaryDirectories.push(directory);
    let now = Date.parse("2026-12-12T10:00:00Z");
    const sent: Array<{ threadId: string; text: string }> = [];
    const service = new ScheduledSendService({
      file: path.join(directory, "scheduled-sends.json"),
      now: () => now,
      newId: () => "s1",
      read: async () => ({ activeTurnId: null }),
      send: async (threadId, text) => {
        sent.push({ threadId, text });
      },
    });
    const record = await service.schedule({
      threadId: "t1",
      message: "Continue after lunch",
      mode: "at",
      at: "2026-12-12T12:00:00Z",
    });
    expect(record.status).toBe("pending");
    now = Date.parse("2026-12-12T12:00:01Z");
    await service.checkNow();
    expect(sent).toEqual([{ threadId: "t1", text: "Continue after lunch" }]);
    expect(await service.list()).toEqual([]);
    service.stop();
  });

  it("backs off a quota send that still hits a usage limit after reset", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "schedule-"));
    temporaryDirectories.push(directory);
    let now = Date.parse("2026-12-12T10:00:00Z");
    let attempts = 0;
    const service = new ScheduledSendService({
      file: path.join(directory, "scheduled-sends.json"),
      now: () => now,
      newId: () => "s2",
      read: async () => ({ activeTurnId: null }),
      send: async () => {
        attempts += 1;
        throw new Error("You've hit your usage limit. Try again later.");
      },
    });
    await service.schedule({
      threadId: "t2",
      message: "Retry when quota recovers",
      mode: "quota",
      resetsAt: "2026-12-12T10:00:00Z",
    });
    now = Date.parse("2026-12-12T10:00:10Z");
    await service.checkNow();
    expect(attempts).toBe(1);
    const pending = await service.list();
    expect(pending).toHaveLength(1);
    expect(pending[0]!.attempts).toBe(1);
    expect(pending[0]!.sendAt).toBeGreaterThan(now);
    service.stop();
  });
});
