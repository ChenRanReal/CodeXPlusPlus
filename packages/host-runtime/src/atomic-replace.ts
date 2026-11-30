import { rename } from "node:fs/promises";

const TRANSIENT_WINDOWS_REPLACE_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_BASE_DELAY_MS = 15;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface ReplaceFileOptions {
  platform?: NodeJS.Platform;
  renameImpl?: typeof rename;
  delayImpl?: (ms: number) => Promise<void>;
  maxAttempts?: number;
  baseDelayMs?: number;
}

/**
 * Atomically replaces `target` with `source`, retrying transient Windows file-lock
 * errors (`EPERM`, `EBUSY`, `EACCES`) with bounded exponential backoff.
 */
export async function replaceFile(
  source: string,
  target: string,
  options: ReplaceFileOptions = {},
): Promise<void> {
  const platform = options.platform ?? process.platform;
  const renameFn = options.renameImpl ?? rename;
  const delayFn = options.delayImpl ?? wait;
  const maxAttempts = platform === "win32" ? (options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS) : 1;
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;

  for (let attempt = 0; ; attempt += 1) {
    try {
      await renameFn(source, target);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (attempt + 1 >= maxAttempts || !code || !TRANSIENT_WINDOWS_REPLACE_CODES.has(code)) {
        throw error;
      }
      await delayFn(baseDelayMs * 2 ** attempt);
    }
  }
}
