import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import type { HarnessDirectoryAccount } from "@codexhost/harness-adapter";

interface StoredCursorApiKeyAccount {
  readonly id: string;
  readonly label: string;
  readonly apiKey: string;
}

interface CursorAccountFile {
  version: 1;
  currentId: string;
  accounts: StoredCursorApiKeyAccount[];
}

const ADOPTED_ID = "adopted";

function maskApiKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (trimmed.length <= 8) return "API Key";
  return `API Key · ${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}

export function defaultCursorAuthPath(
  environment: NodeJS.ProcessEnv,
  platform: string = process.platform,
): string {
  const home = environment.HOME ?? environment.USERPROFILE ?? homedir();
  if (platform === "darwin") return path.join(home, ".cursor", "auth.json");
  if (platform === "win32") {
    return path.join(
      environment.APPDATA ?? path.join(home, "AppData", "Roaming"),
      "Cursor",
      "auth.json",
    );
  }
  return path.join(
    environment.XDG_CONFIG_HOME ?? path.join(home, ".config"),
    "cursor",
    "auth.json",
  );
}

function hasNativeCursorLogin(environment: NodeJS.ProcessEnv, platform: string): boolean {
  if (environment.CURSOR_API_KEY?.trim()) return true;
  return existsSync(defaultCursorAuthPath(environment, platform));
}

/**
 * Manages the native Cursor CLI login alongside isolated `CURSOR_API_KEY` accounts.
 * Credentials stay on disk inside the local Host data directory and are never returned to UI callers.
 */
export class CursorAccountStore {
  readonly #root: string;
  readonly #environment: NodeJS.ProcessEnv;
  readonly #platform: string;
  #queue: Promise<void> = Promise.resolve();

  constructor(
    dataDirectory: string,
    environment: NodeJS.ProcessEnv = process.env,
    platform: string = process.platform,
  ) {
    this.#root = path.join(dataDirectory, "cursor-cli-accounts");
    this.#environment = environment;
    this.#platform = platform;
  }

  environment(): Record<string, string> {
    const file = this.#read();
    if (file.currentId === ADOPTED_ID) return {};
    const current = file.accounts.find((account) => account.id === file.currentId);
    if (!current) return {};
    return { CURSOR_API_KEY: current.apiKey };
  }

  async list(): Promise<HarnessDirectoryAccount[]> {
    return this.#run(() => this.#view(this.#read()));
  }

  async addApiKey(input: { label?: string; apiKey?: string }): Promise<void> {
    const apiKey = input.apiKey?.trim() ?? "";
    if (!apiKey) throw new Error("请输入有效的 Cursor API Key");
    await this.#run(() => {
      const file = this.#read();
      const id = randomBytes(8).toString("hex");
      const label = input.label?.trim() || `Cursor Key ${file.accounts.length + 1}`;
      const accounts: StoredCursorApiKeyAccount[] = [...file.accounts, { id, label, apiKey }];
      this.#write({ version: 1, currentId: id, accounts });
    });
  }

  async select(accountId: string): Promise<void> {
    await this.#run(() => {
      const file = this.#read();
      if (accountId !== ADOPTED_ID && !file.accounts.some((account) => account.id === accountId)) {
        throw new Error("Cursor account was not found");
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
      if (!file.accounts.some((account) => account.id === accountId)) {
        throw new Error("Cursor account was not found");
      }
      const accounts = file.accounts.filter((account) => account.id !== accountId);
      const currentId = file.currentId === accountId ? ADOPTED_ID : file.currentId;
      this.#write({ version: 1, currentId, accounts });
    });
  }

  #view(file: CursorAccountFile): HarnessDirectoryAccount[] {
    return [
      {
        id: ADOPTED_ID,
        label: "本机账号",
        detail: "本地 Cursor CLI 登录",
        signedIn: hasNativeCursorLogin(this.#environment, this.#platform),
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

  #read(): CursorAccountFile {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.#file(), "utf8"));
      if (!parsed || typeof parsed !== "object" || !("accounts" in parsed)) {
        throw new Error("Invalid Cursor account store");
      }
      const accounts = Array.isArray(parsed.accounts)
        ? parsed.accounts.flatMap((entry): StoredCursorApiKeyAccount[] => {
            if (!entry || typeof entry !== "object") return [];
            const id = "id" in entry ? entry.id : undefined;
            const label = "label" in entry ? entry.label : undefined;
            const apiKey = "apiKey" in entry ? entry.apiKey : undefined;
            if (
              typeof id !== "string" ||
              typeof label !== "string" ||
              typeof apiKey !== "string" ||
              !id ||
              !apiKey
            ) {
              return [];
            }
            return [{ id, label, apiKey }];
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

  #write(file: CursorAccountFile): void {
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

export function cursorDataDirectory(environment: NodeJS.ProcessEnv): string {
  return environment.CODEXHOST_DATA_DIR
    ? path.resolve(environment.CODEXHOST_DATA_DIR)
    : path.join(environment.USERPROFILE ?? environment.HOME ?? homedir(), ".codexhost");
}
