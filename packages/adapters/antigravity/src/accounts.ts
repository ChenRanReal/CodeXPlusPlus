import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import type { HarnessDirectoryAccount } from "@codexplus/harness-adapter";

const execFileAsync = promisify(execFile);

export const ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET = "gemini:antigravity";
const VAULT_PREFIX = "codexplus:antigravity:";
const PENDING_ID = "pending";

export interface AntigravityKeyring {
  read(target: string): Promise<string | null>;
  write(target: string, secret: string): Promise<void>;
  delete(target: string): Promise<void>;
  /** Optional atomic read-then-write in a single keyring process invocation. */
  readAndWrite?(target: string, secret: string): Promise<string | null>;
}

interface StoredAntigravityAccount {
  readonly id: string;
  readonly email: string;
}

interface AntigravityAccountFile {
  version: 1;
  currentId: string | null;
  pendingLogin: boolean;
  accounts: StoredAntigravityAccount[];
}

function vaultTarget(id: string): string {
  return `${VAULT_PREFIX}${id}`;
}

export function extractAntigravityEmail(raw: string): string | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    const email = record.id_token_email ?? record.email;
    return typeof email === "string" && email.trim().length > 0 ? email.trim() : null;
  } catch {
    return null;
  }
}

function isValidAntigravityPayload(raw: string): boolean {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    const record = parsed as Record<string, unknown>;
    return Boolean(record.token || record.id_token_email || record.email);
  } catch {
    return false;
  }
}

/**
 * Manages multiple Antigravity (`agy`) accounts by backing up and swapping the
 * native OS keyring entry (`gemini:antigravity`) through the platform credential vault.
 * Plaintext OAuth tokens are never written to `accounts.json` on Windows or macOS.
 */
export class AntigravityAccountStore {
  readonly #root: string;
  readonly #keyring: AntigravityKeyring;
  readonly #platform: string;
  #lastSyncedNativeRaw: string | null = null;
  #queue: Promise<void> = Promise.resolve();
  #activeAccountLeases = 0;
  #pendingActiveAccountWaiters = 0;
  #activeAccountSwap: { readonly done: Promise<void>; readonly abort: () => void } | null = null;
  #inspectionAbort: AbortController | null = null;
  #mutatingNative: Promise<void> | null = null;

  constructor(
    dataDirectory: string,
    keyring?: AntigravityKeyring,
    platform: string = process.platform,
  ) {
    this.#root = path.join(dataDirectory, "antigravity-accounts");
    this.#platform = platform;
    this.#keyring = keyring ?? createPlatformAntigravityKeyring(this.#root, platform);
  }

  /**
   * Runs work that launches `agy` against the active native keyring slot.
   * Preempts any in-flight non-current account probe and waits until the active
   * credential is restored before starting `work`, while allowing concurrent
   * active-account callers to proceed in parallel.
   */
  async runWithActiveAccount<T>(work: () => Promise<T>): Promise<T> {
    this.#pendingActiveAccountWaiters += 1;
    let acquired = false;
    try {
      while (this.#activeAccountSwap || this.#mutatingNative) {
        const swap = this.#activeAccountSwap;
        if (swap) {
          swap.abort();
          await swap.done;
          continue;
        }
        const mutation = this.#mutatingNative;
        if (mutation) {
          await mutation;
        }
      }
      this.#activeAccountLeases += 1;
      acquired = true;
    } finally {
      this.#pendingActiveAccountWaiters -= 1;
    }
    try {
      return await work();
    } finally {
      if (acquired) this.#activeAccountLeases -= 1;
    }
  }

