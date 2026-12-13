import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import type { CodeBuddyAccountStoreLike } from "@codexhost/adapter-codebuddy";
import type { HarnessDirectoryAccount } from "@codexhost/harness-adapter";
import {
  DailyCheckinScheduler,
  formatDailyCheckinNotification,
} from "@codexhost/harness-adapter/daily-checkin";
import type { HarnessPluginContext } from "@codexhost/harness-adapter/plugin";

import { checkinWorkBuddyAccount, workBuddyAccountCheckedIn } from "./account-checkin.js";

interface StoredWorkBuddyApiKeyAccount {
  readonly id: string;
  readonly label: string;
  readonly apiKey: string;
  readonly home: string;
}

interface WorkBuddyAccountFile {
  version: 1;
  currentId: string;
  accounts: StoredWorkBuddyApiKeyAccount[];
}

export interface WorkBuddyNativeIdentity {
  readonly signedIn: boolean;
  readonly label?: string;
  readonly detail?: string;
}

const ADOPTED_ID = "adopted";
const ADOPTED_ACCOUNT = { id: ADOPTED_ID };

/** A native personal login for the shared WorkBuddy/CodeBuddy CN points account. */
export interface WorkBuddyBillingLogin {
  readonly accountId: string;
  readonly userId: string;
  readonly token: string;
  readonly origin: string;
}

const WORKBUDDY_CN_BILLING_ORIGINS = new Set([
  "https://www.codebuddy.cn",
  "https://codebuddy.cn",
  "https://copilot.tencent.com",
  "https://www.workbuddy.cn",
]);

function maskApiKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (trimmed.length <= 8) return "API Key";
  return `API Key · ${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}

function readJsonRecord(filePath: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

/** Obtain object fields from native and potentially older account records. */
function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Accept only the WorkBuddy personal account's recognized CN billing host. */
function billingOrigin(value: unknown): string | undefined {
  const domain = nonEmptyString(value);
  if (!domain) return undefined;
  try {
    const url = new URL(domain.includes("://") ? domain : `https://${domain}`);
    if (url.username || url.password || !WORKBUDDY_CN_BILLING_ORIGINS.has(url.origin)) {
      return undefined;
    }
    return url.origin;
  } catch {
    return undefined;
  }
}

/** Read the identity of a personal account eligible for the shared points pool. */
function billingUid(info: Record<string, unknown> | null): string | undefined {
  const account = record(info?.account);
  if (
    !account ||
    account.isCurrentOneIdEnterprise === true ||
    Boolean(account.enterpriseId || account.enterprise_id) ||
    [account.accountType, account.type].some(
      (kind) =>
        typeof kind === "string" && /enterprise|team|business|organization|tob/iu.test(kind),
    )
  ) {
    return undefined;
  }
  return nonEmptyString(account.uid);
}

/** Read a native bearer for a previously validated personal account and billing origin. */
function billingLogin(
  info: Record<string, unknown> | null,
  origin: string,
  userId: string,
): WorkBuddyBillingLogin | undefined {
  const token = nonEmptyString(record(info?.auth)?.accessToken);
  return token && /^[\w.~+/-]+=*$/u.test(token)
    ? { accountId: ADOPTED_ID, userId, token, origin }
    : undefined;
}

function authDirectory(
  environment: NodeJS.ProcessEnv,
  platform: string = process.platform,
): string {
  const home = environment.USERPROFILE ?? environment.HOME ?? homedir();
  if (platform === "win32") {
    const localAppData = environment.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
    return path.join(localAppData, "CodeBuddyExtension", "Data", "Public", "auth");
  }
  if (platform === "darwin") {
    return path.join(
      home,
      "Library",
      "Application Support",
      "CodeBuddyExtension",
      "Data",
      "Public",
      "auth",
    );
  }
  const xdgData = environment.XDG_DATA_HOME ?? path.join(home, ".local", "share");
  return path.join(xdgData, "CodeBuddyExtension", "Data", "Public", "auth");
}

export function defaultWorkBuddyAuthInfoPath(
  environment: NodeJS.ProcessEnv,
  platform: string = process.platform,
): string {
  return path.join(authDirectory(environment, platform), "workbuddy-desktop.info");
}

