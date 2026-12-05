import { readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseEnv } from "node:util";

import {
  harnessAccountSnapshotSchema,
  type AccountBalanceSnapshot,
  type HarnessAccountSnapshot,
} from "@codexhost/shared-contracts";

/**
 * DSH's DeepSeek provider authenticates with one API key. DeepSeek publishes the
 * key's prepaid balance; the key is sent only to DeepSeek's own balance endpoint.
 */
export const DEEPSEEK_BALANCE_ENDPOINT = "https://api.deepseek.com/user/balance";
export const DEEPSEEK_PLATFORM_ORIGIN = "https://platform.deepseek.com";
const DEEPSEEK_PLATFORM_SUMMARY_PATH = "/api/v0/users/get_user_summary";
const DEEPSEEK_PLATFORM_PROFILE_PATH = "/auth-api/v0/users/current";
const DEEPSEEK_API_KEY_REF = "DEEPSEEK_API_KEY";
const DEEPSEEK_PLATFORM_RECORD = "deepseek-account-platform/default";
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_BALANCE_ACCOUNTS = 4;

export interface DeepSeekPlatformGrant {
  readonly token: string;
  readonly issuer: string;
}

function dshHome(environment: NodeJS.ProcessEnv): string {
  const configured = environment.DSH_HOME?.trim();
  if (configured) return configured;
  return path.join(environment.HOME || environment.USERPROFILE || os.homedir(), ".dsh");
}

