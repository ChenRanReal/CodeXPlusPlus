import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  encodeHarnessPluginRoute,
  HOST_SCHEDULE_RUN_LIMIT,
  hostScheduleActiveWeekdays,
  hostScheduleDraftSchema,
  hostScheduleListSchema,
  hostScheduleTaskSchema,
  type HostScheduleDraft,
  type HostScheduleList,
  type HostScheduleTask,
} from "@codexhost/shared-contracts";

import { replaceFile } from "./atomic-replace.js";

const CHECK_INTERVAL_MS = 30_000;

export interface HostScheduleStart {
  (task: HostScheduleTask): Promise<{ threadId: string }>;
}

interface HostScheduleReply {
  result?: unknown;
  error?: { message: string };
}

/** Opens one external Thread and sends the task prompt. A title failure still starts the Turn. */
export async function runHostScheduleTurn(
  request: (method: string, params: Record<string, unknown>) => Promise<HostScheduleReply>,
  task: HostScheduleTask,
): Promise<{ threadId: string }> {
  const started = await request("thread/start", {
    cwd: task.cwd,
    model: encodeHarnessPluginRoute({
      harnessId: task.harnessId,
      model: { id: task.modelId },
      ...(task.permissionModeId ? { permissionModeId: task.permissionModeId } : {}),
    }),
  });
  if (started.error) throw new Error(started.error.message);
  const threadId = threadIdFrom(started.result);
  await request("thread/name/set", { threadId, name: task.name }).catch(() => undefined);
  const turn = await request("turn/start", {
    threadId,
    input: [{ type: "text", text: task.prompt }],
  });
  if (turn.error) throw new Error(turn.error.message);
  return { threadId };
}

/** True once local time has reached today's slot, today is a selected day, and this task has not run today. */
export function hostScheduleIsDue(task: HostScheduleTask, now: Date): boolean {
  const weekday = now.getDay() === 0 ? 7 : now.getDay();
  return (
    task.enabled &&
    task.lastRunOn !== localDate(now) &&
    hostScheduleActiveWeekdays(task.repeat, task.weekdays).includes(weekday) &&
    now.getHours() * 60 + now.getMinutes() >= task.hour * 60 + task.minute
  );
}

/**
 * Host-owned tasks. Each due task opens a new external Thread.
 * Missed days are not replayed; a Host that starts later the same day runs today's slot once.
 */
export class HostSchedules {
  readonly #file: string;
  readonly #start: HostScheduleStart;
  readonly #diagnose: (error: unknown) => void;
  readonly #now: () => Date;
  #chain: Promise<unknown> = Promise.resolve();
  #timer: NodeJS.Timeout | undefined;
  #stopped = false;
  #ticking = false;

  constructor(options: {
    file: string;
    startRun: HostScheduleStart;
    diagnose(error: unknown): void;
    now?: () => Date;
  }) {
    this.#file = options.file;
    this.#start = options.startRun;
    this.#diagnose = options.diagnose;
    this.#now = options.now ?? (() => new Date());
  }

  start(): void {
    if (this.#stopped || this.#timer) return;
    this.#timer = setInterval(() => void this.#tick(), CHECK_INTERVAL_MS);
    this.#timer.unref();
    void this.#tick();
  }

  stop(): void {
    this.#stopped = true;
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
  }

  list(): Promise<HostScheduleList> {
    return this.#enqueue(async () => hostScheduleListSchema.parse({ tasks: await this.#read() }));
  }

  save(input: HostScheduleDraft): Promise<HostScheduleList> {
    const draft = hostScheduleDraftSchema.parse(input);
    return this.#enqueue(() => this.#save(draft));
  }

  delete(id: string): Promise<HostScheduleList> {
    return this.#enqueue(async () => {
      const tasks = (await this.#read()).filter((task) => task.id !== id);
      await this.#write(tasks);
      return hostScheduleListSchema.parse({ tasks });
    });
  }

  run(id: string): Promise<HostScheduleList> {
    return this.#execute(id, false);
  }