export function defaultSiblingCodeBuddyAuthInfoPath(
  environment: NodeJS.ProcessEnv,
  platform: string = process.platform,
): string {
  return path.join(authDirectory(environment, platform), "Tencent-Cloud.coding-copilot.info");
}

/**
 * Reads non-secret display metadata from `workbuddy-desktop.info`.
 * WorkBuddy encrypts `nickname` and `phoneNumber` at rest; when `uid` matches a sibling
 * plaintext CodeBuddy profile in the same auth folder, its display nickname/phone is reused.
 */
export function readWorkBuddyNativeIdentity(
  home: string,
  authInfoPath?: string,
  siblingAuthInfoPath?: string,
): WorkBuddyNativeIdentity {
  const record = authInfoPath ? readJsonRecord(authInfoPath) : null;
  if (record) {
    const account =
      record.account && typeof record.account === "object" && !Array.isArray(record.account)
        ? (record.account as Record<string, unknown>)
        : null;
    const auth =
      record.auth && typeof record.auth === "object" && !Array.isArray(record.auth)
        ? (record.auth as Record<string, unknown>)
        : null;
    const uid = nonEmptyString(account?.uid);
    const uin = nonEmptyString(account?.uin);
    let nickname = nonEmptyString(account?.nickname);
    let email = nonEmptyString(account?.email);
    let phone = nonEmptyString(account?.phoneNumber);
    const domain = nonEmptyString(auth?.domain);
    const hasToken = Boolean(auth?.accessToken) || Boolean(auth?.refreshToken);

    if ((!nickname || !phone) && uid && siblingAuthInfoPath) {
      const sibling = readJsonRecord(siblingAuthInfoPath);
      const siblingAccount =
        sibling?.account && typeof sibling.account === "object" && !Array.isArray(sibling.account)
          ? (sibling.account as Record<string, unknown>)
          : null;
      if (nonEmptyString(siblingAccount?.uid) === uid) {
        nickname ??= nonEmptyString(siblingAccount?.nickname);
        email ??= nonEmptyString(siblingAccount?.email);
        phone ??= nonEmptyString(siblingAccount?.phoneNumber);
      }
    }

    const label = nickname ?? email ?? phone ?? (uin ? `UIN ${uin}` : undefined);
    const detailParts = [
      email && email !== label ? email : undefined,
      phone && phone !== label ? phone : undefined,
      !phone && !email && uin && label !== `UIN ${uin}` ? `UIN ${uin}` : undefined,
      domain,
    ].filter((part): part is string => Boolean(part));

    if (hasToken || label) {
      return {
        signedIn: hasToken || hasNativeWorkBuddyState(home),
        ...(label ? { label } : {}),
        ...(detailParts.length > 0 ? { detail: detailParts.join(" · ") } : {}),
      };
    }
  }
  return { signedIn: hasNativeWorkBuddyState(home) };
}

/**
 * Manages the native WorkBuddy desktop login alongside isolated API Key accounts.
 */
export class WorkBuddyAccountStore implements CodeBuddyAccountStoreLike {
  readonly addMode = "apiKey" as const;
  readonly #root: string;
  readonly #adoptedHome: string;
  readonly #authInfoPath: string | undefined;
  readonly #siblingAuthInfoPath: string | undefined;
  readonly #dailyCheckin: DailyCheckinScheduler<typeof ADOPTED_ACCOUNT> | undefined;
  #queue: Promise<void> = Promise.resolve();

  constructor(
    dataDirectory: string,
    adoptedHome: string,
    authInfoPath?: string,
    siblingAuthInfoPath?: string,
    scheduleDailyCheckin = false,
    notifyLocal?: HarnessPluginContext["notifyLocal"],
  ) {
    this.#root = path.join(dataDirectory, "workbuddy-accounts");
    this.#adoptedHome = path.resolve(adoptedHome);
    this.#authInfoPath = authInfoPath ? path.resolve(authInfoPath) : undefined;
    this.#siblingAuthInfoPath = siblingAuthInfoPath ? path.resolve(siblingAuthInfoPath) : undefined;
    if (scheduleDailyCheckin) {
      this.#dailyCheckin = new DailyCheckinScheduler({
        root: path.join(this.#root, "checkin"),
        accounts: () => [ADOPTED_ACCOUNT],
        identity: () => this.#nativeBillingLogin()?.userId,
        checkin: (_account, signal, mayClaim) =>
          checkinWorkBuddyAccount(() => this.#nativeBillingLogin(), signal, mayClaim),
        checkedIn: async (_account, userId, signal) => {
          const login = this.#nativeBillingLogin();
          return login?.userId === userId && workBuddyAccountCheckedIn(login, signal);
        },
        ...(notifyLocal
          ? {
              onAutoCheckinComplete: ({ result }) => {
                const notification = formatDailyCheckinNotification({
                  harnessName: "WorkBuddy",
                  result,
                });
                return notification ? notifyLocal(notification) : undefined;
              },
            }
          : {}),
      });
    }
  }

