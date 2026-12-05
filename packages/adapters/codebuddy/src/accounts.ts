import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import type { HarnessDirectoryAccount } from "@codexhost/harness-adapter";
import { commandInvocation } from "@codexhost/harness-discovery";

interface StoredCodeBuddyLoginAccount {
  readonly id: string;
  readonly kind: "login";
  readonly home: string;
  readonly authFilePath: string;
}

interface StoredCodeBuddyApiKeyAccount {
  readonly id: string;
  readonly kind: "apiKey";
  readonly label: string;
  readonly apiKey: string;
  readonly home: string;
}

type StoredCodeBuddyAccount = StoredCodeBuddyLoginAccount | StoredCodeBuddyApiKeyAccount;

interface CodeBuddyAccountFile {
  version: 1;
  currentId: string;
  accounts: StoredCodeBuddyAccount[];
}

const ADOPTED_ID = "adopted";

function maskApiKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (trimmed.length <= 8) return "API Key";
  return `API Key · ${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}

export interface CodeBuddyNativeIdentity {
  readonly signedIn: boolean;
  readonly label?: string;
  readonly detail?: string;
}

export function defaultCodeBuddyAuthInfoPath(
  environment: NodeJS.ProcessEnv,
  platform: string = process.platform,
): string {
  const home = environment.USERPROFILE ?? environment.HOME ?? homedir();
  if (platform === "win32") {
    const localAppData = environment.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
    return path.join(
      localAppData,
      "CodeBuddyExtension",
      "Data",
      "Public",
      "auth",
      "Tencent-Cloud.coding-copilot.info",
    );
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
      "Tencent-Cloud.coding-copilot.info",
    );
  }
  const xdgData = environment.XDG_DATA_HOME ?? path.join(home, ".local", "share");
  return path.join(
    xdgData,
    "CodeBuddyExtension",
    "Data",
    "Public",
    "auth",
    "Tencent-Cloud.coding-copilot.info",
  );
}

function readAuthInfoFile(authInfoPath: string): {
  readonly hasToken: boolean;
  readonly label?: string;
  readonly detail?: string;
} | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(authInfoPath, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    const account =
      record.account && typeof record.account === "object" && !Array.isArray(record.account)
        ? (record.account as Record<string, unknown>)
        : null;
    const auth =
      record.auth && typeof record.auth === "object" && !Array.isArray(record.auth)
        ? (record.auth as Record<string, unknown>)
        : null;
    const nickname =
      typeof account?.nickname === "string" && account.nickname.trim()
        ? account.nickname.trim()
        : undefined;
    const email =
      typeof account?.email === "string" && account.email.trim() ? account.email.trim() : undefined;
    const phone =
      typeof account?.phoneNumber === "string" && account.phoneNumber.trim()
        ? account.phoneNumber.trim()
        : undefined;
    const domain =
      typeof auth?.domain === "string" && auth.domain.trim() ? auth.domain.trim() : undefined;
    const hasToken =
      (typeof auth?.accessToken === "string" && auth.accessToken.length > 0) ||
      (typeof auth?.refreshToken === "string" && auth.refreshToken.length > 0);
    const label = nickname ?? email ?? phone;
    const detailParts = [
      email && email !== label ? email : undefined,
      phone && phone !== label ? phone : undefined,
      domain,
    ].filter((part): part is string => Boolean(part));
    if (!hasToken && !label) return null;
    return {
      hasToken,
      ...(label ? { label } : {}),
      ...(detailParts.length > 0 ? { detail: detailParts.join(" · ") } : {}),
    };
  } catch {
    return null;
  }
}

export function readCodeBuddyNativeIdentity(
  home: string,
  authInfoPath?: string,
): CodeBuddyNativeIdentity {
  if (authInfoPath) {
    const parsed = readAuthInfoFile(authInfoPath);
    if (parsed) {
      return {
        signedIn: parsed.hasToken || hasNativeCodeBuddyState(home),
        ...(parsed.label ? { label: parsed.label } : {}),
        ...(parsed.detail ? { detail: parsed.detail } : {}),
      };
    }
  }
  return { signedIn: hasNativeCodeBuddyState(home) };
}

function readIsolatedLoginIdentity(authFilePath: string): CodeBuddyNativeIdentity {
  const parsed = readAuthInfoFile(authFilePath);
  if (!parsed) return { signedIn: false };
  return {
    signedIn: parsed.hasToken,
    ...(parsed.label ? { label: parsed.label } : {}),
    ...(parsed.detail ? { detail: parsed.detail } : {}),
  };
}

/**
 * Manages the native CodeBuddy local login alongside isolated multi-account OAuth logins
 * (`CODEBUDDY_AUTH_FILE_PATH` + `CODEBUDDY_CONFIG_DIR`) and any previously saved API Key accounts.
 * Credentials stay on disk inside the local Host data directory and are never returned to UI callers.
 */
export class CodeBuddyAccountStore {
  readonly addMode = "login" as const;
  readonly #root: string;
  readonly #adoptedHome: string;
  readonly #authInfoPath: string | undefined;
  #queue: Promise<void> = Promise.resolve();

  constructor(dataDirectory: string, adoptedHome: string, authInfoPath?: string) {
    this.#root = path.join(dataDirectory, "codebuddy-accounts");
    this.#adoptedHome = path.resolve(adoptedHome);
    this.#authInfoPath = authInfoPath ? path.resolve(authInfoPath) : undefined;
  }

  environment(): Record<string, string> {
    const file = this.#read();
    if (file.currentId === ADOPTED_ID) return {};
    const current = file.accounts.find((account) => account.id === file.currentId);
    if (!current) return {};
    mkdirSync(current.home, { recursive: true });
    if (current.kind === "login") {
      mkdirSync(path.dirname(current.authFilePath), { recursive: true });
      return {
        CODEBUDDY_CONFIG_DIR: current.home,
        CODEBUDDY_AUTH_FILE_PATH: current.authFilePath,
      };
    }
    return {
      CODEBUDDY_API_KEY: current.apiKey,
      CODEBUDDY_CONFIG_DIR: current.home,
    };
  }

  async list(): Promise<HarnessDirectoryAccount[]> {
    return this.#run(() => this.#view(this.#read()));
  }

  async beginLogin(
    executable: string,
    environment: NodeJS.ProcessEnv,
    launch: typeof spawn = spawn,
  ): Promise<void> {
    await this.#run(() => {
      const file = this.#read();
      const reusable = file.accounts.find(
        (account): account is StoredCodeBuddyLoginAccount =>
          account.kind === "login" && !readIsolatedLoginIdentity(account.authFilePath).signedIn,
      );
      const id = reusable?.id ?? randomBytes(8).toString("hex");
      const slotRoot = path.join(this.#root, "homes", id);
      const home = reusable?.home ?? path.join(slotRoot, "config");
      const authFilePath = reusable?.authFilePath ?? path.join(slotRoot, "auth.info");
      mkdirSync(home, { recursive: true });
      mkdirSync(path.dirname(authFilePath), { recursive: true });
      const accounts: StoredCodeBuddyAccount[] = reusable
        ? file.accounts
        : [...file.accounts, { id, kind: "login", home, authFilePath }];
      this.#write({ version: 1, currentId: file.currentId, accounts });

      const env: NodeJS.ProcessEnv = {};
      for (const [key, value] of Object.entries(environment)) {
        if (value !== undefined) env[key] = value;
      }
      delete env.CODEBUDDY_API_KEY;
      delete env.CODEBUDDY_AUTH_TOKEN;
      env.CODEBUDDY_CONFIG_DIR = home;
      env.CODEBUDDY_AUTH_FILE_PATH = authFilePath;
      const invocation = commandInvocation(executable, [], env);
      const child = launch(invocation.command, invocation.arguments, {
        env,
        detached: true,
        stdio: "ignore",
        windowsHide: false,
        ...(invocation.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      });
      child.on?.("error", () => undefined);
      child.unref();
    });
  }

  async addApiKey(input: { label?: string; apiKey?: string }): Promise<void> {
    const apiKey = input.apiKey?.trim() ?? "";
    if (!apiKey) throw new Error("请输入有效的 CodeBuddy API Key");
    await this.#run(() => {
      const file = this.#read();
      const id = randomBytes(8).toString("hex");
      const home = path.join(this.#root, "homes", id);
      mkdirSync(home, { recursive: true });
      const label = input.label?.trim() || `CodeBuddy Key ${file.accounts.length + 1}`;
      const accounts: StoredCodeBuddyAccount[] = [
        ...file.accounts,
        { id, kind: "apiKey", label, apiKey, home },
      ];
      this.#write({ version: 1, currentId: id, accounts });
    });
  }

  async select(accountId: string): Promise<void> {
    await this.#run(() => {
      const file = this.#read();
      if (accountId !== ADOPTED_ID) {
        const target = file.accounts.find((account) => account.id === accountId);
        if (!target) throw new Error("CodeBuddy account was not found");
        if (target.kind === "login" && !readIsolatedLoginIdentity(target.authFilePath).signedIn) {
          throw new Error("CodeBuddy account is not signed in yet");
        }
      }
      this.#write({ ...file, currentId: accountId });
    });
  }

  async remove(accountId: string): Promise<void> {
    await this.#run(() => {
      if (accountId === ADOPTED_ID) {
        throw new Error("本机账号不可移除，请在原生客户端管理");
      }
      const file = this.#read();
      const target = file.accounts.find((account) => account.id === accountId);
      if (!target) throw new Error("CodeBuddy account was not found");
      const accounts = file.accounts.filter((account) => account.id !== accountId);
      const currentId = file.currentId === accountId ? ADOPTED_ID : file.currentId;
      this.#write({ version: 1, currentId, accounts });
      const slotDirectory = target.kind === "login" ? path.dirname(target.home) : target.home;
      rmSync(slotDirectory, { recursive: true, force: true });
    });
  }

  #view(file: CodeBuddyAccountFile): HarnessDirectoryAccount[] {
    const nativeIdentity = readCodeBuddyNativeIdentity(this.#adoptedHome, this.#authInfoPath);
    const items: HarnessDirectoryAccount[] = [
      {
        id: ADOPTED_ID,
        label: nativeIdentity.label ?? "本机账号",
        detail: nativeIdentity.detail ?? "本地 CodeBuddy 登录",
        signedIn: nativeIdentity.signedIn,
        current: file.currentId === ADOPTED_ID,
        removable: false,
      },
      ...file.accounts.map((account): HarnessDirectoryAccount => {
        if (account.kind === "login") {
          const identity = readIsolatedLoginIdentity(account.authFilePath);
          return {
            id: account.id,
            label:
              identity.label ?? (identity.signedIn ? "CodeBuddy 账号" : "CodeBuddy 账号（待登录）"),
            ...(identity.detail ? { detail: identity.detail } : {}),
            signedIn: identity.signedIn,
            current: file.currentId === account.id,
            removable: true,
          };
        }
        return {
          id: account.id,
          label: account.label,
          detail: maskApiKey(account.apiKey),
          signedIn: true,
          current: file.currentId === account.id,
          removable: true,
        };
      }),
    ];
    return items;
  }

  #read(): CodeBuddyAccountFile {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.#file(), "utf8"));
      if (!parsed || typeof parsed !== "object" || !("accounts" in parsed)) {
        throw new Error("Invalid CodeBuddy account store");
      }
      const accounts = Array.isArray(parsed.accounts)
        ? parsed.accounts.flatMap((entry): StoredCodeBuddyAccount[] => {
            if (!entry || typeof entry !== "object") return [];
            const id = "id" in entry ? entry.id : undefined;
            const kind = "kind" in entry ? entry.kind : undefined;
            const home = "home" in entry ? entry.home : undefined;
            if (
              typeof id !== "string" ||
              !id ||
              typeof home !== "string" ||
              !path.isAbsolute(home)
            ) {
              return [];
            }
            if (kind === "login") {
              const authFilePath = "authFilePath" in entry ? entry.authFilePath : undefined;
              if (typeof authFilePath !== "string" || !path.isAbsolute(authFilePath)) return [];
              return [{ id, kind: "login", home, authFilePath }];
            }
            const label = "label" in entry ? entry.label : undefined;
            const apiKey = "apiKey" in entry ? entry.apiKey : undefined;
            if (typeof label !== "string" || typeof apiKey !== "string" || !apiKey) {
              return [];
            }
            return [{ id, kind: "apiKey", label, apiKey, home }];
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

  #write(file: CodeBuddyAccountFile): void {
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

export function codeBuddyDataDirectory(environment: NodeJS.ProcessEnv): string {
  return environment.CODEXHOST_DATA_DIR
    ? path.resolve(environment.CODEXHOST_DATA_DIR)
    : path.join(environment.USERPROFILE ?? environment.HOME ?? homedir(), ".codexhost");
}

export function adoptedCodeBuddyHome(environment: NodeJS.ProcessEnv): string {
  return environment.CODEBUDDY_CONFIG_DIR
    ? path.resolve(environment.CODEBUDDY_CONFIG_DIR)
    : path.join(environment.USERPROFILE ?? environment.HOME ?? homedir(), ".codebuddy");
}

function hasNativeCodeBuddyState(home: string): boolean {
  return (
    existsSync(path.join(home, "user-state.json")) ||
    existsSync(path.join(home, "settings.json")) ||
    existsSync(home)
  );
}
