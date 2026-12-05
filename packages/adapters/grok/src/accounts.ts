import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import type { HarnessDirectoryAccount } from "@codexhost/harness-adapter";
import { commandInvocation } from "@codexhost/harness-discovery";

interface StoredGrokAccount {
  readonly id: string;
  readonly home: string;
}

interface GrokAccountFile {
  version: 1;
  currentId: string | null;
  accounts: StoredGrokAccount[];
}

export interface GrokIdentity {
  readonly signedIn: boolean;
  readonly label?: string;
  readonly detail?: string;
}

const ADOPTED_ID = "adopted";
const XAI_OAUTH_CLIENT = "b1a00492-073a-47ea-816f-4c329264a828";

export function readGrokIdentity(home: string): GrokIdentity {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path.join(home, "auth.json"), "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { signedIn: false };
    }
    const auth = parsed as Record<string, unknown>;
    const preferred = auth[`https://auth.x.ai::${XAI_OAUTH_CLIENT}`] ?? auth["https://auth.x.ai"];
    const candidates = [
      ...(preferred && typeof preferred === "object" ? [preferred as Record<string, unknown>] : []),
      ...Object.values(auth).filter((value): value is Record<string, unknown> =>
        Boolean(value && typeof value === "object" && !Array.isArray(value)),
      ),
    ];
    for (const entry of candidates) {
      const hasToken =
        (typeof entry.key === "string" && entry.key.length > 0) ||
        (typeof entry.refresh_token === "string" && entry.refresh_token.length > 0);
      if (!hasToken) continue;
      const email =
        typeof entry.email === "string" && entry.email.trim() ? entry.email.trim() : undefined;
      const first =
        typeof entry.first_name === "string" && entry.first_name.trim()
          ? entry.first_name.trim()
          : "";
      const last =
        typeof entry.last_name === "string" && entry.last_name.trim() ? entry.last_name.trim() : "";
      const fullName = `${last}${first}`.trim() || undefined;
      const team =
        typeof entry.coding_data_team === "string" && entry.coding_data_team.trim()
          ? entry.coding_data_team.trim()
          : undefined;
      const label = email ?? fullName;
      const detailParts = [
        fullName && fullName !== label ? fullName : undefined,
        team ? `xAI · ${team}` : undefined,
      ].filter((part): part is string => Boolean(part));
      return {
        signedIn: true,
        ...(label ? { label } : {}),
        ...(detailParts.length > 0 ? { detail: detailParts.join(" · ") } : {}),
      };
    }
  } catch {
    /* Fall through to unsigned when auth.json is absent or malformed. */
  }
  return { signedIn: false };
}

/**
 * Each Grok Build account owns an isolated `GROK_HOME` directory.
 * The user's pre-existing `~/.grok` is adopted in place and never deleted on removal.
 */
export class GrokAccountStore {
  readonly #root: string;
  readonly #adoptedHome: string;
  #queue: Promise<void> = Promise.resolve();

  constructor(dataDirectory: string, adoptedHome: string) {
    this.#root = path.join(dataDirectory, "grok-accounts");
    this.#adoptedHome = path.resolve(adoptedHome);
  }

