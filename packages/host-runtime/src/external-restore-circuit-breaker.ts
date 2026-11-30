const DEFAULT_FAILURE_THRESHOLD = 5;
const DEFAULT_BACKOFF_SCHEDULE_MS = [5_000, 15_000, 30_000, 60_000] as const;

interface BreakerEntry {
  consecutiveFailures: number;
  openUntil: number;
}

export interface ExternalRestoreCircuitBreakerOptions {
  now?: () => number;
  failureThreshold?: number;
  backoffScheduleMs?: readonly number[];
}

/**
 * Per-Thread exponential backoff circuit breaker for repeated external Session
 * restore failures. Prevents a broken CLI or corrupted session from being
 * respawned continuously on background polls or reconnects.
 */
export class ExternalRestoreCircuitBreaker {
  readonly #now: () => number;
  readonly #failureThreshold: number;
  readonly #backoffScheduleMs: readonly number[];
  readonly #entries = new Map<string, BreakerEntry>();

  constructor(options: ExternalRestoreCircuitBreakerOptions = {}) {
    this.#now = options.now ?? Date.now;
    this.#failureThreshold = Math.max(1, options.failureThreshold ?? DEFAULT_FAILURE_THRESHOLD);
    this.#backoffScheduleMs =
      options.backoffScheduleMs && options.backoffScheduleMs.length > 0
        ? options.backoffScheduleMs
        : DEFAULT_BACKOFF_SCHEDULE_MS;
  }

  remainingCooldownMs(threadId: string): number {
    const entry = this.#entries.get(threadId);
    if (!entry || entry.openUntil === 0) return 0;
    return Math.max(0, entry.openUntil - this.#now());
  }

  consecutiveFailures(threadId: string): number {
    return this.#entries.get(threadId)?.consecutiveFailures ?? 0;
  }

  recordFailure(threadId: string): number {
    const previous = this.#entries.get(threadId)?.consecutiveFailures ?? 0;
    const consecutiveFailures = previous + 1;
    let openUntil = 0;
    if (consecutiveFailures >= this.#failureThreshold) {
      const index = Math.min(
        consecutiveFailures - this.#failureThreshold,
        this.#backoffScheduleMs.length - 1,
      );
      const cooldownMs = this.#backoffScheduleMs[index] ?? 60_000;
      openUntil = this.#now() + cooldownMs;
    }
    this.#entries.set(threadId, { consecutiveFailures, openUntil });
    return openUntil === 0 ? 0 : Math.max(0, openUntil - this.#now());
  }

  recordSuccess(threadId: string): void {
    this.#entries.delete(threadId);
  }

  reset(threadId: string): void {
    this.#entries.delete(threadId);
  }

  clear(): void {
    this.#entries.clear();
  }
}
