import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import {
  harnessDailyCheckinResultSchema,
  type HarnessDailyCheckinResult,
} from "@codexplus/shared-contracts";
import type { HarnessLocalNotification } from "./plugin.js";

const HOUR_MS = 3_600_000;
const CHECK_INTERVAL_MS = 60_000;
const STATUS_REFRESH_GAP_MS = 30_000;
const RETRY_GAPS_MS = [HOUR_MS, 2 * HOUR_MS];

interface CheckinAccount {
  readonly id: string;
}

export type DailyCheckinAttempt = HarnessDailyCheckinResult & { retryAfter?: string };

interface DailyCheckinOptions<T> {
  readonly root: string;
  readonly accounts: () => readonly T[];
  readonly identity: (account: T) => string | undefined | Promise<string | undefined>;
  readonly checkin: (
    account: T,
    signal: AbortSignal,
    mayClaim: (userId: string) => boolean,
  ) => Promise<DailyCheckinAttempt>;
  readonly checkedIn: (account: T, userId: string, signal: AbortSignal) => Promise<boolean>;
  readonly accountKey?: (account: T) => string;
  readonly now?: () => number;
  readonly onAutoCheckinComplete?: (event: {
    readonly account: T;
    readonly result: HarnessDailyCheckinResult;
  }) => void | Promise<void>;
}

function dailyCheckinLocaleFamily(locale?: string): "zh-Hant" | "zh-Hans" | "en" {
  const normalized = (locale ?? Intl.DateTimeFormat().resolvedOptions().locale)
    .toLowerCase()
    .replaceAll("_", "-");
  if (!normalized.startsWith("zh")) return "en";
  if (
    normalized.startsWith("zh-tw") ||
    normalized.startsWith("zh-hk") ||
    normalized.startsWith("zh-mo") ||
    normalized.includes("-hant")
  ) {
    return "zh-Hant";
  }
  return "zh-Hans";
}

/** Formats a local OS notification when a scheduled daily check-in confirms today is signed in. */
export function formatDailyCheckinNotification(input: {
  readonly harnessName: string;
  readonly result: HarnessDailyCheckinResult;
  readonly accountLabel?: string;
  readonly locale?: string;
}): HarnessLocalNotification | null {
  const { harnessName, result, accountLabel, locale } = input;
  if (result.status !== "claimed" && result.status !== "alreadySigned") return null;
  const family = dailyCheckinLocaleFamily(locale);
  const label = accountLabel?.trim();
  const target = label
    ? family === "en"
      ? `${harnessName} (${label})`
      : `${harnessName}（${label}）`
    : harnessName;
  const credits = result.status === "claimed" ? result.credits : undefined;
  if (family === "zh-Hant") {
    return {
      title: "每日自動簽到",
      body:
        credits !== undefined
          ? `${target} 今日已簽到，領取 ${credits} 積分`
          : `${target} 今日已簽到`,
    };
  }
  if (family === "zh-Hans") {
    return {
      title: "每日自动签到",
      body:
        credits !== undefined
          ? `${target} 今日已签到，领取 ${credits} 积分`
          : `${target} 今日已签到`,
    };
  }
  return {
    title: "Daily check-in",
    body:
      credits !== undefined
        ? `${target} checked in today (+${credits} credits)`
        : `${target} checked in today`,
  };
}

interface CheckinAttempt {
  index: number;
  file: string;
  result: HarnessDailyCheckinResult;
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function writeState(file: string, contents: string): void {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, contents, { flag: "wx", mode: 0o600 });
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function providerRetryTime(now: number, retryAfter: string | undefined): number | undefined {
  if (!retryAfter) return undefined;
  const value = retryAfter.trim();
  const requested = /^\d+$/u.test(value) ? now + Number(value) * 1_000 : Date.parse(value);
  return requested > now ? Math.min(requested, Number.MAX_SAFE_INTEGER) : undefined;
}

/** Schedule daily check-ins for opted-in accounts, including a failed status read that sent no claim. */
export class DailyCheckinScheduler<T extends CheckinAccount> {
  readonly #signal = new AbortController();
  readonly #timer: ReturnType<typeof setInterval>;
  readonly #lastStatusRead = new Map<string, number>();

  readonly #now: () => number;

  constructor(private readonly options: DailyCheckinOptions<T>) {
    this.#now = options.now ?? Date.now;
    this.#timer = setInterval(() => void this.runDue().catch(() => undefined), CHECK_INTERVAL_MS);
    this.#timer.unref();
    void this.runDue().catch(() => undefined);
  }

