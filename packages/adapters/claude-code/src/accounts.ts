import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import type { HarnessDirectoryAccount } from "@codexhost/harness-adapter";
import { commandInvocation } from "@codexhost/harness-discovery";

interface StoredClaudeAccount {
  readonly id: string;
  readonly configDir: string;
}

interface ClaudeAccountFile {
  version: 1;
  currentId: string | null;
  accounts: StoredClaudeAccount[];
}

export interface ClaudeIdentity {
  readonly signedIn: boolean;
  readonly label?: string;
  readonly detail?: string;
}

const ADOPTED_ID = "adopted";

/**
 * Each Claude Code account owns an isolated `CLAUDE_CONFIG_DIR`.
 * The pre-existing `~/.claude` directory is adopted in place and never deleted on removal.
 */
export class ClaudeAccountStore {
  readonly #root: string;
  readonly #adoptedConfigDir: string;
  #queue: Promise<void> = Promise.resolve();

  constructor(dataDirectory: string, adoptedConfigDir: string) {
    this.#root = path.join(dataDirectory, "claude-code-accounts");
    this.#adoptedConfigDir = path.resolve(adoptedConfigDir);
  }

  environment(): Record<string, string> {
    const file = this.#read();
    const current = file.accounts.find((account) => account.id === file.currentId);
    if (!current) return {};
    if (path.resolve(current.configDir) === this.#adoptedConfigDir) return {};
    return { CLAUDE_CONFIG_DIR: current.configDir };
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
        (account) =>
          path.resolve(account.configDir) !== this.#adoptedConfigDir &&
          !readClaudeIdentity(account.configDir).signedIn,
      );
      const id = reusable?.id ?? randomBytes(8).toString("hex");
      const configDir = reusable?.configDir ?? path.join(this.#root, "homes", id);
      mkdirSync(configDir, { recursive: true });
      const accounts = reusable ? file.accounts : [...file.accounts, { id, configDir }];
      const currentId = file.accounts.some(
        (account) => readClaudeIdentity(account.configDir).signedIn,
      )
        ? file.currentId
        : id;
      this.#write({ version: 1, currentId, accounts });

      const env: NodeJS.ProcessEnv = {};
      for (const [key, value] of Object.entries(environment)) {
        if (value !== undefined) env[key] = value;
      }
      env.CLAUDE_CONFIG_DIR = configDir;
      const invocation = commandInvocation(executable, ["auth", "login"], env);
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

  async select(accountId: string): Promise<void> {
    await this.#run(() => {
      const file = this.#read();
      const target = file.accounts.find((account) => account.id === accountId);
      if (!target) throw new Error("Claude Code account was not found");
      if (!readClaudeIdentity(target.configDir).signedIn) {
        throw new Error("Claude Code account is not signed in yet");
      }
      this.#write({ ...file, currentId: accountId });
    });
  }