  #hasActiveAccountDemand(): boolean {
    return this.#activeAccountLeases > 0 || this.#pendingActiveAccountWaiters > 0;
  }

  async #withNativeMutation<T>(work: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const done = new Promise<void>((resolve) => {
      release = resolve;
    });
    const previous = this.#mutatingNative;
    const tracked = previous ? previous.then(() => done) : done;
    this.#mutatingNative = tracked;
    try {
      return await work();
    } finally {
      if (this.#mutatingNative === tracked) this.#mutatingNative = null;
      release();
    }
  }

  async list(): Promise<HarnessDirectoryAccount[]> {
    return this.#run(async () => {
      const file = await this.#syncFromNative();
      return this.#view(file);
    });
  }

  async activeEmail(): Promise<string | null> {
    return this.#run(async () => {
      const file = await this.#syncFromNative();
      const current = file.accounts.find((account) => account.id === file.currentId);
      return current?.email ?? null;
    });
  }

  /** Saved credential for one directory account. Does not touch the live keyring slot. */
  async readSavedCredential(accountId: string): Promise<string | null> {
    return this.#run(async () => {
      const file = this.#read();
      if (!file.accounts.some((account) => account.id === accountId)) return null;
      const secret = await this.#keyring.read(vaultTarget(accountId)).catch(() => null);
      return secret && isValidAntigravityPayload(secret) ? secret : null;
    });
  }

  /** Persist a refreshed saved credential without changing the live login. */
  async writeSavedCredential(accountId: string, secret: string): Promise<void> {
    await this.#run(async () => {
      if (!isValidAntigravityPayload(secret)) return;
      const file = this.#read();
      const account = file.accounts.find((entry) => entry.id === accountId);
      if (!account) return;
      const email = extractAntigravityEmail(secret);
      if (email && email.toLowerCase() !== account.email.toLowerCase()) return;
      await this.#keyring.write(vaultTarget(accountId), secret);
    });
  }

  /**
   * Inspects every saved Antigravity account in order (current first, then others) while
   * keeping keyring operations strictly serialized. For each non-current account, its saved
   * credential is temporarily placed in the native keyring slot, any refreshed token is saved
   * back to that account's vault slot, and the original active credential is always restored.
   */
  async inspectAllAccounts<T>(
    inspectActive: (
      account: {
        readonly id: string;
        readonly email: string;
        readonly current: boolean;
      },
      signal?: AbortSignal,
    ) => Promise<T | null>,
    signal?: AbortSignal,
    options?: {
      readonly skipNonCurrent?: boolean;
      readonly shouldSkipNonCurrent?: () => boolean;
      readonly resolveCachedNonCurrent?: (
        account: { readonly id: string; readonly email: string },
        context: { readonly skipped: boolean },
      ) => T | null | undefined;
    },
  ): Promise<
    Array<{
      readonly id: string;
      readonly email: string;
      readonly current: boolean;
      readonly result: T;
    }>
  > {
    return this.#run(async () => {
      const inspectionAbort = new AbortController();
      this.#inspectionAbort = inspectionAbort;
      const onExternalAbort = () => inspectionAbort.abort(signal?.reason);
      if (signal?.aborted) inspectionAbort.abort(signal.reason);
      else signal?.addEventListener("abort", onExternalAbort, { once: true });
      try {
        const { file, nativeRaw } = await this.#syncFromNativeWithRaw();
        if (file.pendingLogin || file.accounts.length === 0) return [];
        const current = file.accounts.find((account) => account.id === file.currentId);
        const others = file.accounts.filter((account) => account.id !== file.currentId);
        const ordered = [...(current ? [current] : []), ...others].slice(0, 8);
        const results: Array<{
          readonly id: string;
          readonly email: string;
          readonly current: boolean;
          readonly result: T;
        }> = [];

        let originalSecret: string | null | undefined = nativeRaw;
        let refreshedOriginalChecked = false;
        let nativeChangedExternally = false;
        for (const account of ordered) {
          if (inspectionAbort.signal.aborted) break;
          const isCurrent = account.id === file.currentId;
          if (isCurrent) {
            try {
              const result = await inspectActive(
                {
                  id: account.id,
                  email: account.email,
                  current: true,
                },
                inspectionAbort.signal,
              );
              if (result !== null) {
                results.push({ id: account.id, email: account.email, current: true, result });
              }
            } catch {
              /* Continue inspecting remaining accounts when one account's probe fails. */
            }
            continue;
          }

          const freshCached = options?.resolveCachedNonCurrent?.(
            { id: account.id, email: account.email },
            { skipped: false },
          );
          if (freshCached != null) {
            results.push({
              id: account.id,
              email: account.email,
              current: false,
              result: freshCached,
            });
            continue;
          }

          const pushSkippedFallback = () => {
            const staleCached = options?.resolveCachedNonCurrent?.(
              { id: account.id, email: account.email },
              { skipped: true },
            );
            if (staleCached != null) {
              results.push({
                id: account.id,
                email: account.email,
                current: false,
                result: staleCached,
              });
            }
          };

          if (
            options?.skipNonCurrent ||
            nativeChangedExternally ||
            this.#hasActiveAccountDemand() ||
            options?.shouldSkipNonCurrent?.()
          ) {
            pushSkippedFallback();
            continue;
          }

          if (!refreshedOriginalChecked) {
            refreshedOriginalChecked = true;
            const latestNative = await this.#keyring
              .read(ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET)
              .catch(() => null);
            if (latestNative && isValidAntigravityPayload(latestNative)) {
              const latestEmail = extractAntigravityEmail(latestNative)?.toLowerCase();
              if (current && latestEmail && latestEmail !== current.email.toLowerCase()) {
                nativeChangedExternally = true;
                pushSkippedFallback();
                continue;
              }
              if (latestNative !== originalSecret) {
                originalSecret = latestNative;
                if (file.currentId) {
                  await this.#keyring
                    .write(vaultTarget(file.currentId), latestNative)
                    .catch(() => undefined);
                  this.#lastSyncedNativeRaw = latestNative;
                }
              }
            }
          }

          if (!originalSecret && file.currentId) {
            originalSecret = await this.#keyring
              .read(vaultTarget(file.currentId))
              .catch(() => null);
          }
          const targetSecret = await this.#keyring.read(vaultTarget(account.id)).catch(() => null);
          if (!targetSecret) continue;

          if (
            inspectionAbort.signal.aborted ||
            this.#hasActiveAccountDemand() ||
            options?.shouldSkipNonCurrent?.()
          ) {
            pushSkippedFallback();
            continue;
          }

          const swapAbort = new AbortController();
          const onInspectionAbort = () => swapAbort.abort(inspectionAbort.signal.reason);
          inspectionAbort.signal.addEventListener("abort", onInspectionAbort, { once: true });
          let releaseSwap!: () => void;
          const swapDone = new Promise<void>((resolve) => {
            releaseSwap = resolve;
          });
          this.#activeAccountSwap = {
            done: swapDone,
            abort: () => swapAbort.abort(new Error("Preempted by active account operation")),
          };

          let swapped = false;
          try {
            await this.#keyring.write(ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET, targetSecret);
            swapped = true;
            if (swapAbort.signal.aborted) {
              pushSkippedFallback();
              continue;
            }
            const result = await inspectActive(
              {
                id: account.id,
                email: account.email,
                current: false,
              },
              swapAbort.signal,
            );
            if (result !== null) {
              results.push({ id: account.id, email: account.email, current: false, result });
            } else if (swapAbort.signal.aborted && !inspectionAbort.signal.aborted) {
              pushSkippedFallback();
            }
          } catch {
            if (swapAbort.signal.aborted && !inspectionAbort.signal.aborted) {
              pushSkippedFallback();
            }
          } finally {
            inspectionAbort.signal.removeEventListener("abort", onInspectionAbort);
            try {
              if (swapped) {
                let postSecret: string | null = null;
                if (originalSecret && this.#keyring.readAndWrite) {
                  postSecret = await this.#keyring
                    .readAndWrite(ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET, originalSecret)
                    .catch(() => null);
                } else {
                  postSecret = await this.#keyring
                    .read(ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET)
                    .catch(() => null);
                  if (originalSecret) {
                    await this.#keyring
                      .write(ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET, originalSecret)
                      .catch(() => undefined);
                  }
                }
                if (
                  postSecret &&
                  postSecret !== targetSecret &&
                  isValidAntigravityPayload(postSecret) &&
                  extractAntigravityEmail(postSecret)?.toLowerCase() === account.email.toLowerCase()
                ) {
                  await this.#keyring
                    .write(vaultTarget(account.id), postSecret)
                    .catch(() => undefined);
                }
              }
            } finally {
              this.#activeAccountSwap = null;
              releaseSwap();
            }
          }
        }
        return results;
      } finally {
        if (this.#inspectionAbort === inspectionAbort) this.#inspectionAbort = null;
        signal?.removeEventListener("abort", onExternalAbort);
      }
    });
  }

  async beginLogin(
    executable: string,
    environment: NodeJS.ProcessEnv,
    launch: typeof spawn = spawn,
  ): Promise<void> {
    this.#inspectionAbort?.abort();
    await this.#run(() =>
      this.#withNativeMutation(async () => {
        const file = await this.#syncFromNative();
        // Back up current credential first (already synced above), then clear the active
        // native slot so `agy` initiates a fresh Google OAuth sign-in flow.
        await this.#keyring.delete(ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET).catch(() => undefined);
        this.#write({ ...file, pendingLogin: true });

        const env: NodeJS.ProcessEnv = {};
        for (const [key, value] of Object.entries(environment)) {
          if (value !== undefined) env[key] = value;
        }
        if (this.#platform === "win32") {
          const comspec = env.COMSPEC || "cmd.exe";
          const child = launch(comspec, ["/c", "start", "Antigravity Login", executable], {
            env,
            detached: true,
            stdio: "ignore",
            windowsHide: false,
          });
          child.unref();
        } else {
          const child = launch(executable, [], {
            env,
            detached: true,
            stdio: "ignore",
            windowsHide: false,
          });
          child.unref();
        }
      }),
    );
  }

  async select(accountId: string): Promise<void> {
    this.#inspectionAbort?.abort();
    await this.#run(() =>
      this.#withNativeMutation(async () => {
        if (accountId === PENDING_ID) {
          throw new Error("Antigravity account is not signed in yet");
        }
        const file = await this.#syncFromNative();
        const target = file.accounts.find((account) => account.id === accountId);
        if (!target) throw new Error("Antigravity account was not found");
        const secret = await this.#keyring.read(vaultTarget(target.id));
        if (!secret) {
          throw new Error(
            "Saved Antigravity credential is unavailable; please add this account again",
          );
        }
        await this.#keyring.write(ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET, secret);
        this.#write({ ...file, currentId: target.id, pendingLogin: false });
      }),
    );
  }

  async remove(accountId: string): Promise<void> {
    this.#inspectionAbort?.abort();
    await this.#run(() =>
      this.#withNativeMutation(async () => {
        const file = await this.#syncFromNative();
        if (accountId === PENDING_ID) {
          if (!file.pendingLogin) return;
          const nativeRaw = await this.#keyring.read(ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET);
          if (!nativeRaw && file.currentId) {
            const fallback = await this.#keyring.read(vaultTarget(file.currentId));
            if (fallback) {
              await this.#keyring.write(ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET, fallback);
            }
          }
          this.#write({ ...file, pendingLogin: false });
          return;
        }
        const target = file.accounts.find((account) => account.id === accountId);
        if (!target) throw new Error("Antigravity account was not found");
        const remaining = file.accounts.filter((account) => account.id !== accountId);
        await this.#keyring.delete(vaultTarget(target.id)).catch(() => undefined);
        let nextCurrentId = file.currentId;
        if (file.currentId === accountId) {
          const replacement = remaining[0] ?? null;
          nextCurrentId = replacement?.id ?? null;
          if (replacement) {
            const replacementSecret = await this.#keyring.read(vaultTarget(replacement.id));
            if (replacementSecret) {
              await this.#keyring.write(ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET, replacementSecret);
            }
          }
        }
        this.#write({
          version: 1,
          currentId: nextCurrentId,
          pendingLogin: file.pendingLogin,
          accounts: remaining,
        });
      }),
    );
  }

  async #syncFromNative(): Promise<AntigravityAccountFile> {
    return (await this.#syncFromNativeWithRaw()).file;
  }

  async #syncFromNativeWithRaw(): Promise<{
    readonly file: AntigravityAccountFile;
    readonly nativeRaw: string | null;
  }> {
    const file = this.#read();
    const nativeRaw = await this.#keyring
      .read(ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET)
      .catch(() => null);
    if (!nativeRaw || !isValidAntigravityPayload(nativeRaw)) {
      return { file, nativeRaw: null };
    }
    const email = extractAntigravityEmail(nativeRaw) ?? "Antigravity 账号";
    const normalized = email.toLowerCase();
    const existing = file.accounts.find((account) => account.email.toLowerCase() === normalized);
    if (existing) {
      if (this.#lastSyncedNativeRaw !== nativeRaw) {
        await this.#keyring.write(vaultTarget(existing.id), nativeRaw).catch(() => undefined);
        this.#lastSyncedNativeRaw = nativeRaw;
      }
      const next: AntigravityAccountFile = {
        version: 1,
        currentId: existing.id,
        pendingLogin: false,
        accounts: file.accounts,
      };
      if (file.currentId !== next.currentId || file.pendingLogin !== next.pendingLogin) {
        this.#write(next);
      }
      return { file: next, nativeRaw };
    }
    const id = randomBytes(8).toString("hex");
    await this.#keyring.write(vaultTarget(id), nativeRaw);
    this.#lastSyncedNativeRaw = nativeRaw;
    const next: AntigravityAccountFile = {
      version: 1,
      currentId: id,
      pendingLogin: false,
      accounts: [...file.accounts, { id, email }],
    };
    this.#write(next);
    return { file: next, nativeRaw };
  }

  #view(file: AntigravityAccountFile): HarnessDirectoryAccount[] {
    const items: HarnessDirectoryAccount[] = file.accounts.map((account) => ({
      id: account.id,
      label: account.email,
      signedIn: true,
      current: account.id === file.currentId,
      removable: file.accounts.length > 1,
    }));
    if (file.pendingLogin) {
      items.push({
        id: PENDING_ID,
        label: "Antigravity 账号（待登录）",
        signedIn: false,
        current: false,
        removable: true,
      });
    }
    return items;
  }

  #read(): AntigravityAccountFile {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.#file(), "utf8"));
      if (!parsed || typeof parsed !== "object" || !("accounts" in parsed)) {
        throw new Error("Invalid Antigravity account store");
      }
      const accounts = Array.isArray(parsed.accounts)
        ? parsed.accounts.flatMap((entry): StoredAntigravityAccount[] => {
            if (!entry || typeof entry !== "object") return [];
            const id = "id" in entry ? entry.id : undefined;
            const email = "email" in entry ? entry.email : undefined;
            if (typeof id !== "string" || typeof email !== "string" || !id || !email.trim()) {
              return [];
            }
            return [{ id, email: email.trim() }];
          })
        : [];
      const currentId =
        "currentId" in parsed &&
        (parsed.currentId === null ||
          (typeof parsed.currentId === "string" &&
            accounts.some((account) => account.id === parsed.currentId)))
          ? parsed.currentId
          : (accounts[0]?.id ?? null);
      const pendingLogin = "pendingLogin" in parsed && parsed.pendingLogin === true;
      return { version: 1, currentId, pendingLogin, accounts };
    } catch {
      return { version: 1, currentId: null, pendingLogin: false, accounts: [] };
    }
  }

  #write(file: AntigravityAccountFile): void {
    mkdirSync(this.#root, { recursive: true });
    const destination = this.#file();
    const temporary = `${destination}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(file)}\n`, "utf8");
    renameSync(temporary, destination);
  }

  #file(): string {
    return path.join(this.#root, "accounts.json");
  }

  #run<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(work, work);
    this.#queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

