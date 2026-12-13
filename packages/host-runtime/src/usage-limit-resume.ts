import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { replaceFile } from "./atomic-replace.js";
import { isQuotaOrAvailabilityFailure } from "./delegation-workflow-runner.js";

const TICK_INTERVAL_MS = 30_000;
/** A running Turn means the limit lifted by itself; recheck without spending an attempt. */
const BUSY_RECHECK_MS = 5 * 60_000;
/** Retries for one Thread in a row before the resume gives up and waits for the user. */
export const USAGE_LIMIT_RESUME_MAX_ATTEMPTS = 3;
/** A limit that did not lift keeps failing; retry later rather than every tick. */
const FIRST_RETRY_DELAY_MS = 15 * 60_000;
const RETRY_DELAYS_MS = [FIRST_RETRY_DELAY_MS, 30 * 60_000, 60 * 60_000];
/** How long consecutive failures on one Thread keep counting toward the retry limit. */
const STREAK_WINDOW_MS = 60 * 60_000;

/**
 * Sent as its own Turn once the quota lifts. The Thread already holds the interrupted work, so
 * the prompt only has to say where to pick it up and not to redo finished steps.
 */
export const USAGE_LIMIT_RESUME_PROMPT =
  "The usage limit that stopped the previous Turn has lifted. Continue that work from where it " +
  "stopped, without repeating steps that already completed. Report what remains if you cannot " +
  "finish it in this Turn.";

export type UsageLimitResumeSource = "schedule" | "delegation";

export interface UsageLimitResumeRecord {
  threadId: string;
  source: UsageLimitResumeSource;
  /** The failure text that identified the quota stop, kept for the user-facing list. */
  error: string;
  attempts: number;
  /** Epoch milliseconds for the next check or send. */
  nextAttemptAt: number;
  createdAt: string;
}

export interface UsageLimitResumeApi {
  list(): Promise<UsageLimitResumeRecord[]>;
  cancel(threadId: string): Promise<boolean>;
}

export interface UsageLimitResumeNotified {
  event: "resumed" | "exhausted" | "gone";
  record: UsageLimitResumeRecord;
}

export interface UsageLimitResumeOptions {
  /** Persisted queue; omit to keep the queue in memory only. */
  file?: string;
  /** Reads a Thread cheaply: only whether a Turn is active and whether the Thread still exists. */
  read: (threadId: string) => Promise<{ activeTurnId?: string | null } | null>;
  /** Prepares the resume Turn and returns once it is accepted. */
  send: (threadId: string, text: string) => Promise<unknown>;
  notify?: (event: UsageLimitResumeNotified) => void;
  now?: () => number;
  diagnose?: (error: unknown) => void;
}

interface PersistedResume {
  version: 1;
  records: UsageLimitResumeRecord[];
  streaks: Array<{ threadId: string; count: number; at: number }>;
}

function parsePersisted(value: string): PersistedResume | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const file = parsed as Partial<PersistedResume>;
  if (file.version !== 1 || !Array.isArray(file.records)) return null;
  const records = file.records.filter(
    (record): record is UsageLimitResumeRecord =>
      Boolean(record) &&
      typeof record === "object" &&
      typeof record.threadId === "string" &&
      typeof record.attempts === "number" &&
      typeof record.nextAttemptAt === "number" &&
      (record.source === "schedule" || record.source === "delegation"),
  );
  const streaks = Array.isArray(file.streaks)
    ? file.streaks.filter((streak) => Boolean(streak) && typeof streak.threadId === "string")
    : [];
  return { version: 1, records, streaks };
}

/**
 * Resumes Turns that stopped on a Harness usage limit.
 *
 * The queue is deliberately small: it waits for the limit to lift, sends one continuation Turn,
 * and stops after a few consecutive failures so a limit that never lifts cannot retry all night.
 * It never switches accounts — the Thread keeps the Harness and account the user chose.
 */
export class UsageLimitResumeService implements UsageLimitResumeApi {
  readonly #file: string | undefined;
  readonly #read: UsageLimitResumeOptions["read"];
  readonly #send: UsageLimitResumeOptions["send"];
  readonly #notify: UsageLimitResumeOptions["notify"];
  readonly #now: () => number;
  readonly #diagnose: (error: unknown) => void;
  readonly #records = new Map<string, UsageLimitResumeRecord>();
  readonly #streaks = new Map<string, { count: number; at: number }>();
  readonly #ready: Promise<void>;
  #timer: ReturnType<typeof setInterval> | undefined;
  #ticking = false;
  #persistQueue: Promise<unknown> = Promise.resolve();
  #persistSequence = 0;

  constructor(options: UsageLimitResumeOptions) {
    this.#file = options.file;
    this.#read = options.read;
    this.#send = options.send;
    this.#notify = options.notify;
    this.#now = options.now ?? Date.now;
    this.#diagnose = options.diagnose ?? (() => {});
    this.#ready = this.#load();
  }

