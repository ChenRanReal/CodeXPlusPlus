import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TraeAccountStore, TraeAdapter } from "../src/index.js";
import { checkinTraeAccount, registeredTraeCheckinDeviceId } from "../src/account-checkin.js";
import { readTraeEntitlementCredits } from "../src/account-entitlements.js";
import { formatDailyCheckinNotification } from "@codexhost/harness-adapter/daily-checkin";
import { TraeDailyCheckin } from "../src/daily-checkin.js";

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

function makePersonalHome(userId = "user-one"): string {
  const home = makeTempRoot();
  mkdirSync(path.join(home, "cli"));
  writeFileSync(
    path.join(home, "cli", "auth.json"),
    JSON.stringify({
      trae: {
        region: "CN",
        credential_kind: "cloud_ide_jwt",
        login_method: "trae_personal_browser",
        access_token: "example-token",
        user_id: userId,
        personal_device: { device_id: "registered-device", machine_id: "registered-machine" },
      },
    }),
  );
  return home;
}

afterEach(() => {
  for (const dir of tempRoots.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("TraeAccountStore", () => {
  it.each([
    { before: { code: 0, checked_in: true, enable: true }, result: "alreadySigned" },
    { before: { code: 0, checked_in: false, enable: false }, result: "ineligible" },
    { before: { code: 1, checked_in: false, enable: true }, result: "unavailable" },
  ])("only claims when the provider explicitly allows it ($result)", async ({ before, result }) => {
    const requests: string[] = [];
    const fetcher: typeof fetch = async (url) => {
      requests.push(String(url));
      return Response.json(before);
    };
    expect(
      await checkinTraeAccount(
        makePersonalHome(),
        new AbortController().signal,
        () => true,
        fetcher,
      ),
    ).toEqual({ status: result });
    expect(requests.map((url) => new URL(url).pathname.split("/").at(-1))).toEqual(["status"]);
  });

  it.each([
    { confirmed: true, code: 0, expected: { status: "claimed", credits: 100 } },
    { confirmed: false, code: 0, expected: { status: "unconfirmed" } },
    { confirmed: false, code: 9074, expected: { status: "busy" } },
    { confirmed: false, code: 9004, expected: { status: "rejected" } },
  ])(
    "verifies a sent claim and preserves its outcome ($expected.status)",
    async ({ confirmed, code, expected }) => {
      const requests: string[] = [];
      const fetcher: typeof fetch = async (url, init) => {
        expect(new URL(String(url)).origin).toBe("https://api.trae.cn");
        expect(new Headers(init?.headers).get("authorization")).toBe("Cloud-IDE-JWT example-token");
        expect(new Headers(init?.headers).get("x-device-id")).toBe("registered-device");
        expect(new Headers(init?.headers).get("x-machine-id")).toBe("registered-machine");
        const action = new URL(String(url)).pathname.split("/").at(-1)!;
        requests.push(action);
        if (action === "claim") return Response.json({ code, credits: 100 });
        return Response.json({
          code: 0,
          enable: true,
          checked_in: requests.length > 1 && confirmed,
        });
      };
      expect(
        await checkinTraeAccount(
          makePersonalHome(),
          new AbortController().signal,
          () => true,
          fetcher,
          async () => undefined,
        ),
      ).toEqual(expected);
      expect(requests).toEqual(["status", "claim", "status"]);
    },
  );

  it("claims with the device id registered by the Trae CN client", async () => {
    let statusReads = 0;
    const fetcher: typeof fetch = async (url, init) => {
      expect(new Headers(init?.headers).get("x-device-id")).toBe("7482910365472819");
      expect(new Headers(init?.headers).get("x-machine-id")).toBe("registered-machine");
      const action = new URL(String(url)).pathname.split("/").at(-1);
      if (action === "claim") return Response.json({ code: 0, credits: 100 });
      statusReads += 1;
      return Response.json({ code: 0, enable: true, checked_in: statusReads > 1 });
    };
    expect(
      await checkinTraeAccount(
        makePersonalHome(),
        new AbortController().signal,
        () => true,
        fetcher,
        async () => "7482910365472819",
      ),
    ).toEqual({ status: "claimed", credits: 100 });
  });

  it("reads only one Trae CN registered device id", () => {
    expect(
      registeredTraeCheckinDeviceId({
        "iCubeAuthInfo://icube-dc:7482910365472819": {},
        "telemetry.devDeviceId": "not-this",
      }),
    ).toBe("7482910365472819");
    expect(
      registeredTraeCheckinDeviceId({
        "iCubeAuthInfo://icube-dc:1111111111111111": {},
        "iCubeAuthInfo://icube-dc:2222222222222222": {},
      }),
    ).toBeUndefined();
    expect(registeredTraeCheckinDeviceId(null)).toBeUndefined();
  });

  it("keeps TRAE's short crowded-activity reason", async () => {
    const fetcher: typeof fetch = async (url) => {
      const action = new URL(String(url)).pathname.split("/").at(-1);
      if (action === "claim") {
        return Response.json({ code: 9074, message: "当前参与用户太多，请稍后再试" });
      }
      return Response.json({ code: 0, enable: true, checked_in: false });
    };
    expect(
      await checkinTraeAccount(
        makePersonalHome(),
        new AbortController().signal,
        () => true,
        fetcher,
      ),
    ).toEqual({ status: "busy", detail: "当前参与用户太多，请稍后再试" });
  });

  it("updates a busy result after official-client check-in without sending a second claim", async () => {
    const account = { id: "one", home: makePersonalHome() };
    const root = path.join(makeTempRoot(), "checkins");
    const now = Date.parse("2026-12-05T00:00:00Z") - 1;
    const claim = vi.fn(async () => ({ status: "busy" as const }));
    const checkedIn = vi.fn(async () => true);
    const setup = new TraeDailyCheckin(
      root,
      () => [account],
      claim,
      () => now,
      checkedIn,
    );
    let time = now;
    try {
      await setup.setEnabled(account.id, true);
    } finally {
      setup.close();
    }
    const runner = new TraeDailyCheckin(
      root,
      () => [account],
      claim,
      () => time,
      checkedIn,
    );
    try {
      time += 1;
      await runner.runDue();
      expect(runner.state(account.id, "user-one").today).toMatchObject({
        status: "retryScheduled",
      });
      expect((await runner.refreshState(account, "user-one")).today).toEqual({
        status: "alreadySigned",
      });
      await runner.runDue();
      expect(checkedIn).toHaveBeenCalledOnce();
      expect(claim).toHaveBeenCalledOnce();
    } finally {
      runner.close();
    }
  });

  it("claims immediately before 08:00 and does not claim again after success", async () => {
    const account = { id: "one", home: makePersonalHome() };
    const root = path.join(makeTempRoot(), "checkins");
    let time = Date.parse("2026-12-04T23:00:00Z");
    let attempts = 0;
    const notifyManual = vi.fn(async () => undefined);
    const runner = new TraeDailyCheckin(
      root,
      () => [account],
      async () => {
        attempts += 1;
        return { status: "claimed" as const, credits: 100 };
      },
      () => time,
      undefined,
      notifyManual,
    );
    try {
      await runner.runDue();
      expect(attempts).toBe(0);
      expect(await runner.claimNow(account)).toEqual({
        enabled: false,
        today: { status: "claimed", credits: 100 },
      });
      expect(notifyManual).not.toHaveBeenCalled();
      time += 60_000;
      expect(await runner.claimNow(account)).toEqual({
        enabled: false,
        today: { status: "claimed", credits: 100 },
      });
      expect(attempts).toBe(1);
    } finally {
      runner.close();
    }
  });

  it("retries an unreadable status later the same day and recovers a stuck ledger", async () => {
    const account = { id: "one", home: makePersonalHome() };
    const root = path.join(makeTempRoot(), "checkins");
    const hour = 3_600_000;
    const opening = Date.parse("2026-12-05T00:00:00Z");
    let time = opening;
    const attempts: number[] = [];
    const runner = new TraeDailyCheckin(
      root,
      () => [account],
      async () => {
        attempts.push(time);
        return attempts.length === 1
          ? { status: "unavailable" as const }
          : { status: "claimed" as const };
      },
      () => time,
    );
    try {
      await runner.setEnabled(account.id, true);
      expect(attempts).toEqual([opening]);
      expect(runner.state(account.id, "user-one").today).toEqual({
        status: "unavailable",
        nextAttemptAt: new Date(opening + hour).toISOString(),
      });
      time = opening + hour - 1;
      await runner.runDue();
      expect(attempts).toHaveLength(1);
      const ledger = readdirSync(root).find((name) => name.startsWith("daily-"));
      writeFileSync(path.join(root, ledger!, "2026-12-05.json"), '{"status":"unavailable"}\n');
      await runner.runDue();
      expect(attempts).toEqual([opening, time]);
      expect(runner.state(account.id, "user-one").today).toEqual({ status: "claimed" });
    } finally {
      runner.close();
    }
  });

  it.each(["busy", "claimed"] as const)(
    "retains server backoff across Host restarts and stops at %s",
    async (lastStatus) => {
      const account = { id: "one", home: makePersonalHome() };
      const root = path.join(makeTempRoot(), "checkins");
      const hour = 3_600_000;
      const opening = Date.parse("2026-12-05T00:00:00Z");
      let time = opening - 1;
      const attempts: number[] = [];
      const checkin = async () => {
        attempts.push(time);
        return attempts.length === 1
          ? { status: "busy" as const, retryAfter: "5400" }
          : { status: attempts.length === 3 ? lastStatus : ("busy" as const) };
      };
      const create = () =>
        new TraeDailyCheckin(
          root,
          () => [account],
          checkin,
          () => time,
        );
      const first = create();
      const second = create();
      try {
        await first.setEnabled(account.id, true);
        time = opening;
        await Promise.all([first.runDue(), second.runDue()]);
        expect(attempts).toEqual([opening]);
        expect(second.state(account.id, "user-one").today).toEqual({
          status: "retryScheduled",
          nextAttemptAt: new Date(opening + 1.5 * hour).toISOString(),
        });
      } finally {
        first.close();
        second.close();
      }

      const restarted = create();
      const sibling = create();
      try {
        time = opening + hour;
        await Promise.all([restarted.runDue(), sibling.runDue()]);
        expect(attempts).toEqual([opening]);
        time = opening + 1.5 * hour;
        await Promise.all([restarted.runDue(), sibling.runDue()]);
        expect(attempts).toEqual([opening, time]);
        time += 2 * hour;
        await Promise.all([restarted.runDue(), sibling.runDue()]);
        expect(attempts).toEqual([opening, opening + 1.5 * hour, time]);
        expect(restarted.state(account.id, "user-one").today).toEqual({ status: lastStatus });
        time += 3 * hour;
        await restarted.runDue();
        expect(attempts).toHaveLength(3);
      } finally {
        restarted.close();
        sibling.close();
      }
    },
  );

  it("reports an explicit status rate limit before sending a claim", async () => {
    const methods: string[] = [];
    const fetcher: typeof fetch = async (url) => {
      methods.push(new URL(String(url)).pathname.split("/").at(-1)!);
      return new Response(null, { status: 429, headers: { "Retry-After": "7200" } });
    };
    expect(
      await checkinTraeAccount(
        makePersonalHome(),
        new AbortController().signal,
        () => true,
        fetcher,
      ),
    ).toEqual({ status: "busy", retryAfter: "7200" });
    expect(methods).toEqual(["status"]);
  });

  it("honors Retry-After even when it extends into the next China calendar day", async () => {
    const account = { id: "one", home: makePersonalHome() };
    const root = path.join(makeTempRoot(), "checkins");
    let time = Date.parse("2026-12-04T23:59:59Z");
    const attempts: number[] = [];
    const runner = new TraeDailyCheckin(
      root,
      () => [account],
      async () => {
        attempts.push(time);
        return { status: "busy", retryAfter: "43200" };
      },
      () => time,
    );
    try {
      await runner.setEnabled(account.id, true);
      time = Date.parse("2026-12-05T15:00:00Z");
      await runner.runDue();
      expect(runner.state(account.id, "user-one").today).toEqual({ status: "busy" });
      time = Date.parse("2026-12-06T00:00:00Z");
      await runner.runDue();
      expect(attempts).toHaveLength(1);
      time = Date.parse("2026-12-06T03:00:00Z");
      await runner.runDue();
      expect(attempts).toHaveLength(2);
    } finally {
      runner.close();
    }
  });

  it("runs only opted-in accounts once per China day across Host instances", async () => {
    const accounts = [
      { id: "one", home: makePersonalHome() },
      { id: "two", home: makePersonalHome("user-two") },
    ];
    const stateRoot = path.join(makeTempRoot(), "checkins");
    let now = Date.parse("2026-12-05T00:00:00Z") - 1;
    const claims: string[] = [];
    const checkin = async (
      home: string,
      _signal: AbortSignal,
      mayClaim: (id: string) => boolean,
    ) => {
      if (mayClaim(home === accounts[0]!.home ? "user-one" : "user-two")) claims.push(home);
      return { status: "claimed" as const };
    };
    const notifyFirst = vi.fn(async () => undefined);
    const notifySecond = vi.fn(async () => undefined);
    const first = new TraeDailyCheckin(
      stateRoot,
      () => accounts,
      checkin,
      () => now,
      undefined,
      notifyFirst,
    );
    const second = new TraeDailyCheckin(
      stateRoot,
      () => accounts,
      checkin,
      () => now,
      undefined,
      notifySecond,
    );
    try {
      expect(await first.setEnabled("one", true)).toBe(true);
      await first.runDue();
      expect(claims).toEqual([]);
      now += 1;
      await Promise.all([first.runDue(), second.runDue()]);
      expect(claims).toEqual([accounts[0]!.home]);
      expect(notifyFirst.mock.calls.length + notifySecond.mock.calls.length).toBe(1);
      expect(second.state("one", "user-one")).toEqual({
        enabled: true,
        today: { status: "claimed" },
      });
      expect(second.state("one", "different-user")).toEqual({ enabled: false });
      await second.runDue();
      expect(claims).toHaveLength(1);
      expect(notifyFirst.mock.calls.length + notifySecond.mock.calls.length).toBe(1);
      expect(
        formatDailyCheckinNotification({
          harnessName: "TRAE",
          result: { status: "claimed", credits: 100 },
          locale: "zh-TW",
        }),
      ).toEqual({
        title: "每日自動簽到",
        body: "TRAE 今日已簽到，領取 100 積分",
      });
      expect(
        formatDailyCheckinNotification({
          harnessName: "WorkBuddy",
          result: { status: "alreadySigned" },
          locale: "zh-CN",
        }),
      ).toEqual({
        title: "每日自动签到",
        body: "WorkBuddy 今日已签到",
      });
      expect(
        formatDailyCheckinNotification({
          harnessName: "TRAE",
          result: { status: "busy" },
          locale: "en-US",
        }),
      ).toBeNull();
      expect(await second.setEnabled("one", false)).toBe(true);
      now += 86_400_000;
      await first.runDue();
      expect(claims).toHaveLength(1);
    } finally {
      first.close();
      second.close();
    }
  });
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
