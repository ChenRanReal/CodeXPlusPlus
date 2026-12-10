import { createHash, randomUUID } from "node:crypto";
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
  type HostScheduleResult,
  type HostScheduleTask,
  type ClientThreadSnapshot,
} from "@codexhost/shared-contracts";

import { replaceFile } from "./atomic-replace.js";
import { rewriteDelegationMentionText } from "./delegation-mention-rewrite.js";

const CHECK_INTERVAL_MS = 30_000;
const RESULT_CHECK_INTERVAL_MS = 5 * 60_000;
/** Repeats a start that never opened a thread. The prompt has not been sent. */
const LAUNCH_RETRY_LIMIT = 2;

/** Starts one attempt and returns its chat and accepted Turn IDs. */
export interface HostScheduleStart {
  (task: HostScheduleTask): Promise<{ threadId: string; turnId?: string }>;
}

interface HostScheduleReply {
  result?: unknown;
  error?: { code?: number; message: string };
}

/** The prompt may have been delivered, so the scheduler cannot safely send it again. */
class UnconfirmedScheduleStart extends Error {
  /** Retains the chat link when Turn submission cannot be verified. */
  constructor(
    readonly threadId: string,
    message: string,
  ) {
    super(message);
  }
}

/** An observed result for the Turn in the attempt's dedicated chat. */
export type HostScheduleObservation = {
  status: "running" | "succeeded" | "failed" | "interrupted" | "unknown";
  error?: string;
};

/** Resolves the accepted Turn, using its unique prompt only when native history rebuilt its ID. */
export function observeHostScheduleRun(
  snapshot: ClientThreadSnapshot,
  attempt: HostScheduleResult,
): HostScheduleObservation {
  if (
    snapshot.activeTurnId ||
    snapshot.thread.status.type === "active" ||
    snapshot.interactions.length
  ) {
    return { status: "running" };
  }
  const { data } = snapshot.turnsPage;
  const soleTurn = data.length === 1 ? data[0] : undefined;
  const turn =
    data.find(({ id }) => id === attempt.turnId) ??
    (attempt.promptDigest &&
    soleTurn?.items.some(
      (item) =>
        item.type === "userMessage" &&
        Array.isArray(item.content) &&
        item.content.length === 1 &&
        isRecord(item.content[0]) &&
        item.content[0].type === "text" &&
        typeof item.content[0].text === "string" &&
        schedulePromptDigest(item.content[0].text) === attempt.promptDigest,
    )
      ? soleTurn
      : undefined) ??
    (!attempt.turnId && !attempt.promptDigest ? soleTurn : undefined);
  if (!turn || turn.codexhostTurnOutcome?.status === "unknown") return { status: "unknown" };
  switch (turn.status) {
    case "inProgress":
    case "running":
      return { status: "running" };
    case "completed":
      return { status: "succeeded" };
    case "interrupted":
      return { status: "interrupted" };
    case "failed":
      return { status: "failed", ...(turn.error?.message ? { error: turn.error.message } : {}) };
    default:
      return { status: "unknown" };
  }
}

