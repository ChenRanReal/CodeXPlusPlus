import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { replaceFile } from "./atomic-replace.js";
import { isQuotaOrAvailabilityFailure } from "./delegation-workflow-runner.js";
import { DelegationControlError } from "./delegation-types.js";

const TICK_INTERVAL_MS = 30_000;
const FIRST_RETRY_DELAY_MS = 15 * 60_000;
const RETRY_DELAYS_MS = [FIRST_RETRY_DELAY_MS, 30 * 60_000, 60 * 60_000];

/**
 * 取第 `attempt` 次重试应等待的时长；超出表长时沿用最后一档。
 * @param attempt 已经失败的次数，从 1 开始。
 * @returns 该次重试前的等待毫秒数。
 */
function retryDelayForAttempt(attempt: number): number {
  const delay = RETRY_DELAYS_MS[Math.min(attempt - 1, RETRY_DELAYS_MS.length - 1)];
  if (delay === undefined) throw new Error("RETRY_DELAYS_MS must not be empty");
  return delay;
}
export const SCHEDULED_SEND_MAX_ATTEMPTS = 3;
const MESSAGE_MAX = 100_000;

export type ScheduledSendMode = "at" | "quota";

export interface ScheduledSendRecord {
  id: string;
  threadId: string;
  message: string;
  mode: ScheduledSendMode;
  /** Epoch ms when the next send attempt should run. */
  sendAt: number;
  /** For quota mode: the expected reset time the user provided. */
  resetsAt?: number;
  attempts: number;
  createdAt: string;
  status: "pending" | "sent" | "cancelled" | "exhausted";
  lastError?: string;
}

export interface ScheduledSendApi {
  list(): Promise<ScheduledSendRecord[]>;
  schedule(input: {
    threadId: string;
    message: string;
    mode: ScheduledSendMode;
    at?: string;
    resetsAt?: string;
  }): Promise<ScheduledSendRecord>;
  cancel(id: string): Promise<boolean>;
  /** Force a due check now; tests and Host idle hooks call this. */
  checkNow(): Promise<void>;
}

export interface ScheduledSendOptions {
  file?: string;
  send: (threadId: string, text: string) => Promise<unknown>;
  /** Cheap existence check; null means the Thread is gone. */
  read: (threadId: string) => Promise<{ activeTurnId?: string | null } | null>;
  now?: () => number;
  newId?: () => string;
  diagnose?: (error: unknown) => void;
  notify?: (event: "sent" | "exhausted" | "gone", record: ScheduledSendRecord) => void;
}

interface Persisted {
  version: 1;
  records: ScheduledSendRecord[];
}

function parsePersisted(value: string): Persisted | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const file = parsed as Partial<Persisted>;
  if (file.version !== 1 || !Array.isArray(file.records)) return null;
  const records = file.records.filter(
    (record): record is ScheduledSendRecord =>
      Boolean(record) &&
      typeof record === "object" &&
      typeof record.id === "string" &&
      typeof record.threadId === "string" &&
      typeof record.message === "string" &&
      (record.mode === "at" || record.mode === "quota") &&
      typeof record.sendAt === "number" &&
      typeof record.attempts === "number" &&
      (record.status === "pending" ||
        record.status === "sent" ||
        record.status === "cancelled" ||
        record.status === "exhausted"),
  );
  return { version: 1, records };
}

function invalid(message: string): DelegationControlError {
  return new DelegationControlError("INVALID_ARGUMENT", message);
}

function parseInstant(value: string, field: string): number {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) throw invalid(`${field} must be an ISO-8601 timestamp`);
  return ms;
}

/**
 * Holds a user-authored message until a set time or until a known quota reset,
 * then sends it on the same Thread. Distinct from usage-limit resume (fixed
 * continuation prompt after a failed Turn) and from Host schedules (new Thread).
 *
 * Never switches accounts. On a still-exhausted quota after the reset time, it
 * backs off a few times and then stops so the Host cannot retry all night.
 */
export class ScheduledSendService implements ScheduledSendApi {
  readonly #file: string | undefined;
  readonly #send: ScheduledSendOptions["send"];
  readonly #read: ScheduledSendOptions["read"];
  readonly #now: () => number;
  readonly #newId: () => string;
  readonly #diagnose: (error: unknown) => void;
  readonly #notify: ScheduledSendOptions["notify"];
  readonly #records = new Map<string, ScheduledSendRecord>();
  readonly #ready: Promise<void>;
  #timer: ReturnType<typeof setInterval> | undefined;
  #ticking = false;
  #persistQueue: Promise<unknown> = Promise.resolve();

  constructor(options: ScheduledSendOptions) {
    this.#file = options.file;
    this.#send = options.send;
    this.#read = options.read;
    this.#now = options.now ?? Date.now;
    this.#newId = options.newId ?? (() => randomBytes(4).toString("hex"));
    this.#diagnose = options.diagnose ?? (() => {});
    this.#notify = options.notify;
    this.#ready = this.#load();
  }