  async remove(accountId: string): Promise<void> {
    await this.#run(() => {
      const file = this.#read();
      const target = file.accounts.find((account) => account.id === accountId);
      if (!target) throw new Error("Claude Code account was not found");
      const accounts = file.accounts.filter((account) => account.id !== accountId);
      const currentId =
        file.currentId === accountId
          ? (accounts.find((account) => readClaudeIdentity(account.configDir).signedIn)?.id ??
            accounts[0]?.id ??
            null)
          : file.currentId;
      this.#write({ version: 1, currentId, accounts });
      if (path.resolve(target.configDir) !== this.#adoptedConfigDir) {
        rmSync(target.configDir, { recursive: true, force: true });
      }
    });
  }

  #view(file: ClaudeAccountFile): HarnessDirectoryAccount[] {
    return file.accounts.map((account) => {
      const identity = readClaudeIdentity(account.configDir);
      const isAdopted = path.resolve(account.configDir) === this.#adoptedConfigDir;
      return {
        id: account.id,
        label:
          identity.label ??
          (isAdopted ? "本机账号" : identity.signedIn ? "Claude 账号" : "Claude 账号（待登录）"),
        ...(identity.detail ? { detail: identity.detail } : {}),
        signedIn: identity.signedIn,
        current: account.id === file.currentId,
        removable: !isAdopted,
      };
    });
  }

  #read(): ClaudeAccountFile {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.#file(), "utf8"));
      if (!parsed || typeof parsed !== "object" || !("accounts" in parsed)) {
        throw new Error("Invalid Claude Code account store");
      }
      const accounts = Array.isArray(parsed.accounts)
        ? parsed.accounts.flatMap((entry): StoredClaudeAccount[] => {
            if (!entry || typeof entry !== "object") return [];
            const id = "id" in entry ? entry.id : undefined;
            const configDir = "configDir" in entry ? entry.configDir : undefined;
            if (
              typeof id !== "string" ||
              typeof configDir !== "string" ||
              !id ||
              !path.isAbsolute(configDir)
            ) {
              return [];
            }
            return [{ id, configDir }];
          })
        : [];
      const currentId =
        "currentId" in parsed &&
        (parsed.currentId === null ||
          (typeof parsed.currentId === "string" &&
            accounts.some((account) => account.id === parsed.currentId)))
          ? parsed.currentId
          : (accounts[0]?.id ?? null);
      return { version: 1, currentId, accounts };
    } catch {
      return this.#adopt();
    }
  }

  #adopt(): ClaudeAccountFile {
    const identity = readClaudeIdentity(this.#adoptedConfigDir);
    if (!identity.signedIn) return { version: 1, currentId: null, accounts: [] };
    const file: ClaudeAccountFile = {
      version: 1,
      currentId: ADOPTED_ID,
      accounts: [{ id: ADOPTED_ID, configDir: this.#adoptedConfigDir }],
    };
    this.#write(file);
    return file;
  }

  #write(file: ClaudeAccountFile): void {
    mkdirSync(this.#root, { recursive: true });
    const destination = this.#file();
    const temporary = `${destination}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(file)}\n`, "utf8");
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

export function claudeDataDirectory(environment: NodeJS.ProcessEnv): string {
  return environment.CODEXHOST_DATA_DIR
    ? path.resolve(environment.CODEXHOST_DATA_DIR)
    : path.join(environment.USERPROFILE ?? environment.HOME ?? homedir(), ".codexhost");
}

export function adoptedClaudeConfigDir(environment: NodeJS.ProcessEnv): string {
  return environment.CLAUDE_CONFIG_DIR
    ? path.resolve(environment.CLAUDE_CONFIG_DIR)
    : path.join(environment.USERPROFILE ?? environment.HOME ?? homedir(), ".claude");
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

export function readClaudeIdentity(configDir: string): ClaudeIdentity {
  const state = readJsonRecord(path.join(configDir, ".claude.json"));
  const oauthAccount =
    state && typeof state.oauthAccount === "object" && state.oauthAccount !== null
      ? (state.oauthAccount as Record<string, unknown>)
      : null;
  const email =
    typeof oauthAccount?.emailAddress === "string" && oauthAccount.emailAddress.trim()
      ? oauthAccount.emailAddress.trim()
      : undefined;
  const displayName =
    typeof oauthAccount?.displayName === "string" && oauthAccount.displayName.trim()
      ? oauthAccount.displayName.trim()
      : undefined;

  const credentials = readJsonRecord(path.join(configDir, ".credentials.json"));
  const oauthCreds =
    credentials &&
    typeof credentials.claudeAiOauth === "object" &&
    credentials.claudeAiOauth !== null
      ? (credentials.claudeAiOauth as Record<string, unknown>)
      : null;
  const hasOauthToken =
    (typeof oauthCreds?.accessToken === "string" && oauthCreds.accessToken.length > 0) ||
    (typeof oauthCreds?.refreshToken === "string" && oauthCreds.refreshToken.length > 0);

  const resolvedLabel = email ?? displayName;
  if (resolvedLabel || hasOauthToken) {
    return {
      signedIn: true,
      ...(resolvedLabel ? { label: resolvedLabel } : {}),
    };
  }

  const settings = readJsonRecord(path.join(configDir, "settings.json"));
  const env =
    settings && typeof settings.env === "object" && settings.env !== null
      ? (settings.env as Record<string, unknown>)
      : null;
  const hasApiKey =
    (typeof env?.ANTHROPIC_API_KEY === "string" && env.ANTHROPIC_API_KEY.trim().length > 0) ||
    (typeof env?.ANTHROPIC_AUTH_TOKEN === "string" && env.ANTHROPIC_AUTH_TOKEN.trim().length > 0);
  if (hasApiKey) {
    return {
      signedIn: true,
      detail: "API Key / Token",
    };
  }

  return { signedIn: false };
}