/** Opens one external Thread and sends the task prompt. A title failure still starts the Turn. */
export async function runHostScheduleTurn(
  request: (method: string, params: Record<string, unknown>) => Promise<HostScheduleReply>,
  task: HostScheduleTask,
): Promise<{ threadId: string; turnId: string }> {
  const started = await request("thread/start", {
    cwd: task.cwd,
    model: encodeHarnessPluginRoute({
      harnessId: task.harnessId,
      model: { id: task.modelId },
      ...(task.thinkingOptionId ? { thinkingOptionId: task.thinkingOptionId } : {}),
      ...(task.contextWindowOptionId ? { contextWindowOptionId: task.contextWindowOptionId } : {}),
      ...(task.permissionModeId ? { permissionModeId: task.permissionModeId } : {}),
    }),
  });
  if (started.error) throw new Error(started.error.message);
  const threadId = threadIdFrom(started.result);
  await request("thread/name/set", { threadId, name: task.name }).catch(() => undefined);
  const turn = await request("turn/start", {
    threadId,
    input: [{ type: "text", text: task.prompt }],
  }).catch((error: unknown) => {
    throw new UnconfirmedScheduleStart(threadId, clip(error));
  });
  if (turn.error?.code === -32093) throw new UnconfirmedScheduleStart(threadId, turn.error.message);
  if (turn.error) throw new Error(turn.error.message);
  if (
    !isRecord(turn.result) ||
    !isRecord(turn.result.turn) ||
    typeof turn.result.turn.id !== "string"
  ) {
    throw new UnconfirmedScheduleStart(threadId, "Host did not confirm the Turn identity");
  }
  return { threadId, turnId: turn.result.turn.id };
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
  readonly #observe?: (attempt: HostScheduleResult) => Promise<HostScheduleObservation>;
  readonly #diagnose: (error: unknown) => void;
  readonly #now: () => Date;
  #chain: Promise<unknown> = Promise.resolve();
  #timer: NodeJS.Timeout | undefined;
  #stopped = false;
  #ticking = false;

  constructor(options: {
    file: string;
    startRun: HostScheduleStart;
    observeRun?: (attempt: HostScheduleResult) => Promise<HostScheduleObservation>;
    diagnose(error: unknown): void;
    now?: () => Date;
  }) {
    this.#file = options.file;
    this.#start = options.startRun;
    if (options.observeRun) this.#observe = options.observeRun;
    this.#diagnose = options.diagnose;
    this.#now = options.now ?? (() => new Date());
  }

  start(): void {
    if (this.#stopped || this.#timer) return;
    this.#timer = setInterval(() => this.#tick(), CHECK_INTERVAL_MS);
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

  /** An intentional stop cancels automatic replay while retaining the observed result in history. */
  suppressAttemptRetry(threadId: string, turnId: string): Promise<void> {
    return this.#enqueue(async () => {
      const tasks = await this.#read();
      for (const task of tasks) {
        const attempt = latestAutomaticAttempt(task);
        if (
          attempt?.checkAt &&
          !attempt.retrySuppressed &&
          attempt.threadId === threadId &&
          attempt.turnId === turnId
        ) {
          await this.#replaceTask(
            tasks,
            recordAttempt(task, { ...attempt, retrySuppressed: true }, attempt),
          );
          return;
        }
      }
    });
  }

  run(id: string): Promise<HostScheduleList> {
    return this.#enqueue(async () => {
      const tasks = await this.#read();
      const task = tasks.find((entry) => entry.id === id);
      if (!task) throw new Error("Automatic task was removed");
      const now = this.#now();
      const claimed = hostScheduleIsDue(task, now) ? { ...task, lastRunOn: localDate(now) } : task;
      if (claimed !== task) await this.#replaceTask(tasks, claimed);
      const at = now.toISOString();
      const promptDigest = schedulePromptDigest(rewriteDelegationMentionText(task.prompt));
      let result: HostScheduleResult;
      try {
        const { threadId, turnId } = await this.#start(claimed);
        result = {
          status: "started",
          at,
          threadId,
          promptDigest,
          ...(turnId ? { turnId, checkAt: nextResultCheck(now) } : {}),
        };
      } catch (error) {
        result =
          error instanceof UnconfirmedScheduleStart
            ? {
                status: "unknown",
                at,
                threadId: error.threadId,
                promptDigest,
                error: clip(error),
                checkAt: nextResultCheck(now),
              }
            : { status: "failed", at, error: clip(error) };
      }
      return this.#replaceTask(tasks, recordAttempt(claimed, result));
    });
  }

  async #tick(): Promise<void> {
    if (this.#ticking || this.#stopped) return;
    this.#ticking = true;
    try {
      const now = this.#now();
      const due = (await this.list()).tasks.filter(
        (task) =>
          hostScheduleIsDue(task, now) ||
          resultCheckDue(latestAutomaticAttempt(task), now) ||
          unscheduledRunDue(task, now),
      );
      for (const task of due) {
        if (this.#stopped) return;
        await this.#enqueue(() => this.#advance(task.id)).catch(this.#diagnose);
      }
    } catch (error) {
      this.#diagnose(error);
    } finally {
      this.#ticking = false;
    }
  }

  /**
   * Settles an immediate run. Those runs are not automatic attempts, so a failed
   * result is recorded and is not started again.
   */
  async #checkUnscheduledRuns(
    tasks: HostScheduleTask[],
    task: HostScheduleTask,
    now: Date,
  ): Promise<HostScheduleTask> {
    let current = task;
    const open = current.runs.find((run) => run.checkAt && run.scheduledFor === undefined);
    if (open && resultCheckDue(open, now)) {
      current = await this.#finishOpenRun(tasks, current, open, now);
    }
    const head = current.runs[0];
    if (
      head &&
      head.status === "started" &&
      head.threadId &&
      !head.checkAt &&
      head.scheduledFor === undefined
    ) {
      current = await this.#finishOpenRun(tasks, current, head, now);
    }
    return current;
  }

  /** Records the observed result of one immediate run and keeps watching while it is active. */
  async #finishOpenRun(
    tasks: HostScheduleTask[],
    task: HostScheduleTask,
    attempt: HostScheduleResult,
    now: Date,
  ): Promise<HostScheduleTask> {
    const observation: HostScheduleObservation =
      this.#observe && attempt.threadId
        ? await this.#observe(attempt).catch((): HostScheduleObservation => ({ status: "unknown" }))
        : { status: "unknown" };
    const status = observation.status === "running" ? "started" : observation.status;
    const wait =
      observation.status === "running" ||
      (status === "unknown" && localDate(new Date(attempt.at)) === localDate(now));
    const error = observation.error ?? (status === "unknown" ? attempt.error : undefined);
    const { checkAt: _previousCheck, error: _previousError, ...previous } = attempt;
    const checked: HostScheduleResult = {
      ...previous,
      status,
      ...(error ? { error: clip(error) } : {}),
      ...(wait ? { checkAt: nextResultCheck(now) } : {}),
    };
    const updated = recordAttempt(task, checked, attempt);
    await this.#replaceTask(tasks, updated);
    return updated;
  }

  /** Checks one automatic attempt and starts the next eligible attempt. Runs under the file queue. */
  async #advance(id: string): Promise<void> {
    if (this.#stopped) return;
    const tasks = await this.#read();
    let task = tasks.find((entry) => entry.id === id);
    if (!task) return;
    const now = this.#now();
    task = await this.#checkUnscheduledRuns(tasks, task, now);
    if (this.#stopped) return;
    const day = localDate(this.#now());
    let attempt = latestAutomaticAttempt(task);
    if (attempt?.checkAt) {
      if (!resultCheckDue(attempt, now)) return;
      if (attempt.status === "started" || attempt.status === "unknown") {
        const { checkAt: _previousCheck, error: previousError, ...previous } = attempt;
        const observation: HostScheduleObservation =
          this.#observe && attempt.threadId
            ? await this.#observe(attempt).catch((): HostScheduleObservation => ({
                status: "unknown",
              }))
            : { status: "unknown" as const };
        const status = observation.status === "running" ? "started" : observation.status;
        const wait =
          observation.status === "running" ||
          (status === "unknown" && attempt.scheduledFor === day);
        const retry =
          (status === "failed" || status === "interrupted") && canRetry(task, attempt, day);
        const error = observation.error ?? (status === "unknown" ? previousError : undefined);
        const checked: HostScheduleResult = {
          ...previous,
          status,
          ...(error ? { error: clip(error) } : {}),
          ...(wait
            ? { checkAt: nextResultCheck(this.#now()) }
            : retry
              ? { checkAt: now.toISOString() }
              : {}),
        };
        task = recordAttempt(task, checked, attempt);
        await this.#replaceTask(tasks, task);
        attempt = checked;
        if (wait) return;
      }
      if (
        (attempt.status === "failed" || attempt.status === "interrupted") &&
        attempt.checkAt &&
        canRetry(task, attempt, localDate(this.#now()))
      ) {
        const { checkAt: _plannedRetry, ...settled } = attempt;
        await this.#startAutomaticAttempt(
          tasks,
          recordAttempt(task, settled, attempt),
          day,
          (attempt.retry ?? 0) + 1,
        );
        return;
      }
      if (attempt.checkAt) {
        const { checkAt: _plannedRetry, ...settled } = attempt;
        task = recordAttempt(task, settled, attempt);
        await this.#replaceTask(tasks, task);
      }
    }
    if (!this.#stopped && hostScheduleIsDue(task, this.#now())) {
      await this.#startAutomaticAttempt(tasks, task, localDate(this.#now()), 0);
    }
  }

  /** Claims an attempt on disk before sending its prompt, so ambiguous starts cannot be replayed. */
  async #startAutomaticAttempt(
    tasks: HostScheduleTask[],
    task: HostScheduleTask,
    day: string,
    retry: number,
  ) {
    if (this.#stopped) return;
    const now = this.#now();
    if (localDate(now) !== day) return;
    const attempt: HostScheduleResult = {
      status: "unknown",
      at: now.toISOString(),
      scheduledFor: day,
      retry,
      promptDigest: schedulePromptDigest(rewriteDelegationMentionText(task.prompt)),
    };
    const claimed = recordAttempt({ ...task, lastRunOn: day }, attempt);
    await this.#replaceTask(tasks, claimed);
    let result: HostScheduleResult;
    try {
      const { threadId, turnId } = await this.#start(claimed);
      result = {
        ...attempt,
        status: "started",
        threadId,
        ...(turnId ? { turnId, checkAt: nextResultCheck(now) } : {}),
      };
    } catch (error) {
      result =
        error instanceof UnconfirmedScheduleStart
          ? {
              ...attempt,
              threadId: error.threadId,
              error: clip(error),
              checkAt: nextResultCheck(now),
            }
          : {
              ...attempt,
              status: "failed",
              error: clip(error),
              ...(canRetry(task, attempt, day) ? { checkAt: nextResultCheck(now) } : {}),
            };
    }
    await this.#replaceTask(tasks, recordAttempt(claimed, result, attempt));
  }

  /** Writes the latest version of one task while retaining the other scheduled tasks. */
  async #replaceTask(tasks: HostScheduleTask[], task: HostScheduleTask): Promise<HostScheduleList> {
    const updated = tasks.map((entry) => (entry.id === task.id ? task : entry));
    await this.#write(updated);
    return hostScheduleListSchema.parse({ tasks: updated });
  }

  async #save(draft: HostScheduleDraft): Promise<HostScheduleList> {
    if (!path.isAbsolute(draft.cwd)) throw new Error("Workspace must be an absolute path");
    const directory = await stat(draft.cwd).catch(() => undefined);
    if (!directory?.isDirectory()) throw new Error("Workspace directory is unavailable");
    const tasks = await this.#read();
    let existing = draft.id ? tasks.find((task) => task.id === draft.id) : undefined;
    if (draft.id && !existing) throw new Error("Automatic task was removed");
    if (!existing && tasks.length >= 32) throw new Error("At most 32 automatic tasks");
    const weekdays = normalizedWeekdays(draft.repeat, draft.weekdays);
    const pending = existing && latestAutomaticAttempt(existing);
    if (existing && pending?.checkAt && (!draft.enabled || executionChanged(existing, draft))) {
      existing = recordAttempt(existing, { ...pending, retrySuppressed: true }, pending);
    }
    const saved = hostScheduleTaskSchema.parse({
      ...draft,
      weekdays,
      ...(draft.maxRetries === undefined && existing?.maxRetries !== undefined
        ? { maxRetries: existing.maxRetries }
        : {}),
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

/** Normalizes line endings before fingerprinting a submitted or replayed prompt. */
function schedulePromptDigest(prompt: string): string {
  return createHash("sha256").update(prompt.trim().replaceAll("\r\n", "\n")).digest("hex");
}

/** Finds the current automatic attempt even if a manual run is newer. */
function latestAutomaticAttempt(task: HostScheduleTask): HostScheduleResult | undefined {
  return task.runs.find(({ scheduledFor }) => scheduledFor !== undefined);
}

/** An immediate run is due when its check time has arrived, or it has never been checked. */
function unscheduledRunDue(task: HostScheduleTask, now: Date): boolean {
  const open = task.runs.find((run) => run.checkAt && run.scheduledFor === undefined);
  if (open && resultCheckDue(open, now)) return true;
  const head = task.runs[0];
  return (
    !!head &&
    head.status === "started" &&
    !!head.threadId &&
    !head.checkAt &&
    head.scheduledFor === undefined
  );
}

/** Checks only attempts that reached their next polling or retry time. */
function resultCheckDue(attempt: HostScheduleResult | undefined, now: Date): boolean {
  return !!attempt?.checkAt && Date.parse(attempt.checkAt) <= now.getTime();
}

/** Delay the next result check or confirmed start retry by five minutes. */
function nextResultCheck(now: Date): string {
  return new Date(now.getTime() + RESULT_CHECK_INTERVAL_MS).toISOString();
}

/**
 * Retries stay on the original local day. A start that never opened a thread is
 * repeated even when the task's retry limit is zero, because its prompt was not sent.
 * A started thread still follows only the configured limit.
 */
function canRetry(task: HostScheduleTask, attempt: HostScheduleResult, day: string): boolean {
  const configured = task.maxRetries ?? 0;
  const limit = attempt.threadId ? configured : Math.max(configured, LAUNCH_RETRY_LIMIT);
  return (
    task.enabled &&
    !attempt.retrySuppressed &&
    attempt.scheduledFor === day &&
    (attempt.retry ?? 0) < limit
  );
}

/** Replacing the prompt or its execution context cancels retries of the old configuration. */
function executionChanged(task: HostScheduleTask, draft: HostScheduleDraft): boolean {
  return (
    task.prompt !== draft.prompt ||
    task.cwd !== draft.cwd ||
    task.harnessId !== draft.harnessId ||
    task.modelId !== draft.modelId ||
    task.thinkingOptionId !== draft.thinkingOptionId ||
    task.contextWindowOptionId !== draft.contextWindowOptionId ||
    task.permissionModeId !== draft.permissionModeId
  );
}

/** Insert an attempt or update its existing row without moving an older result ahead of newer runs. */
function recordAttempt(
  task: HostScheduleTask,
  result: HostScheduleResult,
  previous?: HostScheduleResult,
): HostScheduleTask {
  const index = previous ? task.runs.indexOf(previous) : -1;
  const runs =
    index === -1
      ? [result, ...task.runs].slice(0, HOST_SCHEDULE_RUN_LIMIT)
      : task.runs.with(index, result);
  return { ...task, runs, ...(index <= 0 ? { lastResult: result } : {}) };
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
