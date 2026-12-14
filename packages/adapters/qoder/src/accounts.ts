import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import type { HarnessDirectoryAccount } from "@codexplus/harness-adapter";
import { commandInvocation } from "@codexplus/harness-discovery";
import type { QoderVariant } from "./qoder-runtime.js";

interface StoredQoderAccount {
  readonly id: string;
  readonly home: string;
}

interface QoderAccountFile {
  version: 1;
  currentId: string | null;
  accounts: StoredQoderAccount[];
}

const ADOPTED_ID = "adopted";

function qoderVariantEnvNames(variant: QoderVariant): {
  readonly configDirEnv: string;
  readonly cliHomeEnv: string;
  readonly tokenEnv: string;
  readonly defaultDirName: string;
  readonly storeDirName: string;
  readonly displayName: string;
} {
  return variant === "cn"
    ? {
        configDirEnv: "QODERCN_CONFIG_DIR",
        cliHomeEnv: "QODERCN_CLI_HOME",
        tokenEnv: "QODERCN_PERSONAL_ACCESS_TOKEN",
        defaultDirName: ".qoder-cn",
        storeDirName: "qoder-cn-accounts",
        displayName: "Qoder CN",
      }
    : {
        configDirEnv: "QODER_CONFIG_DIR",
        cliHomeEnv: "QODER_CLI_HOME",
        tokenEnv: "QODER_PERSONAL_ACCESS_TOKEN",
        defaultDirName: ".qoder",
        storeDirName: "qoder-accounts",
        displayName: "Qoder",
      };
}

export function hasQoderSignedInAuth(home: string): boolean {
  try {
    const userAuthPath = path.join(home, ".auth", "user");
    return existsSync(userAuthPath) && statSync(userAuthPath).size > 0;
  } catch {
    return false;
  }
}

/**
 * Each Qoder / Qoder CN account owns an isolated config directory (`QODER_CONFIG_DIR` / `QODERCN_CONFIG_DIR`).
 * The user's pre-existing `~/.qoder` or `~/.qoder-cn` is adopted in place and never deleted on removal.
 */
export class QoderAccountStore {
  readonly #variant: QoderVariant;
  readonly #root: string;
  readonly #adoptedHome: string;
  #queue: Promise<void> = Promise.resolve();

  constructor(variant: QoderVariant, dataDirectory: string, adoptedHome: string) {
    this.#variant = variant;
    const names = qoderVariantEnvNames(variant);
    this.#root = path.join(dataDirectory, names.storeDirName);
    this.#adoptedHome = path.resolve(adoptedHome);
  }

  environment(): Record<string, string> {
    const file = this.#read();
    const current = file.accounts.find((account) => account.id === file.currentId);
    if (!current || path.resolve(current.home) === this.#adoptedHome) return {};
    const names = qoderVariantEnvNames(this.#variant);
    mkdirSync(current.home, { recursive: true });
    return {
      [names.configDirEnv]: current.home,
      [names.cliHomeEnv]: current.home,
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
        (account) =>
          path.resolve(account.home) !== this.#adoptedHome && !hasQoderSignedInAuth(account.home),
      );
      const id = reusable?.id ?? randomBytes(8).toString("hex");
      const home = reusable?.home ?? path.join(this.#root, "homes", id);
      mkdirSync(home, { recursive: true });
      const accounts = reusable ? file.accounts : [...file.accounts, { id, home }];
      const currentId = file.accounts.some((account) => hasQoderSignedInAuth(account.home))
        ? file.currentId
        : id;
      this.#write({ version: 1, currentId, accounts });

      const names = qoderVariantEnvNames(this.#variant);
      const env: NodeJS.ProcessEnv = {};
      for (const [key, value] of Object.entries(environment)) {
        if (value !== undefined) env[key] = value;
      }
      Reflect.deleteProperty(env, names.tokenEnv);
      env[names.configDirEnv] = home;
      env[names.cliHomeEnv] = home;
      const invocation = commandInvocation(executable, ["--config-dir", home, "login"], env);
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
      if (!target) throw new Error("Qoder account was not found");
      if (!hasQoderSignedInAuth(target.home)) {
        throw new Error("Qoder account is not signed in yet");
      }
      this.#write({ ...file, currentId: accountId });
    });
  }

  async remove(accountId: string): Promise<void> {
    await this.#run(() => {
      const file = this.#read();
      const target = file.accounts.find((account) => account.id === accountId);
      if (!target) throw new Error("Qoder account was not found");
      if (path.resolve(target.home) === this.#adoptedHome) {
        throw new Error("本机账号不可移除，请在原生客户端管理");
      }
      const accounts = file.accounts.filter((account) => account.id !== accountId);
      const currentId =
        file.currentId === accountId
          ? (accounts.find((account) => hasQoderSignedInAuth(account.home))?.id ??
            accounts[0]?.id ??
            null)
          : file.currentId;
      this.#write({ version: 1, currentId, accounts });
      rmSync(target.home, { recursive: true, force: true });
    });
  }

  #view(file: QoderAccountFile): HarnessDirectoryAccount[] {
    const names = qoderVariantEnvNames(this.#variant);
    return file.accounts.map((account) => {
      const signedIn = hasQoderSignedInAuth(account.home);
      const isAdopted = path.resolve(account.home) === this.#adoptedHome;
      return {
        id: account.id,
        label: isAdopted
          ? "本机账号"
          : signedIn
            ? `${names.displayName} 账号`
            : `${names.displayName} 账号（待登录）`,
        signedIn,
        current: account.id === file.currentId,
        removable: !isAdopted,
      };
    });
  }

  #read(): QoderAccountFile {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.#file(), "utf8"));
      if (!parsed || typeof parsed !== "object" || !("accounts" in parsed)) {
        throw new Error("Invalid Qoder account store");
      }
      const accounts = Array.isArray(parsed.accounts)
        ? parsed.accounts.flatMap((entry): StoredQoderAccount[] => {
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
        (hasQoderSignedInAuth(this.#adoptedHome) || existsSync(this.#adoptedHome))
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

  #adopt(): QoderAccountFile {
    if (!hasQoderSignedInAuth(this.#adoptedHome) && !existsSync(this.#adoptedHome)) {
      return { version: 1, currentId: null, accounts: [] };
    }
    const file: QoderAccountFile = {
      version: 1,
      currentId: ADOPTED_ID,
      accounts: [{ id: ADOPTED_ID, home: this.#adoptedHome }],
    };
    this.#write(file);
    return file;
  }

  #write(file: QoderAccountFile): void {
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

export function qoderDataDirectory(environment: NodeJS.ProcessEnv): string {
  return environment.CODEXPLUS_DATA_DIR
    ? path.resolve(environment.CODEXPLUS_DATA_DIR)
    : path.join(environment.USERPROFILE ?? environment.HOME ?? homedir(), ".codexplus");
}

export function adoptedQoderHome(variant: QoderVariant, environment: NodeJS.ProcessEnv): string {
  const names = qoderVariantEnvNames(variant);
  const configured =
    environment[names.configDirEnv]?.trim() || environment[names.cliHomeEnv]?.trim();
  if (configured) return path.resolve(configured);
  return path.join(environment.USERPROFILE ?? environment.HOME ?? homedir(), names.defaultDirName);
}