  async list(): Promise<ScheduledSendRecord[]> {
    await this.#ready;
    return [...this.#records.values()]
      .filter((record) => record.status === "pending")
      .map((record) => ({ ...record }))
      .sort((a, b) => a.sendAt - b.sendAt);
  }

  async schedule(input: {
    threadId: string;
    message: string;
    mode: ScheduledSendMode;
    at?: string;
    resetsAt?: string;
  }): Promise<ScheduledSendRecord> {
    await this.#ready;
    const threadId = input.threadId.trim();
    if (!threadId) throw invalid("threadId is required");
    const message = input.message.trim();
    if (!message) throw invalid("message is required");
    if (message.length > MESSAGE_MAX)
      throw invalid(`message must be at most ${MESSAGE_MAX} characters`);
    const now = this.#now();
    let sendAt: number;
    let resetsAt: number | undefined;
    if (input.mode === "at") {
      if (!input.at) throw invalid("at is required when mode is at");
      sendAt = parseInstant(input.at, "at");
      if (sendAt <= now) throw invalid("at must be in the future");
    } else {
      if (!input.resetsAt) throw invalid("resetsAt is required when mode is quota");
      resetsAt = parseInstant(input.resetsAt, "resetsAt");
      sendAt = Math.max(resetsAt, now + 5_000);
    }
    const exists = await this.#read(threadId);
    if (exists === null)
      throw new DelegationControlError("THREAD_NOT_FOUND", `Thread ${threadId} was not found`);
    const record: ScheduledSendRecord = {
      id: this.#newId(),
      threadId,
      message,
      mode: input.mode,
      sendAt,
      ...(resetsAt !== undefined ? { resetsAt } : {}),
      attempts: 0,
      createdAt: new Date(now).toISOString(),
      status: "pending",
    };
    this.#records.set(record.id, record);
    await this.#persist();
    this.#schedule();
    return { ...record };
  }

  async cancel(id: string): Promise<boolean> {
    await this.#ready;
    const record = this.#records.get(id);
    if (!record || record.status !== "pending") return false;
    record.status = "cancelled";
    await this.#persist().catch((error: unknown) => this.#diagnose(error));
    return true;
  }

  async checkNow(): Promise<void> {
    await this.#ready;
    await this.#tick();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
  }

  async #load(): Promise<void> {
    if (!this.#file) return;
    let value: string;
    try {
      value = await readFile(this.#file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.#diagnose(error);
      return;
    }
    const persisted = parsePersisted(value);
    if (!persisted) {
      this.#diagnose(new Error(`Ignoring unreadable scheduled-sends file: ${this.#file}`));
      return;
    }
    for (const record of persisted.records) this.#records.set(record.id, record);
    if ([...this.#records.values()].some((record) => record.status === "pending")) this.#schedule();
  }

  #schedule(): void {
    if (this.#timer) return;
    if (![...this.#records.values()].some((record) => record.status === "pending")) return;
    this.#timer = setInterval(() => {
      void this.#tick();
    }, TICK_INTERVAL_MS);
    this.#timer.unref?.();
  }

  async #tick(): Promise<void> {
    if (this.#ticking) return;
    this.#ticking = true;
    try {
      const now = this.#now();
      for (const record of [...this.#records.values()]) {
        if (record.status !== "pending" || record.sendAt > now) continue;
        await this.#advance(record);
      }
    } finally {
      this.#ticking = false;
      if (![...this.#records.values()].some((record) => record.status === "pending")) this.stop();
    }
  }

  async #advance(record: ScheduledSendRecord): Promise<void> {
    let snapshot: { activeTurnId?: string | null } | null;
    try {
      snapshot = await this.#read(record.threadId);
    } catch (error) {
      this.#diagnose(error);
      record.sendAt = this.#now() + 5 * 60_000;
      await this.#persist().catch((persistError: unknown) => this.#diagnose(persistError));
      return;
    }
    if (snapshot === null) {
      record.status = "cancelled";
      record.lastError = "thread gone";
      await this.#persist().catch((error: unknown) => this.#diagnose(error));
      this.#notify?.("gone", record);
      return;
    }
    // A running Turn means the limit may still be lifting; wait without spending an attempt.
    if (snapshot.activeTurnId) {
      record.sendAt = this.#now() + 5 * 60_000;
      await this.#persist().catch((error: unknown) => this.#diagnose(error));
      return;
    }
    try {
      await this.#send(record.threadId, record.message);
      record.status = "sent";
      record.attempts += 1;
      await this.#persist().catch((error: unknown) => this.#diagnose(error));
      this.#notify?.("sent", record);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      record.attempts += 1;
      record.lastError = message.slice(0, 500);
      if (
        record.mode === "quota" &&
        isQuotaOrAvailabilityFailure(message) &&
        record.attempts < SCHEDULED_SEND_MAX_ATTEMPTS
      ) {
        const delay = retryDelayForAttempt(record.attempts);
        record.sendAt = this.#now() + delay;
        await this.#persist().catch((persistError: unknown) => this.#diagnose(persistError));
        return;
      }
      if (record.attempts >= SCHEDULED_SEND_MAX_ATTEMPTS || record.mode === "at") {
        record.status = "exhausted";
        await this.#persist().catch((persistError: unknown) => this.#diagnose(persistError));
        this.#notify?.("exhausted", record);
        return;
      }
      record.sendAt = this.#now() + FIRST_RETRY_DELAY_MS;
      await this.#persist().catch((persistError: unknown) => this.#diagnose(persistError));
    }
  }

  #persist(): Promise<void> {
    const file = this.#file;
    if (!file) return Promise.resolve();
    const run = this.#persistQueue.then(async () => {
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      const temporary = `${file}.${String(process.pid)}.tmp`;
      const body: Persisted = {
        version: 1,
        records: [...this.#records.values()].map((record) => ({ ...record })),
      };
      await writeFile(temporary, JSON.stringify(body, null, 2), { encoding: "utf8", mode: 0o600 });
      await replaceFile(temporary, file);
    });
    this.#persistQueue = run.catch(() => undefined);
    return run;
  }
}
