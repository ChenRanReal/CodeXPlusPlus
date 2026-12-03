import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { TraeAccountStore, TraeAdapter } from "../src/index.js";
import { readTraeEntitlementCredits } from "../src/account-entitlements.js";

const tempRoots: string[] = [];

function makeTempRoot(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "codexhost-trae-accounts-"));
  tempRoots.push(dir);
  return dir;
}

function writeSignedHome(home: string, name: string): void {
  mkdirSync(path.join(home, "cli"), { recursive: true });
  writeFileSync(
    path.join(home, "cli", "auth.json"),
    JSON.stringify({ trae: { user_name: name, refresh_token: "present" } }),
    "utf8",
  );
}

afterEach(() => {
  for (const dir of tempRoots.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("TraeAccountStore", () => {
  it("adopts ~/.trae, isolates new homes, reuses pending login slots, and preserves adopted home on remove", async () => {
    const root = makeTempRoot();
    const adopted = path.join(root, ".trae");
    writeSignedHome(adopted, "main-user");

    const store = new TraeAccountStore(path.join(root, "data"), adopted);
    expect(await store.list()).toEqual([
      { id: "adopted", label: "main-user", signedIn: true, current: true },
    ]);
    expect(store.environment()).toEqual({ TRAE_HOME: adopted });

    const launchedHomes: string[] = [];
    const fakeLaunch = ((
      _cmd: string,
      _args: readonly string[],
      options?: { env?: NodeJS.ProcessEnv },
    ) => {
      if (options?.env?.TRAE_HOME) launchedHomes.push(options.env.TRAE_HOME);
      return { unref() {} };
    }) as never;

    await store.beginLogin("traecli", {}, fakeLaunch);
    await store.beginLogin("traecli", {}, fakeLaunch);

    const listedAfterAdd = await store.list();
    expect(listedAfterAdd).toHaveLength(2);
    expect(launchedHomes).toHaveLength(2);
    expect(launchedHomes[0]).toBe(launchedHomes[1]);

    const added = listedAfterAdd.find((entry) => entry.id !== "adopted")!;
    expect(added.signedIn).toBe(false);
    expect(added.current).toBe(false);
    await expect(store.select(added.id)).rejects.toThrow(/not signed in/i);

    writeSignedHome(launchedHomes[0]!, "second-user");
    await store.select(added.id);
    expect(await store.list()).toEqual([
      { id: "adopted", label: "main-user", signedIn: true, current: false },
      { id: added.id, label: "second-user", signedIn: true, current: true },
    ]);
    expect(store.environment()).toEqual({ TRAE_HOME: launchedHomes[0] });

    await store.remove(added.id);
    expect(existsSync(launchedHomes[0]!)).toBe(false);
    expect(await store.list()).toEqual([
      { id: "adopted", label: "main-user", signedIn: true, current: true },
    ]);

    await store.remove("adopted");
    expect(await store.list()).toEqual([]);
    expect(existsSync(path.join(adopted, "cli", "auth.json"))).toBe(true);
  });

  it("injects the active account TRAE_HOME into adapter inspect and transport environment", async () => {
    const root = makeTempRoot();
    const adopted = path.join(root, ".trae");
    writeSignedHome(adopted, "alice");
    const store = new TraeAccountStore(path.join(root, "data"), adopted);

    let inspectedEnv: NodeJS.ProcessEnv | undefined;
    const subject = new TraeAdapter(
      { accountStore: store },
      {
        resolveExecutable: () => "traecli",
        version: async () => "0.218.0",
        signedIn: async (_cmd, env) => {
          inspectedEnv = env;
          return true;
        },
      },
    );

    const inspection = await subject.inspect({ purpose: "availability" });
    expect(inspection.status).toBe("ready");
    expect(inspectedEnv?.TRAE_HOME).toBe(adopted);
    expect(await subject.accountDirectory?.list()).toEqual([
      { id: "adopted", label: "alice", signedIn: true, current: true },
    ]);
  });

  it("queries personal credits from the selected native home without opening a session", async () => {
    const root = makeTempRoot();
    const adopted = path.join(root, ".trae");
    writeSignedHome(adopted, "first");
    const store = new TraeAccountStore(path.join(root, "data"), adopted);
    const cli = path.join(root, "account-probe.mjs");
    writeFileSync(
      cli,
      `#!/usr/bin/env node
import { basename } from "node:path";
import { createInterface } from "node:readline";
if (process.argv.slice(2).join(" ") !== "app-server --listen stdio://") process.exit(1);
let initialized = false;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method } = JSON.parse(line);
  if (method === "initialize") {
    console.log(JSON.stringify({ id, result: {} }));
  } else if (method === "initialized") {
    initialized = true;
  } else if (method === "account/rateLimits/read" && initialized) {
    const home = basename(process.env.TRAE_HOME);
    const limitId = home === ".trae" || home === "second" ? "trae_personal" : "enterprise";
    const balance = home === ".trae" ? "1234.56" : "0";
    const rateLimits = { limitId, credits: { balance, unlimited: false } };
    console.log(JSON.stringify({ id, result: { rateLimits, rateLimitsByLimitId: { [limitId]: rateLimits } } }));
  } else {
    process.exit(1);
  }
}
`,
      { mode: 0o755 },
    );
    const command = process.platform === "win32" ? path.join(root, "traecli.cmd") : cli;
    if (process.platform === "win32") {
      writeFileSync(command, `@echo off\r\n"${process.execPath}" "${cli}" %*\r\n`);
    }
    const data = path.join(root, "data", "trae-cli-accounts");
    const accounts = [".trae", "second", "enterprise"].map((id) => ({
      id,
      home: path.join(root, id),
    }));
    for (const account of accounts.slice(1)) writeSignedHome(account.home, account.id);
    mkdirSync(data, { recursive: true });
    writeFileSync(
      path.join(data, "accounts.json"),
      JSON.stringify({ version: 1, currentId: ".trae", accounts }),
    );
    const subject = new TraeAdapter({ command, accountStore: store });
    const expiryDetailsUrl = "https://www.trae.cn/dashboard#usage";

    try {
      expect(await subject.inspectAccount()).toEqual({
        directoryAccountId: ".trae",
        creditBalance: { amount: 1234.56, expiryDetailsUrl },
      });
      expect((await subject.accountDirectory?.select("second"))?.ok).toBe(true);
      expect(await subject.inspectAccount()).toEqual({
        directoryAccountId: "second",
        creditBalance: { amount: 0, expiryDetailsUrl },
      });
      expect((await subject.accountDirectory?.select("enterprise"))?.ok).toBe(true);
      expect(await subject.inspectAccount()).toBeNull();
    } finally {
      await subject.close();
    }
  });

  it("groups confirmed TRAE credit expirations without treating an inconsistent pack list as complete", async () => {
    const root = makeTempRoot();
    mkdirSync(path.join(root, "cli"));
    writeFileSync(
      path.join(root, "cli", "auth.json"),
      JSON.stringify({
        trae: {
          region: "CN",
          credential_kind: "cloud_ide_jwt",
          login_method: "trae_personal_browser",
          access_token: "example-faux-access",
        },
      }),
      "utf8",
    );
    const now = Math.floor(Date.now() / 1_000);
    const soon = now + 86_400;
    const later = soon + 86_400;
    const pack = (limit: number, expire_time: number, used?: number) => ({
      entitlement_base_info: { available_endpoint: 0, quota: { credits_limit: limit } },
      expire_time,
      usage: used === undefined ? {} : { credits_amount: used },
    });
    const data = {
      is_credits_billing: true,
      total_balance: 57.5,
      usage_summary: { total_amount: 82.5, consumed_amount: 25 },
      balance_summary: [{ source: 1, total_balance: 57.5 }],
      user_entitlement_pack_list: [
        pack(10, later),
        pack(50, soon, 20),
        pack(22.5, soon, 5),
        pack(500, now - 100),
      ],
    };
    const signal = new AbortController().signal;
    const fetcher = async () => Response.json({ data });
    const balance = await readTraeEntitlementCredits(root, signal, fetcher);
    expect(balance).toMatchObject({
      amount: 57.5,
      expirations: [
        { amount: 47.5, expiresAt: new Date(soon * 1_000).toISOString() },
        { amount: 10, expiresAt: new Date(later * 1_000).toISOString() },
      ],
    });

    data.user_entitlement_pack_list.pop();
    data.user_entitlement_pack_list.shift();
    expect(await readTraeEntitlementCredits(root, signal, fetcher)).toEqual({
      amount: 57.5,
      expiryDetailsUrl: "https://www.trae.cn/dashboard#usage",
    });
  });

  it("wraps .cmd executables via cmd.exe on Windows to avoid spawn EINVAL", async () => {
    if (process.platform !== "win32") return;
    const root = makeTempRoot();
    const store = new TraeAccountStore(path.join(root, "data"), path.join(root, ".trae"));
    let launchedCommand = "";
    let launchedArgs: readonly string[] = [];
    let verbatim: boolean | undefined;
    const fakeLaunch = ((
      cmd: string,
      args: readonly string[],
      options?: { windowsVerbatimArguments?: boolean },
    ) => {
      launchedCommand = cmd;
      launchedArgs = args;
      verbatim = options?.windowsVerbatimArguments;
      return { on() {}, unref() {} };
    }) as never;

    await store.beginLogin("C:\\Users\\demo\\TraeCLI\\bin\\traecli.cmd", {}, fakeLaunch);
    expect(launchedCommand.toLowerCase()).toContain("cmd.exe");
    expect(launchedArgs.join(" ")).toContain("traecli.cmd");
    expect(verbatim).toBe(true);
  });
});
