import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";

import { FakeHarnessAdapter } from "@codexhost/harness-adapter/testing";
import { MappingStore } from "@codexhost/mapping-store";
import {
  decodeHarnessPluginRoute,
  harnessIdSchema,
  harnessPermissionModeIdSchema,
  HOST_SCHEDULES_LIST_METHOD,
  hostScheduleListSchema,
  hostScheduleTaskSchema,
} from "@codexhost/shared-contracts";

import { AppServerHost } from "../src/app-server-host.js";
import { HostSchedules, hostScheduleIsDue, runHostScheduleTurn } from "../src/host-schedules.js";
import { JsonLineCollector, writeRequest } from "./app-server-host-fixture.js";

const harnessId = harnessIdSchema.parse("workbuddy");

function draft(cwd: string, hour = 5, minute = 0) {
  return {
    name: "升级依赖",
    prompt: "检查并升级",
    harnessId,
    modelId: "auto",
    cwd,
    hour,
    minute,
    enabled: true,
  };
}

describe("host automatic tasks", () => {
  const roots: string[] = [];
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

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
    const saved = await schedules.save({ ...draft(root), permissionModeId });
    const task = saved.tasks[0];
    if (!task) throw new Error("Task was not saved");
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
      CODEXHOST_DATA_DIR: root,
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
      expect(listed?.tasks[0]?.lastResult).toEqual({
        status: "started",
        at: expect.any(String),
        threadId: expect.any(String),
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
  it.each([undefined, harnessPermissionModeIdSchema.parse("fullAccess")])(
    "creates a thread with permission mode %s, names it, and sends the prompt",
    async (permissionModeId) => {
      const calls: string[] = [];
      const { threadId } = await runHostScheduleTurn(
        async (method, params) => {
          calls.push(method);
          if (method === "thread/start") {
            expect(decodeHarnessPluginRoute(params.model)).toEqual({
              harnessId,
              model: { id: "auto" },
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