export function antigravityDataDirectory(environment: NodeJS.ProcessEnv): string {
  return environment.CODEXPLUS_DATA_DIR
    ? path.resolve(environment.CODEXPLUS_DATA_DIR)
    : path.join(environment.USERPROFILE ?? environment.HOME ?? homedir(), ".codexplus");
}

function splitKeyringTarget(target: string): { service: string; account: string } {
  const index = target.lastIndexOf(":");
  if (index <= 0) return { service: "gemini", account: target };
  return { service: target.slice(0, index), account: target.slice(index + 1) };
}

const WINDOWS_CRED_HELPER_CS = `
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class CodexHostWinCred {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDENTIAL {
    public int Flags; public int Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public int CredentialBlobSize; public IntPtr CredentialBlob; public int Persist;
    public int AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredRead(string target, int type, int reservedFlag, out IntPtr credPtr);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredWrite(ref CREDENTIAL credential, int flags);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredDelete(string target, int type, int flags);
  [DllImport("advapi32.dll", SetLastError = true)]
  public static extern void CredFree(IntPtr cred);
  public static string Read(string target) {
    IntPtr ptr;
    if (!CredRead(target, 1, 0, out ptr)) return null;
    try {
      var c = (CREDENTIAL)Marshal.PtrToStructure(ptr, typeof(CREDENTIAL));
      byte[] b = new byte[c.CredentialBlobSize];
      if (c.CredentialBlobSize > 0) Marshal.Copy(c.CredentialBlob, b, 0, c.CredentialBlobSize);
      return Encoding.UTF8.GetString(b);
    } finally { CredFree(ptr); }
  }
  public static bool Write(string target, string user, string secret) {
    byte[] bytes = Encoding.UTF8.GetBytes(secret);
    IntPtr blob = Marshal.AllocCoTaskMem(bytes.Length);
    try {
      Marshal.Copy(bytes, 0, blob, bytes.Length);
      var c = new CREDENTIAL {
        Type = 1,
        TargetName = target,
        UserName = user,
        CredentialBlobSize = bytes.Length,
        CredentialBlob = blob,
        Persist = 2
      };
      return CredWrite(ref c, 0);
    } finally { Marshal.FreeCoTaskMem(blob); }
  }
  public static bool Delete(string target) {
    return CredDelete(target, 1, 0);
  }
}
`;