  state(id: string, userId: string): { enabled: boolean; today?: HarnessDailyCheckinResult } {
    const user = digest(userId);
    const enabled = this.#isEnabled(id, user);
    const today = this.#latestAttempt(user, this.#clock().day)?.result;
    return { enabled, ...(today ? { today } : {}) };
  }

  /** Confirm a disputed result on directory refresh without issuing another claim. */
  async refreshState(
    account: T,
    userId: string,
  ): Promise<ReturnType<DailyCheckinScheduler<T>["state"]>> {
    const current = this.state(account.id, userId);
    const status = current.today?.status;
    if (
      status !== "unconfirmed" &&
      status !== "busy" &&
      status !== "retryScheduled" &&
      status !== "rejected"
    ) {
      return current;
    }
    const now = this.#now();
    if (now - (this.#lastStatusRead.get(userId) ?? -Infinity) < STATUS_REFRESH_GAP_MS)
      return current;
    const { day } = this.#clock();
    const user = digest(userId);
    const attempt = this.#latestAttempt(user, day);
    if (!attempt || attempt.result.status !== status) return this.state(account.id, userId);
    this.#lastStatusRead.set(userId, now);
    if (
      !(await this.options.checkedIn(account, userId, this.#signal.signal)) ||
      this.#clock().day !== day
    ) {
      return current;
    }
    const latest = this.#latestAttempt(user, day);
    if (latest?.file === attempt.file && latest.result.status === status) {
      writeState(attempt.file, '{"status":"alreadySigned"}\n');
    }
    return this.state(account.id, userId);
  }

  /** Claim today without waiting for 08:00 or a scheduled retry. */
  async claimNow(account: T): Promise<ReturnType<DailyCheckinScheduler<T>["state"]> | undefined> {
    const userId = await this.options.identity(account);
    if (!userId || !this.#isCurrent(account) || this.#signal.signal.aborted) return undefined;
    const { day } = this.#clock();
    const user = digest(userId);
    const latest = this.#latestAttempt(user, day);
    const status = latest?.result.status;
    if (status === "claimed" || status === "alreadySigned") return this.state(account.id, userId);
    if (
      status === "pending" &&
      latest &&
      this.#now() - statSync(latest.file).mtimeMs < CHECK_INTERVAL_MS
    ) {
      return this.state(account.id, userId);
    }

    const ledger = this.#ledger(user);
    const nextIndex = latest ? latest.index + 1 : 0;
    const replacing = latest !== undefined && nextIndex > RETRY_GAPS_MS.length;
    const index = replacing ? latest.index : nextIndex;
    const file = replacing ? latest.file : this.#attemptFile(user, day, index);
    if (replacing) {
      writeState(file, '{"status":"pending"}\n');
    } else {
      try {
        mkdirSync(ledger, { recursive: true, mode: 0o700 });
        writeFileSync(file, '{"status":"pending"}\n', { flag: "wx", mode: 0o600 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST")
          return this.state(account.id, userId);
        throw error;
      }
    }

    const retryAfterFile = path.join(ledger, "retry-after");
    const { retryAfter, ...result } = await this.options.checkin(
      account,
      this.#signal.signal,
      (currentUserId) =>
        currentUserId === userId && this.#clock().day === day && this.#isCurrent(account),
    );
    this.#scheduleRetry(result, retryAfter, index, day, retryAfterFile);
    writeState(file, `${JSON.stringify(result)}\n`);
    return this.state(account.id, userId);
  }

  async setEnabled(id: string, enabled: boolean): Promise<boolean> {
    const account = this.options.accounts().find((entry) => entry.id === id);
    if (!account) return false;
    if (enabled) {
      const userId = await this.options.identity(account);
      if (!userId || !this.#isCurrent(account)) return false;
      mkdirSync(this.options.root, { recursive: true, mode: 0o700 });
      writeState(this.#preference(id), digest(userId));
      await this.runDue();
    } else {
      this.disable(id);
    }
    return true;
  }

  disable(id: string): void {
    rmSync(this.#preference(id), { force: true });
  }

  async runDue(): Promise<void> {
    const { day, hour } = this.#clock();
    if (hour < 8 || this.#signal.signal.aborted || !existsSync(this.options.root)) return;
    await Promise.allSettled(this.options.accounts().map((account) => this.#run(account, day)));
  }

  close(): void {
    clearInterval(this.#timer);
    this.#signal.abort();
  }

  async #run(account: T, day: string): Promise<void> {
    if (!existsSync(this.#preference(account.id))) return;
    const userId = await this.options.identity(account);
    if (!userId) return;
    const user = digest(userId);
    if (!this.#isEnabled(account.id, user) || this.#signal.signal.aborted) return;
    const ledger = this.#ledger(user);
    const retryAfterFile = path.join(ledger, "retry-after");
    if (this.#now() < this.#blockedUntil(retryAfterFile)) return;
    const latest = this.#latestAttempt(user, day);
    const index = latest ? latest.index + 1 : 0;
    if (latest && !this.#retryReady(latest)) return;
    const file = this.#attemptFile(user, day, index);
    try {
      // Ledger entry is exclusive across Host processes and survives a restart during a claim.
      mkdirSync(ledger, { recursive: true, mode: 0o700 });
      writeFileSync(file, '{"status":"pending"}\n', { flag: "wx", mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return;
      throw error;
    }

    const { retryAfter, ...result } = await this.options.checkin(
      account,
      this.#signal.signal,
      (currentUserId) =>
        currentUserId === userId &&
        this.#clock().day === day &&
        this.#isEnabled(account.id, user) &&
        this.#isCurrent(account),
    );
    this.#scheduleRetry(result, retryAfter, index, day, retryAfterFile);
    writeState(file, `${JSON.stringify(result)}\n`);
    if (result.status === "claimed" || result.status === "alreadySigned") {
      void Promise.resolve(this.options.onAutoCheckinComplete?.({ account, result })).catch(
        () => undefined,
      );
    }
  }

  #scheduleRetry(
    result: HarnessDailyCheckinResult,
    retryAfter: string | undefined,
    index: number,
    day: string,
    retryAfterFile: string,
  ): void {
    const gap = RETRY_GAPS_MS[index];
    if (result.status !== "busy" && result.status !== "unavailable") return;
    const now = this.#now();
    const requested = result.status === "busy" ? providerRetryTime(now, retryAfter) : undefined;
    if (requested !== undefined) writeState(retryAfterFile, String(requested));
    if (gap === undefined) return;
    const next = Math.max(now + gap, requested ?? 0);
    if (next < Date.parse(`${day}T16:00:00.000Z`)) {
      if (result.status === "busy") result.status = "retryScheduled";
      result.nextAttemptAt = new Date(next).toISOString();
    }
  }

  /** Another read is safe: busy waits for its schedule, and unavailable never sent a claim. */
  #retryReady(latest: CheckinAttempt): boolean {
    if (latest.index >= RETRY_GAPS_MS.length) return false;
    const { status, nextAttemptAt } = latest.result;
    if (status !== "retryScheduled" && status !== "unavailable") return false;
    if (!nextAttemptAt) return status === "unavailable";
    return this.#now() >= Date.parse(nextAttemptAt);
  }

  #isCurrent(account: T): boolean {
    const accountKey = this.options.accountKey;
    return this.options
      .accounts()
      .some(
        (entry) =>
          entry.id === account.id && (!accountKey || accountKey(entry) === accountKey(account)),
      );
  }

  #blockedUntil(file: string): number {
    try {
      return Number(readFileSync(file, "utf8"));
    } catch {
      return 0;
    }
  }

  #latestAttempt(user: string, day: string): CheckinAttempt | undefined {
    for (let index = RETRY_GAPS_MS.length; index >= 0; index--) {
      const file = this.#attemptFile(user, day, index);
      try {
        const result = harnessDailyCheckinResultSchema.parse(
          JSON.parse(readFileSync(file, "utf8")),
        );
        if (
          result.status !== "pending" ||
          this.#now() - statSync(file).mtimeMs < CHECK_INTERVAL_MS
        ) {
          return { index, file, result };
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      }
      // A partially written or abandoned attempt might already have made a claim.
      return { index, file, result: { status: "unconfirmed" } };
    }
    return undefined;
  }

  #attemptFile(user: string, day: string, index: number): string {
    return path.join(
      this.#ledger(user),
      index === 0 ? `${day}.json` : `${day}.retry-${index}.json`,
    );
  }

  #clock(): { day: string; hour: number } {
    const local = new Date(this.#now() + 8 * HOUR_MS);
    return { day: local.toISOString().slice(0, 10), hour: local.getUTCHours() };
  }

  #isEnabled(id: string, user: string): boolean {
    try {
      return readFileSync(this.#preference(id), "utf8") === user;
    } catch {
      return false;
    }
  }

  #preference(id: string): string {
    return path.join(this.options.root, `${digest(id)}.enabled`);
  }

  #ledger(user: string): string {
    return path.join(this.options.root, `daily-${user}`);
  }
}
