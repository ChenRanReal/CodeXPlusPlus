import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FakeHarnessAdapter } from "@codexplus/harness-adapter/testing";
import { MappingStore } from "@codexplus/mapping-store";
import {
  decodeHarnessPluginRoute,
  harnessContextWindowOptionIdSchema,
  harnessIdSchema,
  harnessModelRefIdSchema,
  harnessPermissionModeIdSchema,
  harnessThinkingOptionIdSchema,
  HOST_SCHEDULES_LIST_METHOD,
  hostScheduleListSchema,
  hostScheduleTaskSchema,
  type ClientThreadSnapshot,
} from "@codexplus/shared-contracts";

import { AppServerHost } from "../src/app-server-host.js";
import {
  HostSchedules,
  hostScheduleIsDue,
  observeHostScheduleRun,
  runHostScheduleTurn,
  type HostScheduleObservation,
} from "../src/host-schedules.js";
import { JsonLineCollector, writeRequest } from "./app-server-host-fixture.js";

const harnessId = harnessIdSchema.parse("workbuddy");

function draft(cwd: string, hour = 5, minute = 0) {
  return {
    name: "升级依赖",
    prompt: "检查并升级",
    harnessId,
    modelId: harnessModelRefIdSchema.parse("auto"),
    cwd,
    hour,
    minute,
    repeat: "daily" as const,
    weekdays: [],
    enabled: true,
  };
}