function runPowerShellWithStdin(script: string, stdinText?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(stderr.trim() || `Windows credential operation failed (${code})`));
    });
    if (stdinText !== undefined) child.stdin.write(stdinText, "utf8");
    child.stdin.end();
  });
}

function createWindowsAntigravityKeyring(): AntigravityKeyring {
  const escaped = (value: string) => `'${value.replace(/'/gu, "''")}'`;
  return {
    async read(target: string): Promise<string | null> {
      const script = [
        "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
        `Add-Type -TypeDefinition @'\n${WINDOWS_CRED_HELPER_CS}\n'@`,
        `$v = [CodexHostWinCred]::Read(${escaped(target)})`,
        "if ($null -ne $v) { [Console]::Out.Write($v) }",
      ].join("\n");
      const out = await runPowerShellWithStdin(script);
      return out.length > 0 ? out : null;
    },
    async write(target: string, secret: string): Promise<void> {
      const { account } = splitKeyringTarget(target);
      const script = [
        "[Console]::InputEncoding = [System.Text.Encoding]::UTF8",
        `Add-Type -TypeDefinition @'\n${WINDOWS_CRED_HELPER_CS}\n'@`,
        "$secret = [Console]::In.ReadToEnd()",
        `if (-not [CodexHostWinCred]::Write(${escaped(target)}, ${escaped(account)}, $secret)) { exit 1 }`,
      ].join("\n");
      await runPowerShellWithStdin(script, secret);
    },
    async delete(target: string): Promise<void> {
      const script = [
        `Add-Type -TypeDefinition @'\n${WINDOWS_CRED_HELPER_CS}\n'@`,
        `[void][CodexHostWinCred]::Delete(${escaped(target)})`,
      ].join("\n");
      await runPowerShellWithStdin(script);
    },
    async readAndWrite(target: string, secret: string): Promise<string | null> {
      const { account } = splitKeyringTarget(target);
      const script = [
        "[Console]::InputEncoding = [System.Text.Encoding]::UTF8",
        "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
        `Add-Type -TypeDefinition @'\n${WINDOWS_CRED_HELPER_CS}\n'@`,
        "$secret = [Console]::In.ReadToEnd()",
        `$prev = [CodexHostWinCred]::Read(${escaped(target)})`,
        `if (-not [CodexHostWinCred]::Write(${escaped(target)}, ${escaped(account)}, $secret)) { exit 1 }`,
        "if ($null -ne $prev) { [Console]::Out.Write($prev) }",
      ].join("\n");
      const out = await runPowerShellWithStdin(script, secret);
      return out.length > 0 ? out : null;
    },
  };
}