function unquote(value: string): string {
  const trimmed = value.trim();
  // A quoted value may be followed by a comment: `"sk-…" # primary`.
  const quoted = /^(["'])(.*?)\1\s*(?:#.*)?$/u.exec(trimmed);
  if (quoted) return (quoted[2] ?? "").trim();
  return trimmed.replace(/(?:^|\s+)#.*$/u, "").trim();
}

/** `refs.<name>` of a `version: 1` credentials document, or a legacy flat entry. */
export function readCredentialRef(text: string, name: string): string | undefined {
  const lines = text.split(/\r?\n/u);
  const entry = new RegExp(`^(\\s*)${name}\\s*:(.*)$`, "u");
  let inRefs = false;
  let refsIndent = -1;
  const versioned = lines.some((line) => /^version\s*:/u.test(line));
  for (const line of lines) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    if (indent === 0) {
      inRefs = /^refs\s*:\s*(?:#.*)?$/u.test(line);
      refsIndent = -1;
      if (!versioned) {
        const flat = entry.exec(line);
        if (flat) return unquote(flat[2] ?? "") || undefined;
      }
      continue;
    }
    if (!inRefs) continue;
    if (refsIndent === -1) refsIndent = indent;
    if (indent !== refsIndent) continue;
    const match = entry.exec(line);
    if (match) return unquote(match[2] ?? "") || undefined;
  }
  return undefined;
}

async function readOptional(file: string, signal?: AbortSignal): Promise<string | undefined> {
  try {
    signal?.throwIfAborted();
    // Credential sources are files, not devices or pipes that can wait indefinitely.
    if (!(await stat(file)).isFile()) throw new Error("Expected a regular DSH configuration file");
    return await readFile(file, { encoding: "utf8", ...(signal ? { signal } : {}) });
  } catch (error) {
    // Missing files are normal; a file we cannot read is not an authoritative absence.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Resolve the standard API-key reference only for the public API. */
export async function readDeepSeekApiKey(
  environment: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const home = dshHome(environment);
  const dotEnv = parseEnv((await readOptional(path.join(home, ".env"), signal)) ?? "");
  const baseUrl = environment.DEEPSEEK_BASE_URL ?? dotEnv.DEEPSEEK_BASE_URL;
  if (baseUrl !== undefined) {
    const endpoint = URL.parse(baseUrl);
    if (
      endpoint?.protocol !== "https:" ||
      endpoint.origin !== new URL(DEEPSEEK_BALANCE_ENDPOINT).origin
    ) {
      return undefined;
    }
  }
  // DSH applies these patches after the built-in Web profile. They can change both the
  // endpoint and credential reference; don't evaluate arbitrary DSH configuration here.
  for (const directory of [home, path.join(home, "profiles", "web")]) {
    const patch = await readOptional(path.join(directory, "cordis.patch.yml"), signal);
    if (patch !== undefined && patch.trim() !== "[]") return undefined;
  }
  const credentials = await readOptional(path.join(home, ".credentials.yaml"), signal);
  const fromCredentials = credentials
    ? readCredentialRef(credentials, DEEPSEEK_API_KEY_REF)
    : undefined;
  return (
    fromCredentials ||
    environment[DEEPSEEK_API_KEY_REF]?.trim() ||
    dotEnv[DEEPSEEK_API_KEY_REF]?.trim() ||
    undefined
  );
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function finiteAmount(value: unknown): number | null {
  const amount =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value)
        : Number.NaN;
  return Number.isFinite(amount) && amount >= 0 ? amount : null;
}

/** Read the official DeepSeek Platform login grant stored under `records.deepseek-account-platform/default`. */
export function readDeepSeekPlatformGrantFromText(text: string): DeepSeekPlatformGrant | undefined {
  const lines = text.split(/\r?\n/u);
  let inRecords = false;
  let recordIndent = -1;
  let inPlatformRecord = false;
  let payloadIndent = -1;
  let inPayload = false;
  let token: string | undefined;
  let issuer: string | undefined;

  for (const line of lines) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    const trimmed = line.trim();

    if (indent === 0) {
      inRecords = /^records\s*:\s*(?:#.*)?$/u.test(trimmed);
      recordIndent = -1;
      inPlatformRecord = false;
      payloadIndent = -1;
      inPayload = false;
      continue;
    }
    if (!inRecords) continue;

    if (recordIndent === -1) recordIndent = indent;
    if (indent === recordIndent) {
      const key = unquote(trimmed.replace(/:.*$/u, ""));
      inPlatformRecord = key === DEEPSEEK_PLATFORM_RECORD;
      payloadIndent = -1;
      inPayload = false;
      continue;
    }
    if (!inPlatformRecord) continue;

    if (inPayload && payloadIndent !== -1 && indent <= payloadIndent) {
      inPayload = false;
    }
    if (!inPayload) {
      if (/^payload\s*:\s*(?:#.*)?$/u.test(trimmed)) {
        inPayload = true;
        payloadIndent = indent;
      }
      continue;
    }

    const entry = /^([a-zA-Z0-9_-]+)\s*:(.*)$/u.exec(trimmed);
    if (!entry) continue;
    const field = entry[1];
    const value = unquote(entry[2] ?? "");
    if (!value) continue;
    if (field === "token") token = value;
    else if (field === "issuer") issuer = value;
  }

  if (!token || !issuer) return undefined;
  const parsedIssuer = URL.parse(issuer);
  if (parsedIssuer?.protocol !== "https:" || parsedIssuer.origin !== DEEPSEEK_PLATFORM_ORIGIN) {
    return undefined;
  }
  return { token, issuer: parsedIssuer.origin };
}

export async function readDeepSeekPlatformGrant(
  environment: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<DeepSeekPlatformGrant | undefined> {
  const home = dshHome(environment);
  const credentials = await readOptional(path.join(home, ".credentials.yaml"), signal);
  return credentials ? readDeepSeekPlatformGrantFromText(credentials) : undefined;
}

/**
 * DeepSeek reports one entry per currency. Currencies holding funds are listed;
 * when every entry is empty the first one is kept so an exhausted key still shows 0.
 */
export function projectDeepSeekBalances(payload: unknown): HarnessAccountSnapshot[] {
  const data = record(payload);
  if (!Array.isArray(data.balance_infos)) return [];
  const entries = data.balance_infos.flatMap((value) => {
    const info = record(value);
    const amount = finiteAmount(info.total_balance);
    const currency = typeof info.currency === "string" ? info.currency.trim() : "";
    return amount === null || !currency ? [] : [{ amount, currency }];
  });
  const funded = entries.filter((entry) => entry.amount > 0);
  const shown = (funded.length > 0 ? funded : entries.slice(0, 1)).slice(0, MAX_BALANCE_ACCOUNTS);
  return shown.flatMap(({ amount, currency }) => {
    const parsed = harnessAccountSnapshotSchema.safeParse({
      label: shown.length > 1 ? `DeepSeek API (${currency})` : "DeepSeek API",
      balance: { amount, currency, label: "DeepSeek API" },
    });
    return parsed.success ? [parsed.data] : [];
  });
}

export function projectDeepSeekPlatformBalances(
  summaryPayload: unknown,
  profilePayload?: unknown,
): HarnessAccountSnapshot[] {
  const summaryEnvelope = record(summaryPayload);
  const summaryData = record(summaryEnvelope.data);
  if (summaryEnvelope.code !== 0 || summaryData.biz_code !== 0) return [];
  const biz = record(summaryData.biz_data);
  const totals = new Map<string, number>();
  for (const list of [biz.normal_wallets, biz.bonus_wallets]) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      const wallet = record(entry);
      const currency = typeof wallet.currency === "string" ? wallet.currency.trim() : "";
      const amount = finiteAmount(wallet.balance);
      if (!currency || amount === null) continue;
      totals.set(currency, Number(((totals.get(currency) ?? 0) + amount).toFixed(4)));
    }
  }
  const entries = [...totals.entries()].map(([currency, amount]) => ({ currency, amount }));
  const funded = entries.filter((entry) => entry.amount > 0);
  const shown = (funded.length > 0 ? funded : entries.slice(0, 1)).slice(0, MAX_BALANCE_ACCOUNTS);
  if (shown.length === 0) return [];

  const profileEnvelope = record(profilePayload);
  const profileData = record(profileEnvelope.data);
  const profileBiz =
    profileEnvelope.code === 0 && profileData.biz_code === 0 ? record(profileData.biz_data) : {};
  const idProfile = record(profileBiz.id_profile);
  const profileName = typeof idProfile.name === "string" ? idProfile.name.trim() : "";
  const profileEmail =
    typeof profileBiz.email === "string" && profileBiz.email.trim()
      ? profileBiz.email.trim()
      : typeof profileBiz.mobile_number === "string" && profileBiz.mobile_number.trim()
        ? profileBiz.mobile_number.trim()
        : typeof profileBiz.mobile === "string" && profileBiz.mobile.trim()
          ? profileBiz.mobile.trim()
          : "";

  return shown.flatMap(({ amount, currency }) => {
    const baseLabel = profileName || "DeepSeek 账号";
    const label = shown.length > 1 ? `${baseLabel} (${currency})` : baseLabel;
    const parsed = harnessAccountSnapshotSchema.safeParse({
      ...(profileEmail ? { email: profileEmail } : {}),
      label,
      balance: { amount, currency, label: "DeepSeek 账号" },
    });
    return parsed.success ? [parsed.data] : [];
  });
}

async function fetchDeepSeekPlatformBalances(
  grant: DeepSeekPlatformGrant,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<HarnessAccountSnapshot[]> {
  const headers = { "x-dsh-auth-token": grant.token, Accept: "application/json" };
  const [summaryResponse, profileResponse] = await Promise.all([
    fetchImpl(`${grant.issuer}${DEEPSEEK_PLATFORM_SUMMARY_PATH}`, {
      headers,
      redirect: "error",
      signal,
    }),
    fetchImpl(`${grant.issuer}${DEEPSEEK_PLATFORM_PROFILE_PATH}`, {
      headers,
      redirect: "error",
      signal,
    }).catch(() => null),
  ]);
  if (!summaryResponse.ok) {
    void summaryResponse.body?.cancel().catch(() => {});
    void profileResponse?.body?.cancel().catch(() => {});
    return [];
  }
  const summaryPayload: unknown = await summaryResponse.json();
  let profilePayload: unknown;
  if (profileResponse?.ok) {
    profilePayload = await profileResponse.json().catch(() => undefined);
  } else {
    void profileResponse?.body?.cancel().catch(() => {});
  }
  signal.throwIfAborted();
  return projectDeepSeekPlatformBalances(summaryPayload, profilePayload);
}

/** Fresh DeepSeek balance for the key or official platform login DSH uses. Every failure yields no rows. */
export async function fetchDeepSeekBalances(
  input: {
    environment?: NodeJS.ProcessEnv;
    signal?: AbortSignal;
    fetch?: typeof fetch;
    readApiKey?: () => Promise<string | undefined>;
  } = {},
): Promise<HarnessAccountSnapshot[]> {
  try {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
    signal.throwIfAborted();
    const environment = input.environment ?? process.env;
    const fetchImpl = input.fetch ?? fetch;
    const key = await (input.readApiKey
      ? input.readApiKey()
      : readDeepSeekApiKey(environment, signal));
    if (key) {
      signal.throwIfAborted();
      const response = await fetchImpl(DEEPSEEK_BALANCE_ENDPOINT, {
        headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
        redirect: "error",
        signal,
      });
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        return [];
      }
      const payload: unknown = await response.json();
      signal.throwIfAborted();
      return projectDeepSeekBalances(payload);
    }
    if (input.readApiKey) return [];
    const platformGrant = await readDeepSeekPlatformGrant(environment, signal);
    if (!platformGrant) return [];
    signal.throwIfAborted();
    return await fetchDeepSeekPlatformBalances(platformGrant, fetchImpl, signal);
  } catch {
    return [];
  }
}

const BALANCE_REFRESH_INTERVAL_MS = 30_000;

/**
 * Composer-facing cache over {@link fetchDeepSeekBalances}: synchronous reads, one request in
 * flight, and at most one refresh per interval. A failed read clears the value so an
 * invalidated or removed key never keeps showing an old balance.
 */
export class DeepSeekBalanceCache {
  #value: AccountBalanceSnapshot | null = null;
  #fetchedAt = Number.NEGATIVE_INFINITY;
  #flight: Promise<readonly HarnessAccountSnapshot[]> | undefined;
  #closed = false;

  constructor(
    private readonly fetchBalances: () => Promise<readonly HarnessAccountSnapshot[]>,
    private readonly now: () => number = Date.now,
    private readonly intervalMs = BALANCE_REFRESH_INTERVAL_MS,
  ) {}

  read(): AccountBalanceSnapshot | null {
    return this.#closed ? null : this.#value;
  }

  /** Fresh rows for the settings page; also updates the composer value. */
  inspect(): Promise<readonly HarnessAccountSnapshot[]> {
    if (this.#closed) return Promise.resolve([]);
    this.#flight ??= this.fetchBalances()
      .catch(() => [] as readonly HarnessAccountSnapshot[])
      .then((accounts) => {
        // A result that arrives after close belongs to no one.
        if (this.#closed) return [];
        this.#value = accounts[0]?.balance ?? null;
        this.#fetchedAt = this.now();
        return accounts;
      })
      .finally(() => {
        this.#flight = undefined;
      });
    return this.#flight;
  }

  async refresh(): Promise<AccountBalanceSnapshot | null> {
    if (this.#closed) return null;
    if (!this.#flight && this.now() - this.#fetchedAt < this.intervalMs) return this.#value;
    await this.inspect();
    return this.read();
  }

  close(): void {
    this.#closed = true;
    this.#value = null;
  }
}