  environment(): Record<string, string> {
    const file = this.#read();
    const current = file.accounts.find((account) => account.id === file.currentId);
    if (!current || path.resolve(current.home) === this.#adoptedHome) return {};
    mkdirSync(current.home, { recursive: true });
    return { GROK_HOME: current.home };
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
          path.resolve(account.home) !== this.#adoptedHome &&
          !readGrokIdentity(account.home).signedIn,
      );
      const id = reusable?.id ?? randomBytes(8).toString("hex");
      const home = reusable?.home ?? path.join(this.#root, "homes", id);
      mkdirSync(home, { recursive: true });
      const accounts = reusable ? file.accounts : [...file.accounts, { id, home }];
      const currentId = file.accounts.some((account) => readGrokIdentity(account.home).signedIn)
        ? file.currentId
        : id;
      this.#write({ version: 1, currentId, accounts });

      const env: NodeJS.ProcessEnv = {};
      for (const [key, value] of Object.entries(environment)) {
        if (value !== undefined) env[key] = value;
      }
      delete env.XAI_API_KEY;
      delete env.GROK_API_KEY;
      delete env.GROK_TOKEN;
      env.GROK_HOME = home;
      const invocation = commandInvocation(executable, ["login"], env);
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
      if (!target) throw new Error("Grok account was not found");
      if (!readGrokIdentity(target.home).signedIn) {
        throw new Error("Grok account is not signed in yet");
      }
      this.#write({ ...file, currentId: accountId });
    });
  }

  async remove(accountId: string): Promise<void> {
    await this.#run(() => {
      const file = this.#read();
      const target = file.accounts.find((account) => account.id === accountId);
      if (!target) throw new Error("Grok account was not found");
      if (path.resolve(target.home) === this.#adoptedHome) {
        throw new Error("本机账号不可移除，请在原生客户端管理");
      }
      const accounts = file.accounts.filter((account) => account.id !== accountId);
      const currentId =
        file.currentId === accountId
          ? (accounts.find((account) => readGrokIdentity(account.home).signedIn)?.id ??
            accounts[0]?.id ??
            null)
          : file.currentId;
      this.#write({ version: 1, currentId, accounts });
      rmSync(target.home, { recursive: true, force: true });
    });
  }

  #view(file: GrokAccountFile): HarnessDirectoryAccount[] {
    return file.accounts.map((account) => {
      const identity = readGrokIdentity(account.home);
      const isAdopted = path.resolve(account.home) === this.#adoptedHome;
      return {
        id: account.id,
        label:
          identity.label ??
          (isAdopted ? "本机账号" : identity.signedIn ? "Grok 账号" : "Grok 账号（待登录）"),
        ...(identity.detail ? { detail: identity.detail } : {}),
        signedIn: identity.signedIn,
        current: account.id === file.currentId,
        removable: !isAdopted,
      };
    });
  }

  #read(): GrokAccountFile {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.#file(), "utf8"));
      if (!parsed || typeof parsed !== "object" || !("accounts" in parsed)) {
        throw new Error("Invalid Grok account store");
      }
      const accounts = Array.isArray(parsed.accounts)
        ? parsed.accounts.flatMap((entry): StoredGrokAccount[] => {
            if (!entry || typeof entry !== "object") return [];
            const id = "id" in entry ? entry.id : undefined;
            const home = "home" in entry ? entry.home : undefined;
            if (
              typeof id !== "string" ||
              typeof home !== "string" ||
              !id ||
              !path.isAbsolute(home)
            ) {
              return [];
            }
            return [{ id, home }];
          })
        : [];
      if (
        !accounts.some((account) => path.resolve(account.home) === this.#adoptedHome) &&
        (readGrokIdentity(this.#adoptedHome).signedIn || existsSync(this.#adoptedHome))
      ) {
        accounts.unshift({ id: ADOPTED_ID, home: this.#adoptedHome });
      }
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

  #adopt(): GrokAccountFile {
    if (!readGrokIdentity(this.#adoptedHome).signedIn && !existsSync(this.#adoptedHome)) {
      return { version: 1, currentId: null, accounts: [] };
    }
    const file: GrokAccountFile = {
      version: 1,
      currentId: ADOPTED_ID,
      accounts: [{ id: ADOPTED_ID, home: this.#adoptedHome }],
    };
    this.#write(file);
    return file;
  }

  #write(file: GrokAccountFile): void {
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

export function grokDataDirectory(environment: NodeJS.ProcessEnv): string {
  return environment.CODEXHOST_DATA_DIR
    ? path.resolve(environment.CODEXHOST_DATA_DIR)
    : path.join(environment.USERPROFILE ?? environment.HOME ?? homedir(), ".codexhost");
}

export function adoptedGrokHome(environment: NodeJS.ProcessEnv): string {
  return environment.GROK_HOME
    ? path.resolve(environment.GROK_HOME)
    : path.join(environment.USERPROFILE ?? environment.HOME ?? homedir(), ".grok");
}