function createMacOsAntigravityKeyring(): AntigravityKeyring {
  return {
    async read(target: string): Promise<string | null> {
      const { service, account } = splitKeyringTarget(target);
      try {
        const { stdout } = await execFileAsync("/usr/bin/security", [
          "find-generic-password",
          "-s",
          service,
          "-a",
          account,
          "-w",
        ]);
        const value = stdout.replace(/\r?\n$/u, "");
        return value.length > 0 ? value : null;
      } catch {
        return null;
      }
    },
    async write(target: string, secret: string): Promise<void> {
      const { service, account } = splitKeyringTarget(target);
      await execFileAsync("/usr/bin/security", [
        "add-generic-password",
        "-U",
        "-s",
        service,
        "-a",
        account,
        "-w",
        secret,
      ]);
    },
    async delete(target: string): Promise<void> {
      const { service, account } = splitKeyringTarget(target);
      await execFileAsync("/usr/bin/security", [
        "delete-generic-password",
        "-s",
        service,
        "-a",
        account,
      ]).catch(() => undefined);
    },
  };
}

function createFallbackFileKeyring(root: string): AntigravityKeyring {
  const fileFor = (target: string) =>
    path.join(root, "vault", `${Buffer.from(target, "utf8").toString("hex")}.cred`);
  return {
    async read(target: string): Promise<string | null> {
      try {
        return readFileSync(fileFor(target), "utf8");
      } catch {
        return null;
      }
    },
    async write(target: string, secret: string): Promise<void> {
      const destination = fileFor(target);
      mkdirSync(path.dirname(destination), { recursive: true });
      writeFileSync(destination, secret, { encoding: "utf8", mode: 0o600 });
    },
    async delete(target: string): Promise<void> {
      rmSync(fileFor(target), { force: true });
    },
  };
}

export function createPlatformAntigravityKeyring(
  root: string,
  platform: string = process.platform,
): AntigravityKeyring {
  if (platform === "win32") return createWindowsAntigravityKeyring();
  if (platform === "darwin") return createMacOsAntigravityKeyring();
  return createFallbackFileKeyring(root);
}
