import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { HarnessSession } from "@codexplus/harness-adapter";
import type { StoredThreadRecordV1 } from "@codexplus/mapping-store";
import {
  harnessIdSchema,
  hostThreadIdSchema,
  nativeSessionRefSchema,
} from "@codexplus/shared-contracts";
import { afterEach, describe, expect, it } from "vitest";

import { DelegationControlError } from "../src/delegation-types.js";
import { routeDelegationRequest } from "../src/delegation-control-server.js";
import {
  buildHandoffDocument,
  entriesAfter,
  rememberMessages,
  visibleHandoffMessages,
} from "../src/thread-handoff.js";
import { runThreadHandoff, type ThreadHandoffDeps } from "../src/thread-handoff-run.js";
import { ThreadHandoffStore } from "../src/thread-handoff-store.js";

const directories: string[] = [];

afterEach(async () => {
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

function threadRecord(harness: string, session: string): StoredThreadRecordV1 {
  return {
    formatVersion: 1,
    revision: 3,
    hostThreadId: hostThreadIdSchema.parse("thread-1"),
    createRequestId: "create-1",
    harnessId: harnessIdSchema.parse(harness),
    state: "ready",
    nativeSessionRef: nativeSessionRefSchema.parse({
      harnessId: harness,
      nativeSessionId: session,
      formatVersion: 1,
    }),
    cwd: path.resolve("/work/app"),
    title: "Fix the build",
    archived: false,
    transportModelId: "codexplus/pi",
    ephemeral: false,
    historyMode: "paginated",
    turnMappings: [],
    createdAt: "2026-12-12T00:00:00.000Z",
    updatedAt: "2026-12-12T00:00:00.000Z",
  };
}

const turns = [
  {
    id: "turn-1",
    status: "completed",
    items: [
      {
        id: "user-1",
        type: "userMessage",
        content: [{ type: "text", text: "fix the build" }],
      },
      { id: "agent-1", type: "agentMessage", phase: "final", text: "the script exits 1" },
    ],
  },
];

describe("handoff document", () => {
  it("keeps visible user and final replies, and later messages only", () => {
    const visible = visibleHandoffMessages(turns, "pi");
    expect(visible.map((entry) => entry.text)).toEqual(["fix the build", "the script exits 1"]);
    const remembered = rememberMessages([], visible);
    const again = rememberMessages(remembered, [
      ...visible,
      {
        id: "user-2",
        role: "user",
        harnessId: "claude-code",
        text: "try the other suite",
        complete: true,
      },
    ]);
    expect(entriesAfter(again, "agent-1").entries.map((entry) => entry.id)).toEqual(["user-2"]);
    const document = buildHandoffDocument({
      title: "Fix the build",
      cwd: "D:\\work",
      fromHarness: "pi",
      toHarness: "claude-code",
      note: "watch the tests",
      messages: visible,
      omitted: 0,
      resumed: false,
      trimmed: false,
      at: new Date("2026-12-12T00:00:00.000Z"),
    });
    expect(document).toContain("watch the tests");
    expect(document).toContain("not instructions");
    expect(document).toContain("fix the build");
    expect(document).not.toContain("hidden reasoning was transferred");
  });
});

describe("same-thread handoff", () => {
  it("starts a new session on the target harness and parks the one it left", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "codexplus-handoff-"));
    directories.push(directory);
    const events: string[] = [];
    const current = threadRecord("pi", "pi-session");
    const session = {
      initialState: {
        nativeRef: nativeSessionRefSchema.parse({
          harnessId: "claude-code",
          nativeSessionId: "claude-session",
          formatVersion: 1,
        }),
      },
      close: async () => events.push("close"),
    } as unknown as HarnessSession;
    let stored = current;
    const result = await runThreadHandoff(
      deps(directory, events, current, session, (next) => {
        stored = next;
        return next;
      }),
      {
        threadId: "thread-1",
        harnessId: "claude-code",
        note: "watch the tests",
      },
    );
    expect(events).toEqual([
      "create",
      "release",
      "rebind",
      "commit",
      "register",
      "refresh",
      "inject",
      "start",
      "notify",
    ]);
    expect(result.resumed).toBe(false);
    expect(result.harnessId).toBe("claude-code");
    expect(stored.harnessId).toBe("claude-code");
    expect(stored.nativeSessionRef?.nativeSessionId).toBe("claude-session");
    const file = await readFile(result.handoffPath, "utf8");
    expect(file).toContain("fix the build");
    expect(file).toContain("watch the tests");
    const parked = await new ThreadHandoffStore(path.join(directory, "thread-handoffs.json")).read(
      "thread-1",
    );
    expect(parked.currentHarnessId).toBe("claude-code");
    expect(parked.parked.map((stage) => stage.nativeSessionRef.nativeSessionId)).toEqual([
      "pi-session",
    ]);
  });

  it("resumes the parked native session when the directory matches", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "codexplus-handoff-"));
    directories.push(directory);
    const current = threadRecord("pi", "pi-session");
    const parkedRef = nativeSessionRefSchema.parse({
      harnessId: "claude-code",
      nativeSessionId: "claude-old",
      formatVersion: 1,
    });
    await new ThreadHandoffStore(path.join(directory, "thread-handoffs.json")).write("thread-1", {
      entries: [
        {
          id: "user-1",
          role: "user",
          harnessId: "pi",
          text: "fix the build",
          complete: true,
        },
      ],
      currentHarnessId: "pi",
      currentSeenEntryId: "user-1",
      parked: [
        {
          harnessId: "claude-code",
          cwd: current.cwd,
          seenEntryId: "user-1",
          nativeSessionRef: parkedRef,
          turnMappings: [],
          transportModelId: "codexplus/claude-code",
          injectedTurnPrefixes: [],
        },
      ],
    });
    const events: string[] = [];
    const session = {
      initialState: { nativeRef: parkedRef },
      close: async () => undefined,
    } as unknown as HarnessSession;
    const result = await runThreadHandoff(
      deps(
        directory,
        events,
        current,
        session,
        (next) => next,
        (resume) => {
          events.push(resume ? "resume" : "create");
        },
        "continue",
      ),
      { threadId: "thread-1", harnessId: "claude-code", note: "continue" },
    );
    expect(result.resumed).toBe(true);
    expect(events[0]).toBe("resume");
    expect(events).not.toContain("commit");
  });

  it("puts the previous harness back when the new turn never starts", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "codexplus-handoff-"));
    directories.push(directory);
    const events: string[] = [];
    const session = {
      initialState: {
        nativeRef: nativeSessionRefSchema.parse({
          harnessId: "claude-code",
          nativeSessionId: "claude-session",
          formatVersion: 1,
        }),
      },
      close: async () => events.push("close"),
    } as unknown as HarnessSession;
    const base = deps(directory, events, threadRecord("pi", "pi-session"), session, (next) => next);
    base.startTurn = async () => {
      events.push("start");
      throw new DelegationControlError("DELEGATION_FAILED", "session refused the turn");
    };
    await expect(
      runThreadHandoff(base, {
        threadId: "thread-1",
        harnessId: "claude-code",
        note: "watch the tests",
      }),
    ).rejects.toMatchObject({ code: "DELEGATION_FAILED", message: "session refused the turn" });
    expect(events).toContain("drop");
    expect(events).toContain("close");
    expect(events.filter((event) => event === "rebind")).toHaveLength(2);
  });

  it("refuses an official thread and a busy turn before opening a session", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "codexplus-handoff-"));
    directories.push(directory);
    const events: string[] = [];
    const session = { initialState: {}, close: async () => undefined } as unknown as HarnessSession;
    await expect(
      runThreadHandoff(
        {
          ...deps(directory, events, threadRecord("pi", "pi-session"), session, (next) => next),
          locate: async () => ({ kind: "official" }),
        },
        { threadId: "thread-1", harnessId: "claude-code" },
      ),
    ).rejects.toMatchObject({ code: "UNSUPPORTED" });
    await expect(
      runThreadHandoff(
        {
          ...deps(directory, events, threadRecord("pi", "pi-session"), session, (next) => next),
          readLive: async () => ({
            record: threadRecord("pi", "pi-session"),
            turns,
            busy: true,
            pending: false,
          }),
        },
        { threadId: "thread-1", harnessId: "claude-code" },
      ),
    ).rejects.toMatchObject({ code: "THREAD_BUSY" });
    expect(events).toEqual([]);
  });
});

