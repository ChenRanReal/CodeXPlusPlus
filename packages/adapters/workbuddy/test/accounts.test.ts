import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { readWorkBuddyCreditBalance } from "../src/account-credits.js";
import { checkinWorkBuddyAccount } from "../src/account-checkin.js";
import { WorkBuddyAccountStore } from "../src/accounts.js";
import { WorkBuddyAdapter } from "../src/workbuddy-adapter.js";

const tempRoots: string[] = [];

function makeTempRoot(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "codexhost-workbuddy-accounts-"));
  tempRoots.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempRoots.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("WorkBuddyAccountStore", () => {
  it("reads encrypted workbuddy-desktop.info with sibling UID nickname fallback and isolates API Key accounts", async () => {
    const root = makeTempRoot();
    const adopted = path.join(root, ".workbuddy-ai");
    mkdirSync(adopted, { recursive: true });
    const wbAuth = path.join(root, "workbuddy-desktop.info");
    writeFileSync(
      wbAuth,
      JSON.stringify({
        account: {
          uid: "uid-1",
          uin: "330102861778",
          nickname: { $wbEncrypted: 1, envelope: "enc" },
          phoneNumber: { $wbEncrypted: 1, envelope: "enc" },
        },
        auth: { accessToken: { $wbEncrypted: 1 }, domain: "www.codebuddy.cn" },
      }),
      "utf8",
    );
    const cbAuth = path.join(root, "Tencent-Cloud.coding-copilot.info");
    writeFileSync(
      cbAuth,
      JSON.stringify({
        account: { uid: "uid-1", nickname: "alice", phoneNumber: "138****0000" },
      }),
      "utf8",
    );

    const store = new WorkBuddyAccountStore(path.join(root, "data"), adopted, wbAuth, cbAuth);
    expect(await store.list()).toEqual([
      {
        id: "adopted",
        label: "alice",
        detail: "138****0000 · www.codebuddy.cn",
        signedIn: true,
        current: true,
        removable: false,
      },
    ]);

    await store.addApiKey({ label: "WB Key", apiKey: "wb_secret_1234567890" });
    const afterAdd = await store.list();
    expect(afterAdd).toHaveLength(2);
    const added = afterAdd.find((entry) => entry.id !== "adopted")!;
    expect(added.current).toBe(true);
    expect(added.detail).not.toContain("secret_123456");

    const env = store.environment();
    expect(env.CODEBUDDY_API_KEY).toBe("wb_secret_1234567890");
    expect(env.WORKBUDDY_CONFIG_DIR).toBeTruthy();
    expect(existsSync(env.WORKBUDDY_CONFIG_DIR!)).toBe(true);

    await store.remove(added.id);
    expect(existsSync(env.WORKBUDDY_CONFIG_DIR!)).toBe(false);
    expect(store.environment()).toEqual({});
  });

  it("queries the matching personal points pool and skips API Key or unrelated accounts", async () => {
    const root = makeTempRoot();
    const workBuddyAuth = path.join(root, "workbuddy-desktop.info");
    const codeBuddyAuth = path.join(root, "Tencent-Cloud.coding-copilot.info");
    writeFileSync(
      workBuddyAuth,
      JSON.stringify({
        account: { uid: "example-uid", isCurrentOneIdEnterprise: false },
        auth: { accessToken: { encrypted: true }, domain: "www.codebuddy.cn" },
      }),
    );
    const sibling = {
      account: { uid: "example-uid" },
      auth: { accessToken: "example-faux-access", domain: "www.codebuddy.cn" },
    };
    writeFileSync(codeBuddyAuth, JSON.stringify(sibling));
    const store = new WorkBuddyAccountStore(
      root,
      path.join(root, "home"),
      workBuddyAuth,
      codeBuddyAuth,
    );
    const adapter = new WorkBuddyAdapter({ accountStore: store });
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.endsWith("/get-user-resource")) return new Response(null, { status: 503 });
      expect(url).toBe("https://www.codebuddy.cn/billing/meter/get-user-resource-summary");
      expect(init.redirect).toBe("error");
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer example-faux-access");
      return Response.json({ code: 0, data: { TotalCredits: "24.75", Packages: [] } });
    });
    try {
      expect(await adapter.inspectAccount()).toEqual({
        directoryAccountId: "adopted",
        creditBalance: { amount: 24.75 },
      });
      await store.addApiKey({ label: "API Key", apiKey: "example-api-key" });
      expect(await adapter.inspectAccount()).toBeNull();
      await store.select("adopted");

      writeFileSync(
        codeBuddyAuth,
        JSON.stringify({
          ...sibling,
          auth: { ...sibling.auth, domain: "https://example.invalid" },
        }),
      );
      expect(await adapter.inspectAccount()).toBeNull();
      writeFileSync(codeBuddyAuth, JSON.stringify({ ...sibling, account: { uid: "other-uid" } }));
      expect(await adapter.inspectAccount()).toBeNull();
    } finally {
      vi.unstubAllGlobals();
      await adapter.close();
    }
  });

  it("claims the reward for the opted-in native account while an API Key is selected", async () => {
    const root = makeTempRoot();
    const auth = path.join(root, "workbuddy-desktop.info");
    const writeLogin = (uid: string) =>
      writeFileSync(
        auth,
        JSON.stringify({
          account: { uid },
          auth: { accessToken: "example-faux-access", domain: "www.codebuddy.cn" },
        }),
      );
    writeLogin("example-uid");
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-05T02:00:00Z"));
    const store = new WorkBuddyAccountStore(root, path.join(root, "home"), auth, undefined, true);
    const adapter = new WorkBuddyAdapter({ accountStore: store });
    const directory = adapter.accountDirectory!;
    let checkedIn = false;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      expect(init.redirect).toBe("error");
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer example-faux-access");
      switch (url) {
        case "https://www.codebuddy.cn/v2/billing/meter/checkin-activity-status":
          return Response.json({ code: 0, data: { active: true, today_checked_in: checkedIn } });
        case "https://www.codebuddy.cn/v2/billing/meter/daily-checkin":
          if (checkedIn) throw new Error("Duplicate reward claim");
          checkedIn = true;
          return Response.json({ code: 0, data: { credit: "100" } });
        default:
          throw new Error("Unexpected WorkBuddy request");
      }
    });
    try {
      expect(await directory.list()).toMatchObject([
        { id: "adopted", dailyCheckin: { enabled: false } },
      ]);
      expect(checkedIn).toBe(false);

      await store.addApiKey({ apiKey: "example-api-key" });
      const accounts = await directory.list();
      const apiKey = accounts.find((account) => account.id !== "adopted")!;
      expect(apiKey.current).toBe(true);
      expect(apiKey.dailyCheckin).toBeUndefined();
      expect(await directory.setDailyCheckin!(apiKey.id, true)).toMatchObject({ ok: false });
      expect(await directory.setDailyCheckin!("adopted", true)).toMatchObject({
        ok: true,
        value: [
          { dailyCheckin: { enabled: true, today: { status: "claimed", credits: 100 } } },
          {},
        ],
      });

      writeLogin("different-uid");
      expect((await directory.list())[0]?.dailyCheckin).toEqual({ enabled: false });
      writeLogin("example-uid");
      expect(await directory.setDailyCheckin!("adopted", false)).toMatchObject({
        ok: true,
        value: [{ dailyCheckin: { enabled: false } }, {}],
      });
    } finally {
      await adapter.close();
      vi.unstubAllGlobals();
      clock.mockRestore();
    }
  });

  it.each([
    { active: true, today_checked_in: true, expected: "alreadySigned", changesLogin: false },
    { active: false, today_checked_in: false, expected: "ineligible", changesLogin: false },
    { active: true, today_checked_in: undefined, expected: "unavailable", changesLogin: false },
    { active: true, today_checked_in: false, expected: "unavailable", changesLogin: true },
  ])("skips the reward write when a claim is blocked ($expected)", async (test) => {
    let login = {
      accountId: "adopted",
      userId: "example-uid",
      origin: "https://www.codebuddy.cn",
      token: "example-faux-access",
    };
    let claimed = false;
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.endsWith("/daily-checkin")) claimed = true;
      if (test.changesLogin) login = { ...login, userId: "different-uid" };
      return Response.json({
        code: 0,
        data: { active: test.active, today_checked_in: test.today_checked_in },
      });
    });
    try {
      expect(
        await checkinWorkBuddyAccount(
          () => login,
          new AbortController().signal,
          () => true,
        ),
      ).toEqual({ status: test.expected });
      expect(claimed).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("groups all pages of expiry data and uses the current cycle end for monthly credits", async () => {
    const early = "2098-12-10T00:00:00.000Z";
    const cycleEnd = "2098-12-31T15:59:59.000Z";
    let secondPageCredit = "1.5";
    const fetcher: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/get-user-resource-summary")) {
        return Response.json({ code: 0, data: { TotalCredits: "24.75" } });
      }
      expect(url).toBe("https://www.codebuddy.cn/billing/meter/get-user-resource");
      const query = JSON.parse(String(init?.body));
      expect(query).toMatchObject({ PageSize: 100, ProductCode: "p_tcaca" });
      const Accounts =
        query.PageNumber === 1
          ? [
              {
                CapacityType: 4,
                CycleCapacityRemainPrecise: "20",
                CapacityRemain: 500,
                CycleEndTime: "2098-12-31 23:59:59",
                DeductionEndTime: Date.parse("2099-12-01T00:00:00Z"),
              },
              {
                CapacityType: 1,
                CycleCapacityRemainPrecise: "3.25",
                ExpiredTime: Date.parse(early),
              },
              ...Array.from({ length: 98 }, () => ({ CycleCapacityRemain: 0 })),
            ]
          : [{ CapacityType: 1, CycleCapacityRemainPrecise: secondPageCredit, ExpiredTime: early }];
      return Response.json({
        code: 0,
        data: { Response: { Data: { TotalCount: 101, Accounts } } },
      });
    };
    const login = {
      accountId: "adopted",
      userId: "example-uid",
      token: "example-faux-access",
      origin: "https://www.codebuddy.cn",
    };
    const signal = new AbortController().signal;
    expect(await readWorkBuddyCreditBalance(login, signal, fetcher)).toEqual({
      directoryAccountId: "adopted",
      creditBalance: {
        amount: 24.75,
        expirations: [
          { amount: 4.75, expiresAt: early },
          { amount: 20, expiresAt: cycleEnd },
        ],
      },
    });

    secondPageCredit = "2";
    expect(await readWorkBuddyCreditBalance(login, signal, fetcher)).toEqual({
      directoryAccountId: "adopted",
      creditBalance: { amount: 24.75 },
    });
  });
});
