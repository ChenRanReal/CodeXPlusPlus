import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import type { HarnessDirectoryAccount } from "@codexhost/harness-adapter";
import { commandInvocation } from "@codexhost/harness-discovery";

import { TRAE_PERSONAL_LOGIN_ARGUMENTS } from "./command.js";

interface StoredTraeAccount {
  readonly id: string;
  readonly home: string;
}

interface TraeAccountFile {
  version: 1;
  currentId: string | null;
  accounts: StoredTraeAccount[];
}

export interface TraeIdentity {
  readonly signedIn: boolean;
  readonly label?: string;
}

/**
 * Each TRAE CLI account owns an isolated `TRAE_HOME` directory.
 * The user's pre-existing `~/.trae` is adopted in place and never deleted on removal.
 */
export class TraeAccountStore {
  readonly #root: string;
  readonly #adoptedHome: string;
  #queue: Promise<void> = Promise.resolve();

  constructor(dataDirectory: string, adoptedHome: string) {
    this.#root = path.join(dataDirectory, "trae-cli-accounts");
    this.#adoptedHome = path.resolve(adoptedHome);
  }

  environment(): Record<string, string> {
    const current = this.currentAccount();
    return current ? { TRAE_HOME: current.home } : {};
  }

  /** Read the selected directory ID and native home from the same store snapshot. */
  currentAccount(): StoredTraeAccount | undefined {
    const file = this.#read();
    return file.accounts.find((account) => account.id === file.currentId);
  }

  /** Snapshot the native homes managed by this account directory. */
  checkinAccounts(): readonly StoredTraeAccount[] {
    return this.#read().accounts;
  }

  currentHome(): string {
    const file = this.#read();
    const current = file.accounts.find((account) => account.id === file.currentId);
    return current ? current.home : this.#adoptedHome;
  }

  signedInCurrent(): boolean {
    const file = this.#read();
    const current = file.accounts.find((account) => account.id === file.currentId);
    if (!current) return readTraeIdentity(this.#adoptedHome).signedIn;
    return readTraeIdentity(current.home).signedIn;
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
      // Reuse an existing unsigned managed slot so repeated clicks do not accumulate ghost entries.
      const reusable = file.accounts.find(
        (account) =>
          path.resolve(account.home) !== this.#adoptedHome &&
          !readTraeIdentity(account.home).signedIn,
      );
      const id = reusable?.id ?? randomBytes(8).toString("hex");
      const home = reusable?.home ?? path.join(this.#root, "homes", id);
      mkdirSync(home, { recursive: true });
      const accounts = reusable ? file.accounts : [...file.accounts, { id, home }];
      const currentId = file.accounts.some((account) => readTraeIdentity(account.home).signedIn)
        ? file.currentId
        : id;
      this.#write({ version: 1, currentId, accounts });

      const env: NodeJS.ProcessEnv = {};
      for (const [key, value] of Object.entries(environment)) {
        if (value !== undefined) env[key] = value;
      }
      env.TRAE_HOME = home;
      const invocation = commandInvocation(executable, [...TRAE_PERSONAL_LOGIN_ARGUMENTS], env);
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
      if (!target) throw new Error("TRAE account was not found");
      if (!readTraeIdentity(target.home).signedIn) {
        throw new Error("TRAE account is not signed in yet");
      }
      this.#write({ ...file, currentId: accountId });
    });
  }

  async remove(accountId: string): Promise<void> {
    await this.#run(() => {
      const file = this.#read();
      const target = file.accounts.find((account) => account.id === accountId);
      if (!target) throw new Error("TRAE account was not found");
      const accounts = file.accounts.filter((account) => account.id !== accountId);
      const currentId =
        file.currentId === accountId
          ? (accounts.find((account) => readTraeIdentity(account.home).signedIn)?.id ??
            accounts[0]?.id ??
            null)
          : file.currentId;
      this.#write({ version: 1, currentId, accounts });
      if (path.resolve(target.home) !== this.#adoptedHome) {
        rmSync(target.home, { recursive: true, force: true });
      }
    });
  }

  #view(file: TraeAccountFile): HarnessDirectoryAccount[] {
    return file.accounts.map((account) => {
      const identity = readTraeIdentity(account.home);
      return {
        id: account.id,
        label: identity.label ?? (identity.signedIn ? "TRAE 账号" : "TRAE 账号（待登录）"),
        signedIn: identity.signedIn,
        current: account.id === file.currentId,
      };
    });
  }

  #read(): TraeAccountFile {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.#file(), "utf8"));
      if (!parsed || typeof parsed !== "object" || !("accounts" in parsed)) {
        throw new Error("Invalid TRAE account store");
      }
      const accounts = Array.isArray(parsed.accounts)
        ? parsed.accounts.flatMap((entry): StoredTraeAccount[] => {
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

  #adopt(): TraeAccountFile {
    const identity = readTraeIdentity(this.#adoptedHome);
    if (!identity.signedIn) return { version: 1, currentId: null, accounts: [] };
    const file: TraeAccountFile = {
      version: 1,
      currentId: "adopted",
      accounts: [{ id: "adopted", home: this.#adoptedHome }],
    };
    this.#write(file);
    return file;
  }

  #write(file: TraeAccountFile): void {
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

export function traeDataDirectory(environment: NodeJS.ProcessEnv): string {
  return environment.CODEXHOST_DATA_DIR
    ? path.resolve(environment.CODEXHOST_DATA_DIR)
    : path.join(environment.USERPROFILE ?? environment.HOME ?? homedir(), ".codexhost");
}

export function adoptedTraeHome(environment: NodeJS.ProcessEnv): string {
  return path.join(environment.USERPROFILE ?? environment.HOME ?? homedir(), ".trae");
}

export function readTraeIdentity(home: string): TraeIdentity {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path.join(home, "cli", "auth.json"), "utf8"));
    const trae = parsed && typeof parsed === "object" && "trae" in parsed ? parsed.trae : undefined;
    if (!trae || typeof trae !== "object") return { signedIn: false };
    const refresh = "refresh_token" in trae ? trae.refresh_token : undefined;
    const access = "access_token" in trae ? trae.access_token : undefined;
    const name = "user_name" in trae ? trae.user_name : undefined;
    const label = typeof name === "string" && name.trim() ? name.trim() : undefined;
    const signedIn =
      (typeof refresh === "string" && refresh.length > 0) ||
      (typeof access === "string" && access.length > 0);
    return {
      signedIn,
      ...(label ? { label } : {}),
    };
  } catch {
    return { signedIn: false };
  }
}