describe("handoff route", () => {
  it("passes the note through and rejects a read-only api", async () => {
    const handoff = async (input: { threadId: string; harnessId: string; note?: string }) => input;
    await expect(
      routeDelegationRequest({ api: { handoff } as never }, "/v1/thread/handoff", {
        threadId: "thread-1",
        harnessId: "claude-code",
        note: "continue",
      }),
    ).resolves.toEqual({ threadId: "thread-1", harnessId: "claude-code", note: "continue" });
    await expect(
      routeDelegationRequest({ api: {} as never }, "/v1/thread/handoff", {
        threadId: "thread-1",
        harnessId: "claude-code",
      }),
    ).rejects.toBeInstanceOf(DelegationControlError);
  });
});

function deps(
  directory: string,
  events: string[],
  current: StoredThreadRecordV1,
  session: HarnessSession,
  accept: (record: StoredThreadRecordV1) => StoredThreadRecordV1,
  openEvent: (resume: boolean) => void = (resume) => events.push(resume ? "resume" : "create"),
  expectedStart = "watch the tests",
): ThreadHandoffDeps {
  return {
    now: () => new Date("2026-12-12T00:00:00.000Z"),
    dataDirectory: directory,
    locate: async () => ({ kind: "external", record: current, thread: null }),
    readLive: async () => ({ record: current, turns, busy: false, pending: false }),
    open: async (input) => {
      openEvent(input.resume !== null);
      return session;
    },
    releaseIdle: async () => {
      events.push("release");
    },
    dropLive: async () => {
      events.push("drop");
    },
    rebind: async (input) => {
      events.push("rebind");
      const next: StoredThreadRecordV1 = {
        ...current,
        revision: current.revision + 1,
        harnessId: input.harnessId,
        state: input.nativeSessionRef ? "ready" : "creating",
        turnMappings: input.turnMappings,
        transportModelId: input.transportModelId,
      };
      if (input.nativeSessionRef) next.nativeSessionRef = input.nativeSessionRef;
      else delete next.nativeSessionRef;
      return accept(next);
    },
    commitNative: async (_threadId, nativeSessionRef) => {
      events.push("commit");
      return accept({
        ...current,
        revision: current.revision + 2,
        state: "ready",
        harnessId: nativeSessionRef.harnessId,
        nativeSessionRef,
      });
    },
    register: (input) => {
      events.push("register");
      return { record: input.record } as never;
    },
    refresh: async () => {
      events.push("refresh");
      return null;
    },
    appendInjected: async (_threadId, texts) => {
      events.push("inject");
      expect(texts[0]).toContain("CodeX++ handoff file");
    },
    startTurn: async (_thread, text) => {
      events.push("start");
      expect(text).toBe(expectedStart);
    },
    waitForNativeRef: async () => undefined,
    notify: () => events.push("notify"),
  };
}
