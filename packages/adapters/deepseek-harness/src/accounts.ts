import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import type { HarnessDirectoryAccount } from "@codexhost/harness-adapter";

interface StoredDeepSeekAccount {
  readonly id: string;
  readonly label: string;
  readonly apiKey: string;
  readonly home: string;
}

interface DeepSeekAccountFile {
  version: 1;
  currentId: string;
  accounts: StoredDeepSeekAccount[];
}

const ADOPTED_ID = "adopted";

function maskApiKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (trimmed.length <= 8) return "API Key";
  return `DeepSeek API · ${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}

function hasNativeDshState(home: string, environment: NodeJS.ProcessEnv): boolean {
  return Boolean(
    environment.DEEPSEEK_API_KEY?.trim() ||
    existsSync(path.join(home, ".credentials.yaml")) ||
    existsSync(path.join(home, ".env")) ||
    existsSync(path.join(home, "profiles")),
  );
}

/**
 * Manages the native `~/.dsh` local configuration alongside isolated official
 * `DEEPSEEK_API_KEY` + `DSH_HOME` accounts.
 */
export class DeepSeekAccountStore {
  readonly #root: string;
  readonly #adoptedHome: string;
  readonly #environment: NodeJS.ProcessEnv;
  #queue: Promise<void> = Promise.resolve();

  constructor(
    dataDirectory: string,
    adoptedHome: string,
    environment: NodeJS.ProcessEnv = process.env,
  ) {
    this.#root = path.join(dataDirectory, "deepseek-harness-accounts");
    this.#adoptedHome = path.resolve(adoptedHome);
    this.#environment = environment;
  }

  environment(): Record<string, string> {
    const file = this.#read();
    if (file.currentId === ADOPTED_ID) return {};
    const current = file.accounts.find((account) => account.id === file.currentId);
    if (!current) return {};
    mkdirSync(current.home, { recursive: true });
    return {
      DSH_HOME: current.home,
      DEEPSEEK_API_KEY: current.apiKey,
    };
  }

  managedApiKeyEnvironments(): Array<{
    readonly id: string;
    readonly label: string;
    readonly environment: Record<string, string>;
  }> {
    const file = this.#read();
    return file.accounts.map((account) => ({
      id: account.id,
      label: account.label,
      environment: {
        DSH_HOME: account.home,
        DEEPSEEK_API_KEY: account.apiKey,
      },
    }));
  }

  async list(): Promise<HarnessDirectoryAccount[]> {
    return this.#run(() => this.#view(this.#read()));
  }

  async addApiKey(input: { label?: string; apiKey?: string }): Promise<void> {
    const apiKey = input.apiKey?.trim() ?? "";
    if (!apiKey) throw new Error("请输入有效的 DeepSeek API Key");
    await this.#run(() => {
      const file = this.#read();
      const id = randomBytes(8).toString("hex");
      const home = path.join(this.#root, "homes", id);
      mkdirSync(home, { recursive: true });
      const label = input.label?.trim() || `DeepSeek Key ${file.accounts.length + 1}`;
      const accounts: StoredDeepSeekAccount[] = [...file.accounts, { id, label, apiKey, home }];
      this.#write({ version: 1, currentId: id, accounts });
    });
  }

  async select(accountId: string): Promise<void> {
    await this.#run(() => {
      const file = this.#read();
      if (accountId !== ADOPTED_ID && !file.accounts.some((account) => account.id === accountId)) {
        throw new Error("DeepSeek account was not found");
      }
      this.#write({ ...file, currentId: accountId });
    });
  }

  async remove(accountId: string): Promise<void> {
    await this.#run(() => {
      if (accountId === ADOPTED_ID) {
        throw new Error("本机配置不可移除，请在原生目录管理");
      }
      const file = this.#read();
      const target = file.accounts.find((account) => account.id === accountId);
      if (!target) throw new Error("DeepSeek account was not found");
      const accounts = file.accounts.filter((account) => account.id !== accountId);
      const currentId = file.currentId === accountId ? ADOPTED_ID : file.currentId;
      this.#write({ version: 1, currentId, accounts });
      rmSync(target.home, { recursive: true, force: true });
    });
  }

  #view(file: DeepSeekAccountFile): HarnessDirectoryAccount[] {
    return [
      {
        id: ADOPTED_ID,
        label: "本机配置",
        detail: "本地 ~/.dsh 配置",
        signedIn: hasNativeDshState(this.#adoptedHome, this.#environment),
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

  #read(): DeepSeekAccountFile {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.#file(), "utf8"));
      if (!parsed || typeof parsed !== "object" || !("accounts" in parsed)) {
        throw new Error("Invalid DeepSeek account store");
      }
      const accounts = Array.isArray(parsed.accounts)
        ? parsed.accounts.flatMap((entry): StoredDeepSeekAccount[] => {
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

  #write(file: DeepSeekAccountFile): void {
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

export function deepSeekDataDirectory(environment: NodeJS.ProcessEnv): string {
  return environment.CODEXHOST_DATA_DIR
    ? path.resolve(environment.CODEXHOST_DATA_DIR)
    : path.join(environment.USERPROFILE ?? environment.HOME ?? homedir(), ".codexhost");
}

export function adoptedDeepSeekHome(environment: NodeJS.ProcessEnv): string {
  return environment.DSH_HOME
    ? path.resolve(environment.DSH_HOME)
    : path.join(environment.USERPROFILE ?? environment.HOME ?? homedir(), ".dsh");
}
