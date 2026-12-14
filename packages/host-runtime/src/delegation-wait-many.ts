import { validateReadOptions } from "./delegation-snapshot.js";
import {
  DelegationControlError,
  type DelegationControlApi,
  type DelegationThreadSnapshot,
  type ThreadWaitManyInput,
  type ThreadWaitManyResult,
} from "./delegation-types.js";

export const MAX_WAIT_MANY_THREADS = 16;
const EVENT_WAIT_FALLBACK_POLL_MS = 2_000;
const FALLBACK_ONLY_POLL_MS = 100;

function isTerminal(status: DelegationThreadSnapshot["status"]): boolean {
  return status === "completed" || status === "failed" || status === "interrupted";
}

function isReady(snapshot: DelegationThreadSnapshot): boolean {
  return isTerminal(snapshot.status) || Boolean(snapshot.pendingQuestions?.length);
}

export function validateWaitManyInput(input: ThreadWaitManyInput): void {
  if (!Array.isArray(input.threadIds) || input.threadIds.length === 0) {
    throw new DelegationControlError(
      "INVALID_ARGUMENT",
      "threadIds must be a non-empty array of Thread identifiers",
    );
  }
  if (input.threadIds.length > MAX_WAIT_MANY_THREADS) {
    throw new DelegationControlError(
      "INVALID_ARGUMENT",
      `At most ${MAX_WAIT_MANY_THREADS} Threads may be waited on at once`,
    );
  }
  const seen = new Set<string>();
  for (const threadId of input.threadIds) {
    if (typeof threadId !== "string" || !threadId.trim()) {
      throw new DelegationControlError(
        "INVALID_ARGUMENT",
        "Each Thread identifier in threadIds must be a non-empty string",
      );
    }
    if (seen.has(threadId)) {
      throw new DelegationControlError(
        "INVALID_ARGUMENT",
        `Duplicate Thread identifier in threadIds: ${threadId}`,
      );
    }
    seen.add(threadId);
  }
  if (input.when !== "any" && input.when !== "all") {
    throw new DelegationControlError("INVALID_ARGUMENT", "when must be 'any' or 'all'");
  }
  if (!Number.isSafeInteger(input.timeoutMs) || input.timeoutMs <= 0) {
    throw new DelegationControlError("INVALID_ARGUMENT", "timeoutMs must be a positive integer");
  }
  validateReadOptions({
    threadId: input.threadIds[0] as string,
    view: input.view,
    ...(input.from !== undefined ? { from: input.from } : {}),
    ...(input.to !== undefined ? { to: input.to } : {}),
  });
}

/**
 * Waits on multiple Threads concurrently until `any` or `all` reach a terminal
 * status or have pending Questions, waking immediately on Thread wake events
 * and re-reading only affected non-terminal Threads between bounded fallbacks.
 */
export async function waitManyThreads(
  api: Pick<DelegationControlApi, "read">,
  input: ThreadWaitManyInput,
  options: {
    onThreadWake?: (listener: (threadId: string) => void) => () => void;
    fallbackPollMs?: number;
  } = {},
): Promise<ThreadWaitManyResult> {
  validateWaitManyInput(input);
  const deadline = Date.now() + input.timeoutMs;
  const fallbackMs =
    options.fallbackPollMs ??
    (options.onThreadWake ? EVENT_WAIT_FALLBACK_POLL_MS : FALLBACK_ONLY_POLL_MS);
  const targetSet = new Set(input.threadIds);
  const pendingWakes = new Set<string>();
  let releaseWait: (() => void) | undefined;
  const unsubscribe = options.onThreadWake?.((threadId) => {
    if (!targetSet.has(threadId)) return;
    pendingWakes.add(threadId);
    const resolve = releaseWait;
    releaseWait = undefined;
    resolve?.();
  });

  const readOne = (threadId: string) =>
    api.read({
      threadId,
      view: input.view,
      ...(input.from !== undefined ? { from: input.from } : {}),
      ...(input.to !== undefined ? { to: input.to } : {}),
    });

  try {
    const snapshots = new Map<string, DelegationThreadSnapshot>();
    const initial = await Promise.all(input.threadIds.map((threadId) => readOne(threadId)));
    for (const snapshot of initial) snapshots.set(snapshot.threadId, snapshot);
    // 每个请求的 Thread 在首轮读取后都必然有快照；缺失说明状态被外部清空，属于内部错误。
    const snapshotOf = (threadId: string): DelegationThreadSnapshot => {
      const snapshot = snapshots.get(threadId);
      if (!snapshot) throw new Error(`Delegation snapshot is missing for ${threadId}`);
      return snapshot;
    };

    while (true) {
      const threads = input.threadIds.map(snapshotOf);
      const readyThreadIds = threads.filter(isReady).map((snapshot) => snapshot.threadId);
      const satisfied =
        input.when === "any"
          ? readyThreadIds.length > 0
          : readyThreadIds.length === input.threadIds.length;
      if (satisfied) {
        return { when: input.when, timedOut: false, readyThreadIds, threads };
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        return { when: input.when, timedOut: true, readyThreadIds, threads };
      }

      const sleepMs = Math.min(fallbackMs, remaining);
      let wokeByEvent = pendingWakes.size > 0;
      if (!wokeByEvent) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            if (releaseWait === finish) releaseWait = undefined;
            resolve();
          }, sleepMs);
          const finish = () => {
            clearTimeout(timer);
            resolve();
          };
          releaseWait = finish;
          if (pendingWakes.size > 0) finish();
        });
        wokeByEvent = pendingWakes.size > 0;
      }

      let toRead: string[];
      if (wokeByEvent) {
        const woken = [...pendingWakes];
        pendingWakes.clear();
        toRead = woken.filter((threadId) => !isTerminal(snapshotOf(threadId).status));
        // If only already-terminal Threads fired a late wake, wait again without redundant reads.
        if (toRead.length === 0) continue;
      } else {
        toRead = input.threadIds.filter((threadId) => !isTerminal(snapshotOf(threadId).status));
      }

      const refreshed = await Promise.all(toRead.map((threadId) => readOne(threadId)));
      for (const snapshot of refreshed) snapshots.set(snapshot.threadId, snapshot);
    }
  } finally {
    releaseWait = undefined;
    unsubscribe?.();
  }
}
