import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  USAGE_LIMIT_RESUME_MAX_ATTEMPTS,
  USAGE_LIMIT_RESUME_PROMPT,
  UsageLimitResumeService,
} from "../src/usage-limit-resume.js";

const MINUTE = 60_000;
const FIRST_DELAY = 15 * MINUTE;

interface Sent {
  threadId: string;
  text: string;
}

function harness(options: { read?: () => Promise<{ activeTurnId?: string | null } | null> } = {}) {
  let now = 0;
  const sent: Sent[] = [];
  const notified: string[] = [];
  const service = new UsageLimitResumeService({
    read: options.read ?? (async () => ({ activeTurnId: null })),
    send: async (threadId, text) => {
      sent.push({ threadId, text });
    },
    notify: (event) => notified.push(event.event),
    now: () => now,
  });
  return {
    service,
    sent,
    notified,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

const LIMIT_ERROR = "You have reached your usage limit. Try again at 18:30.";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

describe("UsageLimitResumeService", () => {
  it("ignores failures that are not a usage limit", async () => {
    const { service, sent } = harness();
    const queued = await service.noteFailure({
      threadId: "thread-1",
      source: "schedule",
      errorMessage: "The build failed with exit code 1",
    });
    expect(queued).toBe(false);
    await service.checkNow();
    expect(sent).toEqual([]);
    expect(await service.list()).toEqual([]);
    service.stop();
  });

  it("sends the continuation Turn once the delay passes and then drops the record", async () => {
    const { service, sent, notified, advance } = harness();
    const queued = await service.noteFailure({
      threadId: "thread-1",
      source: "schedule",
      errorMessage: LIMIT_ERROR,
    });
    expect(queued).toBe(true);
    expect(await service.list()).toHaveLength(1);

    await service.checkNow();
    expect(sent).toEqual([]);

    advance(FIRST_DELAY);
    await service.checkNow();
    expect(sent).toEqual([{ threadId: "thread-1", text: USAGE_LIMIT_RESUME_PROMPT }]);
    expect(await service.list()).toEqual([]);
    expect(notified).toEqual(["resumed"]);
    service.stop();
  });

  it("keeps waiting while a Turn is still running", async () => {
    let activeTurnId: string | null = "turn-running";
    const { service, sent, advance } = harness({
      read: async () => ({ activeTurnId }),
    });
    await service.noteFailure({
      threadId: "thread-1",
      source: "delegation",
      errorMessage: LIMIT_ERROR,
    });
    advance(FIRST_DELAY);
    await service.checkNow();
    expect(sent).toEqual([]);
    expect(await service.list()).toHaveLength(1);

    activeTurnId = null;
    advance(5 * MINUTE);
    await service.checkNow();
    expect(sent).toHaveLength(1);
    service.stop();
  });

  it("drops a resume for a Thread that no longer exists", async () => {
    const { service, sent, notified, advance } = harness({ read: async () => null });
    await service.noteFailure({
      threadId: "thread-1",
      source: "schedule",
      errorMessage: LIMIT_ERROR,
    });
    advance(FIRST_DELAY);
    await service.checkNow();
    expect(sent).toEqual([]);
    expect(await service.list()).toEqual([]);
    expect(notified).toEqual(["gone"]);
    service.stop();
  });

  it("stops queuing after consecutive limit failures on one Thread", async () => {
    const { service, advance } = harness();
    for (let attempt = 0; attempt < USAGE_LIMIT_RESUME_MAX_ATTEMPTS; attempt += 1) {
      const queued = await service.noteFailure({
        threadId: "thread-1",
        source: "schedule",
        errorMessage: LIMIT_ERROR,
      });
      expect(queued).toBe(true);
      advance(FIRST_DELAY);
      await service.checkNow();
    }
    const queuedAgain = await service.noteFailure({
      threadId: "thread-1",
      source: "schedule",
      errorMessage: LIMIT_ERROR,
    });
    expect(queuedAgain).toBe(false);
    service.stop();
  });

  it("restores a queued resume from disk", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "usage-limit-resume-"));
    temporaryDirectories.push(directory);
    const file = path.join(directory, "resumes.json");
    let now = 0;
    const first = new UsageLimitResumeService({
      file,
      read: async () => ({ activeTurnId: null }),
      send: async () => {},
      now: () => now,
    });
    await first.noteFailure({
      threadId: "thread-1",
      source: "schedule",
      errorMessage: LIMIT_ERROR,
    });
    first.stop();

    const persisted = JSON.parse(await readFile(file, "utf8")) as {
      records: Array<{ threadId: string; nextAttemptAt: number }>;
    };
    expect(persisted.records.map((record) => record.threadId)).toEqual(["thread-1"]);

    const sent: string[] = [];
    const second = new UsageLimitResumeService({
      file,
      read: async () => ({ activeTurnId: null }),
      send: async (threadId) => {
        sent.push(threadId);
      },
      now: () => now,
    });
    now = persisted.records[0]?.nextAttemptAt ?? 0;
    await second.checkNow();
    expect(sent).toEqual(["thread-1"]);
    second.stop();
  });
});