describe("host automatic tasks", () => {
  const roots: string[] = [];
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  it("retries a confirmed launch failure and does not resend an ambiguous Turn submission", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "host-schedule-launch-"));
    roots.push(root);
    const timers = vi.spyOn(globalThis, "setInterval");
    let now = new Date(2026, 11, 4, 0, 0);
    const starts: string[] = [];
    const schedules = new HostSchedules({
      file: path.join(root, "host-schedules.json"),
      now: () => now,
      diagnose: (error) => {
        throw error;
      },
      startRun: (task) =>
        runHostScheduleTurn(async (method) => {
          if (method === "thread/start") {
            const first = !starts.includes(task.name);
            starts.push(task.name);
            if (task.name === "rejected" && first)
              return { error: { code: -32073, message: "Unavailable" } };
            return { result: { thread: { id: task.name } } };
          }
          if (method === "turn/start" && task.name === "uncertain") {
            return { error: { code: -32093, message: "The Host did not answer in time" } };
          }
          return { result: { turn: { id: "accepted" } } };
        }, task),
    });
    try {
      await schedules.save({ ...draft(root, 0), name: "rejected", maxRetries: 1 });
      await schedules.save({ ...draft(root, 0), name: "uncertain", maxRetries: 1 });
      schedules.start();
      const tick = timers.mock.calls.at(-1)?.[0];
      if (!tick) throw new Error("Schedule timer was not installed");
      await expect
        .poll(async () => (await schedules.list()).tasks[1]?.lastResult?.threadId)
        .toBe("uncertain");
      now = new Date(2026, 11, 4, 0, 5);
      await tick();
      expect(starts).toEqual(["rejected", "uncertain", "rejected"]);
      expect((await schedules.list()).tasks.map(({ lastResult }) => lastResult)).toMatchObject([
        { status: "started", retry: 1, turnId: "accepted" },
        { status: "unknown", retry: 0, threadId: "uncertain" },
      ]);
    } finally {
      schedules.stop();
      timers.mockRestore();
    }
  });

  it("checks every five minutes, resumes checking after restart, and stops at the retry limit", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "host-schedule-retry-"));
    roots.push(root);
    const timers = vi.spyOn(globalThis, "setInterval");
    let now = new Date(2026, 11, 4, 0, 0);
    let started = 0;
    let checked = 0;
    let observed: HostScheduleObservation["status"] = "running";
    const options = {
      file: path.join(root, "host-schedules.json"),
      now: () => now,
      diagnose: (error: unknown) => {
        throw error;
      },
      startRun: async () => ({ threadId: `thread-${++started}`, turnId: `turn-${started}` }),
      observeRun: async () => {
        checked++;
        return { status: observed };
      },
    };
    const first = new HostSchedules(options);
    const restarted = new HostSchedules(options);
    try {
      await first.save({ ...draft(root, 0), maxRetries: 1 });
      first.start();
      const tick = timers.mock.calls.at(-1)?.[0];
      if (!tick) throw new Error("Schedule timer was not installed");
      await expect
        .poll(async () => (await first.list()).tasks[0]?.lastResult?.turnId)
        .toBe("turn-1");
      now = new Date(2026, 11, 4, 0, 4, 59);
      await tick();
      expect(checked).toBe(0);
      now = new Date(2026, 11, 4, 0, 5);
      await tick();
      expect(checked).toBe(1);
      expect(started).toBe(1);
      first.stop();

      observed = "interrupted";
      now = new Date(2026, 11, 4, 0, 10);
      restarted.start();
      const restartTick = timers.mock.calls.at(-1)?.[0];
      if (!restartTick) throw new Error("Restarted schedule timer was not installed");
      await expect
        .poll(async () => (await restarted.list()).tasks[0]?.lastResult?.turnId)
        .toBe("turn-2");
      observed = "failed";
      now = new Date(2026, 11, 4, 0, 15);
      await restartTick();
      now = new Date(2026, 11, 4, 0, 20);
      await restartTick();
      expect((await restarted.list()).tasks[0]?.runs).toMatchObject([
        { status: "failed", retry: 1, threadId: "thread-2" },
        { status: "interrupted", retry: 0, threadId: "thread-1" },
      ]);
      expect(started).toBe(2);
      expect(checked).toBe(3);
    } finally {
      first.stop();
      restarted.stop();
      timers.mockRestore();
    }
  });

  it.each(["succeeded", "unknown", "interrupted"] as const)(
    "does not replay a %s attempt that is complete, unverified, or deliberately stopped",
    async (observed) => {
      const root = await mkdtemp(path.join(os.tmpdir(), "host-schedule-result-"));
      roots.push(root);
      const timers = vi.spyOn(globalThis, "setInterval");
      let now = new Date(2026, 11, 4, 0, 0);
      let started = 0;
      const schedules = new HostSchedules({
        file: path.join(root, "host-schedules.json"),
        now: () => now,
        diagnose: (error) => {
          throw error;
        },
        startRun: async () => ({ threadId: `thread-${++started}`, turnId: `turn-${started}` }),
        observeRun: async () => ({ status: observed }),
      });
      try {
        await schedules.save({ ...draft(root, 0), maxRetries: 2 });
        schedules.start();
        const tick = timers.mock.calls.at(-1)?.[0];
        if (!tick) throw new Error("Schedule timer was not installed");
        await expect
          .poll(async () => (await schedules.list()).tasks[0]?.lastResult?.turnId)
          .toBe("turn-1");
        if (observed === "interrupted") await schedules.suppressAttemptRetry("thread-1", "turn-1");
        now = new Date(2026, 11, 4, 0, 5);
        await tick();
        expect((await schedules.list()).tasks[0]?.lastResult?.status).toBe(observed);
        expect(started).toBe(1);
      } finally {
        schedules.stop();
        timers.mockRestore();
      }
    },
  );

  it("runs today's slot once, and an early manual run leaves the slot", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "host-schedules-"));
    roots.push(root);
    let now = new Date(2026, 11, 1, 4, 0, 0);
    const started: string[] = [];
    const schedules = new HostSchedules({
      file: path.join(root, "host-schedules.json"),
      now: () => now,
      diagnose: () => undefined,
      startRun: async (task) => {
        started.push(task.prompt);
        return { threadId: "thread-1" };
      },
    });
    const permissionModeId = harnessPermissionModeIdSchema.parse("fullAccess");
    const thinkingOptionId = harnessThinkingOptionIdSchema.parse("high");
    const contextWindowOptionId = harnessContextWindowOptionIdSchema.parse("1000000");
    const saved = await schedules.save({
      ...draft(root),
      thinkingOptionId,
      contextWindowOptionId,
      permissionModeId,
    });
    const task = saved.tasks[0];
    if (!task) throw new Error("Task was not saved");
    expect((await schedules.list()).tasks[0]?.thinkingOptionId).toBe(thinkingOptionId);
    expect((await schedules.list()).tasks[0]?.contextWindowOptionId).toBe(contextWindowOptionId);
    expect((await schedules.list()).tasks[0]?.permissionModeId).toBe(permissionModeId);
    expect(hostScheduleIsDue(task, now)).toBe(false);
    await schedules.run(task.id);
    expect(started).toEqual(["检查并升级"]);
    expect((await schedules.list()).tasks[0]?.lastRunOn).toBeUndefined();

    now = new Date(2026, 11, 1, 5, 0, 0);
    expect(hostScheduleIsDue((await schedules.list()).tasks[0]!, now)).toBe(true);
    await schedules.run(task.id);
    const ran = (await schedules.list()).tasks[0];
    expect(ran?.lastRunOn).toBe("2026-12-01");
    expect(ran?.lastResult).toMatchObject({ status: "started", threadId: "thread-1" });
    expect(hostScheduleIsDue(ran!, new Date(2026, 11, 1, 18, 0, 0))).toBe(false);
    expect(ran?.runs).toHaveLength(2);
    schedules.stop();
  });

  it("checks a manual run and does not replay it when the turn fails", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "host-schedule-manual-"));
    roots.push(root);
    const timers = vi.spyOn(globalThis, "setInterval");
    let now = new Date(2026, 11, 1, 4, 0, 0);
    let started = 0;
    let observed: HostScheduleObservation["status"] = "running";
    const schedules = new HostSchedules({
      file: path.join(root, "host-schedules.json"),
      now: () => now,
      diagnose: () => undefined,
      startRun: async () => ({ threadId: `thread-${++started}`, turnId: `turn-${started}` }),
      observeRun: async () => ({
        status: observed,
        ...(observed === "failed" ? { error: "turn failed" } : {}),
      }),
    });
    try {
      const saved = await schedules.save(draft(root));
      const task = saved.tasks[0];
      if (!task) throw new Error("Task was not saved");
      schedules.start();
      const tick = timers.mock.calls.at(-1)?.[0];
      if (!tick) throw new Error("Schedule timer was not installed");
      await schedules.run(task.id);
      expect((await schedules.list()).tasks[0]?.lastResult).toMatchObject({
        status: "started",
        threadId: "thread-1",
        turnId: "turn-1",
        checkAt: expect.any(String),
      });
      now = new Date(2026, 11, 1, 4, 4, 0);
      await tick();
      expect(started).toBe(1);
      observed = "failed";
      now = new Date(2026, 11, 1, 4, 5, 0);
      await tick();
      expect((await schedules.list()).tasks[0]?.lastResult).toMatchObject({
        status: "failed",
        error: "turn failed",
        threadId: "thread-1",
      });
      now = new Date(2026, 11, 1, 4, 10, 0);
      await tick();
      expect(started).toBe(1);
    } finally {
      schedules.stop();
      timers.mockRestore();
    }
  });

  it("retries a create failure that never opened a thread when retries are off", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "host-schedule-launch-zero-"));
    roots.push(root);
    const timers = vi.spyOn(globalThis, "setInterval");
    let now = new Date(2026, 11, 4, 0, 0, 0);
    let started = 0;
    const schedules = new HostSchedules({
      file: path.join(root, "host-schedules.json"),
      now: () => now,
      diagnose: (error) => {
        throw error;
      },
      startRun: async () => {
        started += 1;
        if (started < 3)
          throw new Error("External Thread create failed: TRAE CLI process exited (1)");
        return { threadId: "thread-1", turnId: "turn-1" };
      },
    });
    try {
      await schedules.save({ ...draft(root, 0), maxRetries: 0 });
      schedules.start();
      const tick = timers.mock.calls.at(-1)?.[0];
      if (!tick) throw new Error("Schedule timer was not installed");
      await expect
        .poll(async () => (await schedules.list()).tasks[0]?.lastResult?.status)
        .toBe("failed");
      expect(started).toBe(1);
      now = new Date(2026, 11, 4, 0, 5, 0);
      await tick();
      expect(started).toBe(2);
      expect((await schedules.list()).tasks[0]?.lastResult?.status).toBe("failed");
      now = new Date(2026, 11, 4, 0, 10, 0);
      await tick();
      expect((await schedules.list()).tasks[0]?.lastResult).toMatchObject({
        status: "started",
        retry: 2,
        threadId: "thread-1",
        turnId: "turn-1",
      });
      expect(started).toBe(3);
      now = new Date(2026, 11, 4, 0, 20, 0);
      await tick();
      expect(started).toBe(3);
    } finally {
      schedules.stop();
      timers.mockRestore();
    }
  });

  it("runs only on the selected weekdays and keeps each chat", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "host-schedules-"));
    roots.push(root);
    let now = new Date(2026, 11, 2, 9, 0, 0);
    let threads = 0;
    const schedules = new HostSchedules({
      file: path.join(root, "host-schedules.json"),
      now: () => now,
      diagnose: () => undefined,
      startRun: async () => ({ threadId: `thread-${(threads += 1)}` }),
    });
    const weekly = await schedules.save({ ...draft(root, 9), repeat: "weekly", weekdays: [3] });
    const task = weekly.tasks[0];
    if (!task) throw new Error("Task was not saved");
    expect(hostScheduleIsDue(task, new Date(2026, 11, 1, 9, 0, 0))).toBe(false);
    expect(hostScheduleIsDue(task, now)).toBe(true);
    await schedules.run(task.id);
    now = new Date(2026, 11, 6, 9, 0, 0);
    const saved = (await schedules.list()).tasks[0];
    expect(hostScheduleIsDue(saved!, now)).toBe(false);
    const custom = await schedules.save({
      ...draft(root, 9),
      name: "自定义",
      repeat: "custom",
      weekdays: [7],
    });
    const sunday = custom.tasks.find((entry) => entry.name === "自定义");
    expect(hostScheduleIsDue(sunday!, now)).toBe(true);
    const office = await schedules.save({
      ...draft(root, 9),
      name: "工作日",
      repeat: "weekdays",
      weekdays: [],
    });
    const weekdayTask = office.tasks.find((entry) => entry.name === "工作日");
    expect(hostScheduleIsDue(weekdayTask!, now)).toBe(false);
    expect(hostScheduleIsDue(weekdayTask!, new Date(2026, 11, 7, 9, 0, 0))).toBe(true);
    await schedules.run(sunday!.id);
    expect(
      (await schedules.list()).tasks.find((entry) => entry.id === task.id)?.runs[0],
    ).toMatchObject({
      threadId: "thread-1",
    });
    expect(
      sunday && (await schedules.list()).tasks.find((entry) => entry.id === sunday.id)?.runs[0],
    ).toMatchObject({
      threadId: "thread-2",
    });
    schedules.stop();
  });

  it("reads an older daily task that has no repeat field", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "host-schedules-"));
    roots.push(root);
    await writeFile(
      path.join(root, "host-schedules.json"),
      JSON.stringify({
        formatVersion: 1,
        tasks: [
          {
            id: "00000000-0000-4000-8000-000000000001",
            name: "旧任务",
            prompt: "检查并升级",
            harnessId: "workbuddy",
            modelId: "auto",
            cwd: root,
            hour: 9,
            minute: 0,
            enabled: true,
          },
        ],
      }),
    );
    const schedules = new HostSchedules({
      file: path.join(root, "host-schedules.json"),
      diagnose: () => undefined,
      startRun: async () => ({ threadId: "unused" }),
    });
    const task = (await schedules.list()).tasks[0];
    expect(task?.repeat).toBe("daily");
    expect(task?.thinkingOptionId).toBeUndefined();
    expect(task?.contextWindowOptionId).toBeUndefined();
    expect(task?.permissionModeId).toBeUndefined();
    expect(task?.runs).toEqual([]);
    expect(hostScheduleIsDue(task!, new Date(2026, 11, 6, 9, 0, 0))).toBe(true);
    schedules.stop();
  });

  it("records a failed start and does not repeat it the same day", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "host-schedules-"));
    roots.push(root);
    const now = new Date(2026, 11, 1, 9, 0, 0);
    const schedules = new HostSchedules({
      file: path.join(root, "host-schedules.json"),
      now: () => now,
      diagnose: () => undefined,
      startRun: async () => {
        throw new Error("WorkBuddy is unavailable");
      },
    });
    const task = (await schedules.save(draft(root))).tasks[0];
    if (!task) throw new Error("Task was not saved");
    await schedules.run(task.id);
    const failed = (await schedules.list()).tasks[0];
    expect(failed?.lastResult).toMatchObject({
      status: "failed",
      error: "WorkBuddy is unavailable",
    });
    expect(failed?.lastRunOn).toBe("2026-12-01");
    expect(hostScheduleIsDue(failed!, now)).toBe(false);
    schedules.stop();
  });

  it("rejects a workspace that is not an absolute directory", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "host-schedules-"));
    roots.push(root);
    const schedules = new HostSchedules({
      file: path.join(root, "host-schedules.json"),
      diagnose: () => undefined,
      startRun: async () => ({ threadId: "unused" }),
    });
    await expect(schedules.save(draft("relative"))).rejects.toThrow("absolute path");
    await expect(schedules.save(draft(path.join(root, "missing")))).rejects.toThrow("unavailable");
    schedules.stop();
  });

  it("claims today's slot on disk before startRun completes", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "host-schedules-"));
    roots.push(root);
    const file = path.join(root, "host-schedules.json");
    const now = new Date(2026, 11, 2, 5, 0, 0);
    let releaseStart!: () => void;
    let enteredStart!: () => void;
    const startEntered = new Promise<void>((resolve) => {
      enteredStart = resolve;
    });
    const schedules = new HostSchedules({
      file,
      now: () => now,
      diagnose: () => undefined,
      startRun: async () => {
        enteredStart();
        await new Promise<void>((resolve) => {
          releaseStart = resolve;
        });
        return { threadId: "thread-claimed" };
      },
    });
    const task = (await schedules.save(draft(root, 5, 0))).tasks[0]!;
    const running = schedules.run(task.id);
    await startEntered;

    const rawOnDisk = JSON.parse(await readFile(file, "utf8")) as { tasks: unknown };
    const onDisk = hostScheduleListSchema.parse({ tasks: rawOnDisk.tasks });
    expect(onDisk.tasks[0]?.lastRunOn).toBe("2026-12-02");
    expect(hostScheduleIsDue(onDisk.tasks[0]!, now)).toBe(false);

    releaseStart();
    const after = await running;
    expect(after.tasks[0]?.lastResult).toMatchObject({
      status: "started",
      threadId: "thread-claimed",
    });
    schedules.stop();
  });

  it("runs a due task once when a secondary AppServerHost shares hostSchedules", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "host-schedules-shared-"));
    roots.push(root);
    const dataDir = path.join(root, "data");
    const piHarness = harnessIdSchema.parse("pi");
    await writeFile(
      path.join(root, "host-schedules.json"),
      JSON.stringify({
        formatVersion: 1,
        tasks: [
          {
            id: "00000000-0000-4000-8000-000000000010",
            name: "每日巡检",
            prompt: "开始巡检",
            harnessId: piHarness,
            modelId: "fake-model-v1.primary",
            cwd: root,
            hour: 0,
            minute: 0,
            repeat: "daily",
            weekdays: [],
            enabled: true,
          },
        ],
      }),
    );
    const adapter = new FakeHarnessAdapter(piHarness);
    let releaseOpen!: () => void;
    let openCount = 0;
    const origOpen = adapter.open.bind(adapter);
    adapter.open = async (request) => {
      openCount += 1;
      await new Promise<void>((resolve) => {
        releaseOpen = resolve;
      });
      return origOpen(request);
    };
    const env = {
      HOME: root,
      CODEX_HOME: path.join(root, ".codex"),
      CODEXPLUS_DATA_DIR: root,
    };
    const store = new MappingStore({ directory: path.join(dataDir, "store") });
    await store.initialize();
    const owner = new AppServerHost({
      stockCodexPath: "/unused",
      arguments: [],
      externalOnly: true,
      environment: env,
      desktopInput: new PassThrough(),
      desktopOutput: new PassThrough(),
      diagnosticOutput: new PassThrough(),
      mappingStore: store,
      closeMappingStoreOnExit: false,
      externalAdapters: new Map([[piHarness, adapter]]),
    });
    const secondaryInput = new PassThrough();
    const secondaryOutput = new PassThrough();
    const secondaryCollector = new JsonLineCollector(secondaryOutput);
    const secondary = new AppServerHost({
      stockCodexPath: "/unused",
      arguments: [],
      externalOnly: true,
      hostSchedules: owner.hostSchedules,
      environment: env,
      desktopInput: secondaryInput,
      desktopOutput: secondaryOutput,
      diagnosticOutput: new PassThrough(),
      mappingStore: store,
      closeMappingStoreOnExit: false,
      externalAdapters: new Map([[piHarness, adapter]]),
    });
    const ownerRun = owner.run();
    const secondaryRun = secondary.run();
    try {
      await new Promise<void>((resolve, reject) => {
        const deadline = Date.now() + 5_000;
        const poll = () => {
          if (openCount >= 1) return resolve();
          if (Date.now() > deadline) return reject(new Error("Timed out waiting for schedule run"));
          setTimeout(poll, 10);
        };
        poll();
      });
      // Give the secondary host time to have triggered if it had started its own scheduler.
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(openCount).toBe(1);
      releaseOpen();

      let listed: ReturnType<typeof hostScheduleListSchema.parse> | undefined;
      for (let attempt = 0; attempt < 50; attempt += 1) {
        writeRequest(secondaryInput, {
          id: attempt + 1,
          method: HOST_SCHEDULES_LIST_METHOD,
          params: {},
        });
        const reply = await secondaryCollector.waitFor((msg) => msg.id === attempt + 1, 5_000);
        listed = hostScheduleListSchema.parse(reply.result);
        if (listed.tasks[0]?.lastResult?.status === "started") break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(openCount).toBe(1);
      expect(listed?.tasks[0]?.runs).toHaveLength(1);
      expect(listed?.tasks[0]?.lastResult).toMatchObject({
        status: "started",
        at: expect.any(String),
        threadId: expect.any(String),
        turnId: expect.any(String),
        retry: 0,
      });
    } finally {
      secondary.close();
      await secondaryRun;
      owner.close();
      await ownerRun;
      await store.close();
    }
  });
});