  /** Queues a resume when the failure is a usage limit; returns whether it queued one. */
  async noteFailure(input: {
    threadId: string;
    source: UsageLimitResumeSource;
    errorMessage?: string;
    errorCode?: string;
  }): Promise<boolean> {
    await this.#ready;
    if (!isQuotaOrAvailabilityFailure(input.errorMessage, input.errorCode)) return false;
    if (this.#records.has(input.threadId)) return false;
    const now = this.#now();
    const streak = this.#streakFor(input.threadId, now);
    if (streak.count >= USAGE_LIMIT_RESUME_MAX_ATTEMPTS) return false;
    const record: UsageLimitResumeRecord = {
      threadId: input.threadId,
      source: input.source,
      error: (input.errorMessage ?? "usage limit").slice(0, 500),
      attempts: 0,
      nextAttemptAt: now + FIRST_RETRY_DELAY_MS,
      createdAt: new Date(now).toISOString(),
    };
    this.#records.set(record.threadId, record);
    try {
      await this.#persist();
    } catch (error) {
      this.#diagnose(error);
    }
    this.#schedule();
    return true;
  }

  async list(): Promise<UsageLimitResumeRecord[]> {
    await this.#ready;
    return [...this.#records.values()].map((record) => ({ ...record }));
  }

  /** Drops a queued resume, for a Thread the user continued or cancelled by hand. */
  async cancel(threadId: string): Promise<boolean> {
    await this.#ready;
    if (!this.#records.delete(threadId)) return false;
    await this.#persist().catch((error: unknown) => this.#diagnose(error));
    return true;
  }

  /** Checks due resumes now. The Host calls it when a Thread goes idle; tests drive time this way. */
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
      this.#diagnose(new Error(`Ignoring unreadable usage limit resume file: ${this.#file}`));
      return;
    }
    const now = this.#now();
    for (const record of persisted.records) this.#records.set(record.threadId, record);
    for (const streak of persisted.streaks) {
      if (now - streak.at <= STREAK_WINDOW_MS) {
        this.#streaks.set(streak.threadId, { count: streak.count, at: streak.at });
      }
    }
    if (this.#records.size > 0) this.#schedule();
  }

  #streakFor(threadId: string, now: number): { count: number; at: number } {
    const existing = this.#streaks.get(threadId);
    if (!existing || now - existing.at > STREAK_WINDOW_MS) {
      const fresh = { count: 0, at: now };
      this.#streaks.set(threadId, fresh);
      return fresh;
    }
    existing.at = now;
    return existing;
  }

  #schedule(): void {
    if (this.#timer || this.#records.size === 0) return;
    this.#timer = setInterval(() => {
      void this.#tick();
    }, TICK_INTERVAL_MS);
    // A queued resume must not keep the Host process alive.
    this.#timer.unref?.();
  }

  async #tick(): Promise<void> {
    if (this.#ticking) return;
    this.#ticking = true;
    try {
      const now = this.#now();
      for (const record of [...this.#records.values()]) {
        if (record.nextAttemptAt > now) continue;
        await this.#advance(record);
      }
    } finally {
      this.#ticking = false;
      if (this.#records.size === 0) this.stop();
    }
  }

  async #advance(record: UsageLimitResumeRecord): Promise<void> {
    const now = this.#now();
    let active: string | null | undefined;
    try {
      const snapshot = await this.#read(record.threadId);
      if (snapshot === null) {
        await this.#drop(record, "gone");
        return;
      }
      active = snapshot.activeTurnId;
    } catch (error) {
      // An unreadable Thread is not proof that it is gone; check again later.
      this.#diagnose(error);
      record.nextAttemptAt = now + BUSY_RECHECK_MS;
      return;
    }
    if (active) {
      record.nextAttemptAt = now + BUSY_RECHECK_MS;
      return;
    }
    const streak = this.#streakFor(record.threadId, now);
    if (streak.count >= USAGE_LIMIT_RESUME_MAX_ATTEMPTS) {
      await this.#drop(record, "exhausted");
      return;
    }
    try {
      await this.#send(record.threadId, USAGE_LIMIT_RESUME_PROMPT);
    } catch (error) {
      this.#diagnose(error);
      record.nextAttemptAt = now + BUSY_RECHECK_MS;
      return;
    }
    streak.count += 1;
    record.attempts += 1;
    this.#records.delete(record.threadId);
    await this.#persist().catch((error: unknown) => this.#diagnose(error));
    this.#notify?.({ event: "resumed", record: { ...record } });
  }

  async #drop(record: UsageLimitResumeRecord, event: "gone" | "exhausted"): Promise<void> {
    this.#records.delete(record.threadId);
    await this.#persist().catch((error: unknown) => this.#diagnose(error));
    this.#notify?.({ event, record: { ...record } });
  }

  #persist(): Promise<void> {
    const run = this.#persistQueue.then(async () => {
      if (!this.#file) return;
      const now = this.#now();
      const payload: PersistedResume = {
        version: 1,
        records: [...this.#records.values()],
        streaks: [...this.#streaks.entries()]
          .filter(([, streak]) => now - streak.at <= STREAK_WINDOW_MS)
          .map(([threadId, streak]) => ({ threadId, ...streak })),
      };
      await mkdir(path.dirname(this.#file), { recursive: true, mode: 0o700 });
      this.#persistSequence += 1;
      const temporary = `${this.#file}.${process.pid}.${this.#persistSequence}.tmp`;
      await writeFile(temporary, JSON.stringify(payload, null, 2), {
        encoding: "utf8",
        mode: 0o600,
      });
      await replaceFile(temporary, this.#file);
    });
    this.#persistQueue = run.catch(() => undefined);
    return run;
  }
}