  environment(): Record<string, string> {
    const file = this.#read();
    if (file.currentId === ADOPTED_ID) return {};
    const current = file.accounts.find((account) => account.id === file.currentId);
    if (!current) return {};
    mkdirSync(current.home, { recursive: true });
    return {
      CODEBUDDY_API_KEY: current.apiKey,
      WORKBUDDY_CONFIG_DIR: current.home,
    };
  }

  async list(): Promise<HarnessDirectoryAccount[]> {
    const accounts = await this.#run(() => this.#view(this.#read()));
    const checkin = this.#dailyCheckin;
    if (!checkin) return accounts;
    const login = this.#nativeBillingLogin();
    if (!login) return accounts;
    const dailyCheckin = await checkin.refreshState(ADOPTED_ACCOUNT, login.userId);
    return accounts.map((account) =>
      account.id === login.accountId ? { ...account, dailyCheckin } : account,
    );
  }

  /** Report the balance only for the selected native account. */
  personalBillingLogin(): WorkBuddyBillingLogin | undefined {
    return this.#read().currentId === ADOPTED_ID ? this.#nativeBillingLogin() : undefined;
  }

  /** Set daily check-in consent for the native personal account. */
  async setDailyCheckin(accountId: string, enabled: boolean): Promise<boolean> {
    return (await this.#dailyCheckin?.setEnabled(accountId, enabled)) ?? false;
  }

  /** Claim today's check-in for the native personal account without waiting for the schedule. */
  async claimDailyCheckin(accountId: string): Promise<boolean> {
    const checkin = this.#dailyCheckin;
    if (accountId !== ADOPTED_ID || !checkin) return false;
    return (await checkin.claimNow(ADOPTED_ACCOUNT)) !== undefined;
  }

  close(): void {
    this.#dailyCheckin?.close();
  }

  /** Use the native personal login or a shared CodeBuddy login for the exact same UID. */
  #nativeBillingLogin(): WorkBuddyBillingLogin | undefined {
    if (!this.#authInfoPath) return undefined;
    const workBuddy = readJsonRecord(this.#authInfoPath);
    const uid = billingUid(workBuddy);
    const origin = billingOrigin(record(workBuddy?.auth)?.domain);
    if (!uid || !origin) return undefined;
    const ownLogin = billingLogin(workBuddy, origin, uid);
    if (ownLogin || !this.#siblingAuthInfoPath) return ownLogin;
    const sibling = readJsonRecord(this.#siblingAuthInfoPath);
    const siblingOrigin = billingOrigin(record(sibling?.auth)?.domain);
    return siblingOrigin && billingUid(sibling) === uid
      ? billingLogin(sibling, siblingOrigin, uid)
      : undefined;
  }

  async addApiKey(input: { label?: string; apiKey?: string }): Promise<void> {
    const apiKey = input.apiKey?.trim() ?? "";
    if (!apiKey) throw new Error("请输入有效的 WorkBuddy API Key");
    await this.#run(() => {
      const file = this.#read();
      const id = randomBytes(8).toString("hex");
      const home = path.join(this.#root, "homes", id);
      mkdirSync(home, { recursive: true });
      const label = input.label?.trim() || `WorkBuddy Key ${file.accounts.length + 1}`;
      const accounts: StoredWorkBuddyApiKeyAccount[] = [
        ...file.accounts,
        { id, label, apiKey, home },
      ];
      this.#write({ version: 1, currentId: id, accounts });
    });
  }

  async select(accountId: string): Promise<void> {
    await this.#run(() => {
      const file = this.#read();
      if (accountId !== ADOPTED_ID && !file.accounts.some((account) => account.id === accountId)) {
        throw new Error("WorkBuddy account was not found");
      }
      this.#write({ ...file, currentId: accountId });
    });
  }

  async remove(accountId: string): Promise<void> {
    await this.#run(() => {
      if (accountId === ADOPTED_ID) {
        throw new Error("本机账号不可移除，请在 WorkBuddy 桌面端管理");
      }
      const file = this.#read();
      const target = file.accounts.find((account) => account.id === accountId);
      if (!target) throw new Error("WorkBuddy account was not found");
      const accounts = file.accounts.filter((account) => account.id !== accountId);
      const currentId = file.currentId === accountId ? ADOPTED_ID : file.currentId;
      this.#write({ version: 1, currentId, accounts });
      rmSync(target.home, { recursive: true, force: true });
    });
  }

  #view(file: WorkBuddyAccountFile): HarnessDirectoryAccount[] {
    const nativeIdentity = readWorkBuddyNativeIdentity(
      this.#adoptedHome,
      this.#authInfoPath,
      this.#siblingAuthInfoPath,
    );
    return [
      {
        id: ADOPTED_ID,
        label: nativeIdentity.label ?? "本机账号",
        detail: nativeIdentity.detail ?? "本地 WorkBuddy 登录",
        signedIn: nativeIdentity.signedIn,
        current: file.currentId === ADOPTED_ID,
        removable: false,
      },
      ...file.accounts.map((account) => ({
        id: account.id,
        label: account.label,
        detail: maskApiKey(account.apiKey),
        signedIn: true,
        current: file.currentId === account.id,
        removable: true,
      })),
    ];
  }

  #read(): WorkBuddyAccountFile {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.#file(), "utf8"));
      if (!parsed || typeof parsed !== "object" || !("accounts" in parsed)) {
        throw new Error("Invalid WorkBuddy account store");
      }
      const accounts = Array.isArray(parsed.accounts)
        ? parsed.accounts.flatMap((entry): StoredWorkBuddyApiKeyAccount[] => {
            if (!entry || typeof entry !== "object") return [];
            const id = "id" in entry ? entry.id : undefined;
            const label = "label" in entry ? entry.label : undefined;
            const apiKey = "apiKey" in entry ? entry.apiKey : undefined;
            const home = "home" in entry ? entry.home : undefined;
            if (
              typeof id !== "string" ||
              typeof label !== "string" ||
              typeof apiKey !== "string" ||
              typeof home !== "string" ||
              !id ||
              !apiKey ||
              !path.isAbsolute(home)
            ) {
              return [];
            }
            return [{ id, label, apiKey, home }];
          })
        : [];
      const currentId =
        "currentId" in parsed &&
        typeof parsed.currentId === "string" &&
        (parsed.currentId === ADOPTED_ID ||
          accounts.some((account) => account.id === parsed.currentId))
          ? parsed.currentId
          : ADOPTED_ID;
      return { version: 1, currentId, accounts };
    } catch {
      return { version: 1, currentId: ADOPTED_ID, accounts: [] };
    }
  }

  #write(file: WorkBuddyAccountFile): void {
    mkdirSync(this.#root, { recursive: true });
    const destination = this.#file();
    const temporary = `${destination}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(file)}\n`, { encoding: "utf8", mode: 0o600 });
    renameSync(temporary, destination);
  }

  #file(): string {
    return path.join(this.#root, "accounts.json");
  }

  #run<T>(work: () => T): Promise<T> {
    const run = this.#queue.then(work, work);
    this.#queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

export function workBuddyDataDirectory(environment: NodeJS.ProcessEnv): string {
  return environment.CODEXHOST_DATA_DIR
    ? path.resolve(environment.CODEXHOST_DATA_DIR)
    : path.join(environment.USERPROFILE ?? environment.HOME ?? homedir(), ".codexhost");
}

export function adoptedWorkBuddyHome(environment: NodeJS.ProcessEnv): string {
  return environment.WORKBUDDY_CONFIG_DIR
    ? path.resolve(environment.WORKBUDDY_CONFIG_DIR)
    : path.join(environment.USERPROFILE ?? environment.HOME ?? homedir(), ".workbuddy-ai");
}

function hasNativeWorkBuddyState(home: string): boolean {
  return existsSync(path.join(home, "settings.json")) || existsSync(home);
}