describe("host schedule turn", () => {
  it.each([
    [undefined, undefined, undefined],
    [
      harnessThinkingOptionIdSchema.parse("high"),
      harnessContextWindowOptionIdSchema.parse("1000000"),
      harnessPermissionModeIdSchema.parse("fullAccess"),
    ],
  ])(
    "creates a thread with thinking %s, context window %s, and permission mode %s, names it, and sends the prompt",
    async (thinkingOptionId, contextWindowOptionId, permissionModeId) => {
      const calls: string[] = [];
      const { threadId } = await runHostScheduleTurn(
        async (method, params) => {
          calls.push(method);
          if (method === "thread/start") {
            expect(decodeHarnessPluginRoute(params.model)).toEqual({
              harnessId,
              model: { id: "auto" },
              ...(thinkingOptionId ? { thinkingOptionId } : {}),
              ...(contextWindowOptionId ? { contextWindowOptionId } : {}),
              ...(permissionModeId ? { permissionModeId } : {}),
            });
            expect(params.cwd).toBe("/work");
            return { result: { thread: { id: "created" } } };
          }
          if (method === "thread/name/set") {
            expect(params).toMatchObject({ threadId: "created", name: "升级依赖" });
            return { result: {} };
          }
          expect(params).toMatchObject({
            threadId: "created",
            input: [{ type: "text", text: "检查并升级" }],
          });
          return { result: { turn: { id: "turn-1" } } };
        },
        hostScheduleTaskSchema.parse({
          id: "00000000-0000-4000-8000-000000000001",
          name: "升级依赖",
          prompt: "检查并升级",
          harnessId,
          modelId: "auto",
          thinkingOptionId,
          contextWindowOptionId,
          permissionModeId,
          cwd: "/work",
          hour: 5,
          minute: 0,
          enabled: true,
        }),
      );
      expect(threadId).toBe("created");
      expect(calls).toEqual(["thread/start", "thread/name/set", "turn/start"]);
    },
  );
});