  async #tick(): Promise<void> {
    if (this.#ticking || this.#stopped) return;
    this.#ticking = true;
    try {
      const now = this.#now();
      const due = (await this.list()).tasks.filter((task) => hostScheduleIsDue(task, now));
      for (const task of due) {
        if (this.#stopped) return;
        await this.#execute(task.id, true);
      }
    } catch (error) {
      this.#diagnose(error);
    } finally {
      this.#ticking = false;
    }
  }

  #execute(id: string, scheduled: boolean): Promise<HostScheduleList> {
    return this.#enqueue(async () => {
      const tasks = await this.#read();
      const task = tasks.find((entry) => entry.id === id);
      if (!task) throw new Error("Automatic task was removed");
      const now = this.#now();
      const due = hostScheduleIsDue(task, now);
      if (scheduled && !due) return hostScheduleListSchema.parse({ tasks });
      const claimed = due ? { ...task, lastRunOn: localDate(now) } : task;
      if (due) {
        await this.#write(tasks.map((entry) => (entry.id === id ? claimed : entry)));
      }
      let next: HostScheduleTask = claimed;
      const record = (result: NonNullable<HostScheduleTask["lastResult"]>): HostScheduleTask => ({
        ...claimed,
        lastResult: result,
        runs: [result, ...claimed.runs].slice(0, HOST_SCHEDULE_RUN_LIMIT),
      });
      try {
        const started = await this.#start(claimed);
        next = record({ status: "started", at: now.toISOString(), threadId: started.threadId });
      } catch (error) {
        next = record({ status: "failed", at: now.toISOString(), error: clip(error) });
      }
      const updated = tasks.map((entry) => (entry.id === id ? next : entry));
      await this.#write(updated);
      return hostScheduleListSchema.parse({ tasks: updated });
    });
  }

  async #save(draft: HostScheduleDraft): Promise<HostScheduleList> {
    if (!path.isAbsolute(draft.cwd)) throw new Error("Workspace must be an absolute path");
    const directory = await stat(draft.cwd).catch(() => undefined);
    if (!directory?.isDirectory()) throw new Error("Workspace directory is unavailable");
    const tasks = await this.#read();
    const existing = draft.id ? tasks.find((task) => task.id === draft.id) : undefined;
    if (draft.id && !existing) throw new Error("Automatic task was removed");
    if (!existing && tasks.length >= 32) throw new Error("At most 32 automatic tasks");
    const weekdays = normalizedWeekdays(draft.repeat, draft.weekdays);
    const saved = hostScheduleTaskSchema.parse({
      ...draft,
      weekdays,
      id: existing?.id ?? randomUUID(),
      runs: existing?.runs ?? [],
      ...(existing?.lastRunOn ? { lastRunOn: existing.lastRunOn } : {}),
      ...(existing?.lastResult ? { lastResult: existing.lastResult } : {}),
    });
    const updated = existing
      ? tasks.map((task) => (task.id === saved.id ? saved : task))
      : [...tasks, saved];
    await this.#write(updated);
    return hostScheduleListSchema.parse({ tasks: updated });
  }

  async #read(): Promise<HostScheduleTask[]> {
    try {
      const value: unknown = JSON.parse(await readFile(this.#file, "utf8"));
      if (!isRecord(value) || value.formatVersion !== 1) {
        throw new Error("Automatic task file is unreadable");
      }
      return hostScheduleListSchema.parse({ tasks: value.tasks }).tasks;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  async #write(tasks: readonly HostScheduleTask[]): Promise<void> {
    const body = JSON.stringify({ formatVersion: 1, tasks }, null, 2);
    await mkdir(path.dirname(this.#file), { recursive: true });
    const temporary = `${this.#file}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, body, "utf8");
      await replaceFile(temporary, this.#file);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  #enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.#chain.then(operation, operation);
    this.#chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

function normalizedWeekdays(
  repeat: HostScheduleTask["repeat"],
  weekdays: readonly number[],
): number[] {
  const selected = hostScheduleActiveWeekdays(repeat, weekdays);
  if (repeat === "weekly" && selected.length !== 1) {
    throw new Error("A weekly task needs one weekday");
  }
  if (repeat === "custom" && selected.length === 0) {
    throw new Error("Choose at least one weekday");
  }
  return repeat === "daily" ? [] : [...selected];
}

function localDate(now: Date): string {
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

function threadIdFrom(result: unknown): string {
  if (!isRecord(result) || !isRecord(result.thread) || typeof result.thread.id !== "string") {
    throw new Error("Host did not return a Thread");
  }
  return result.thread.id;
}

function clip(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 2000);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
