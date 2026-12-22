import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { extractAntigravityEmail } from "./accounts.js";
import {
  AntigravityQuotaCommandMissingError,
  AntigravityQuotaNetworkError,
  fetchAntigravityQuota,
  type AntigravityQuotaReading,
} from "./quota.js";

const FILE_TOKEN_STORAGE_ENV = "AGY_CLI_FORCE_FILE_TOKEN_STORAGE";
const TOKEN_RELATIVE_PATH = path.join(".gemini", "antigravity-cli", "antigravity-oauth-token");

export interface IsolatedAntigravityQuotaResult {
  readonly reading: AntigravityQuotaReading | null;
  readonly refreshedCredential: string | null;
}

function authenticatedEmail(log: string): string | null {
  const matches = [...log.matchAll(/applyAuthResult: email=([^,\s]+)/gu)];
  return matches.at(-1)?.[1] ?? null;
}

/**
 * Reads one saved account's quota without switching the live Antigravity login.
 * `agy` prefers the shared unified keyring slot, so a keyring swap of the legacy
 * slot still returns the currently signed-in account. File token storage keeps
 * the probe on the credential written for this account only.
 */
export async function fetchIsolatedAntigravityAccountQuota(input: {
  readonly command: string;
  readonly credential: string;
  readonly email: string;
  readonly cwd: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly timeout: number;
  readonly signal: AbortSignal;
  readonly run: (
    command: string,
    args: readonly string[],
    cwd: string,
    environment: NodeJS.ProcessEnv,
    timeout: number,
    signal: AbortSignal,
  ) => Promise<string>;
}): Promise<IsolatedAntigravityQuotaResult> {
  const home = await mkdtemp(path.join(tmpdir(), "codexplus-agy-quota-"));
  const tokenPath = path.join(home, TOKEN_RELATIVE_PATH);
  const logPath = path.join(home, "usage.log");
  try {
    await mkdir(path.dirname(tokenPath), { recursive: true });
    await writeFile(tokenPath, input.credential, { encoding: "utf8", mode: 0o600 });
    const environment: NodeJS.ProcessEnv = {
      ...input.environment,
      HOME: home,
      USERPROFILE: home,
      [FILE_TOKEN_STORAGE_ENV]: "1",
    };
    let reading: AntigravityQuotaReading | null = null;
    try {
      reading = await fetchAntigravityQuota((args) =>
        input.run(
          input.command,
          ["--no-server", "--log-file", logPath, ...args],
          input.cwd,
          environment,
          input.timeout,
          input.signal,
        ),
      );
    } catch (error) {
      if (input.signal.aborted) throw error;
      if (
        error instanceof AntigravityQuotaNetworkError ||
        error instanceof AntigravityQuotaCommandMissingError
      ) {
        throw error;
      }
      reading = null;
    }
    const log = await readFile(logPath, "utf8").catch(() => "");
    const signedIn = authenticatedEmail(log);
    if (!signedIn || signedIn.toLowerCase() !== input.email.toLowerCase()) {
      return { reading: null, refreshedCredential: null };
    }
    const refreshed = await readFile(tokenPath, "utf8").catch(() => null);
    const refreshedEmail = refreshed ? extractAntigravityEmail(refreshed) : null;
    return {
      reading,
      refreshedCredential:
        refreshed &&
        refreshed !== input.credential &&
        refreshedEmail?.toLowerCase() === input.email.toLowerCase()
          ? refreshed
          : null,
    };
  } finally {
    await rm(tokenPath, { force: true }).catch(() => undefined);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        await rm(home, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)));
      }
    }
  }
}