describe("observing recovered schedule turns", () => {
  it("uses prompt evidence after restoring a new Turn ID and keeps unproven outcomes unknown", () => {
    const attempt = {
      status: "started",
      at: "2026-12-04T00:00:00.000Z",
      turnId: "original",
      promptDigest: createHash("sha256").update("Review the changes.").digest("hex"),
    } as const;
    const turn = {
      id: "restored",
      status: "interrupted",
      items: [
        {
          id: "user",
          type: "userMessage",
          content: [{ type: "text", text: "Review the changes." }],
        },
      ],
    };
    const snapshot = {
      thread: { status: { type: "idle" } },
      interactions: [],
      turnsPage: { data: [turn] },
    } as unknown as ClientThreadSnapshot;
    expect(observeHostScheduleRun(snapshot, attempt)).toEqual({
      status: "interrupted",
    });
    expect(observeHostScheduleRun(snapshot, { ...attempt, promptDigest: "0".repeat(64) })).toEqual({
      status: "unknown",
    });
    expect(
      observeHostScheduleRun(snapshot, {
        status: "started",
        at: attempt.at,
      }),
    ).toEqual({ status: "interrupted" });
    expect(observeHostScheduleRun({ ...snapshot, activeTurnId: "restored" }, attempt)).toEqual({
      status: "running",
    });
    expect(
      observeHostScheduleRun(
        {
          ...snapshot,
          turnsPage: {
            ...snapshot.turnsPage,
            data: [
              {
                ...turn,
                codexplusTurnOutcome: { status: "unknown", reason: "Native result missing" },
              },
            ],
          },
        },
        attempt,
      ),
    ).toEqual({ status: "unknown" });
  });
});
