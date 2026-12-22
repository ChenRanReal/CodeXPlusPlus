// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  harnessIdSchema,
  type HarnessAccountDirectoryListResult,
  type HarnessAccountInspectResult,
  type HarnessAccountListResult,
} from "@codexplus/shared-contracts";

import { createAccountsSettingsPage } from "../../src/settings/accounts-page.js";
import {
  checkinDirectoryStale,
  visibleDailyCheckinToday,
} from "../../src/settings/external-agent-accounts.js";
import { createHarnessAccounts } from "../../src/settings/harness-accounts.js";
import { rendererSettingsMessages } from "../../src/settings/localization.js";

describe("daily check-in cache", () => {
  const claimed = { status: "claimed" as const, credits: 100 };
  const midnight = Date.parse("2026-12-15T16:00:00.000Z");

  it("drops yesterday's signed result after Beijing midnight and reloads a finished cache", () => {
    expect(checkinDirectoryStale(midnight - 1_000, midnight + 1_000)).toBe(true);
    expect(visibleDailyCheckinToday(claimed, midnight - 1_000, midnight + 1_000)).toBeUndefined();
    expect(checkinDirectoryStale(midnight + 1_000, midnight + 10_000)).toBe(false);
    expect(visibleDailyCheckinToday(claimed, midnight + 1_000, midnight + 10_000)).toEqual(claimed);
    expect(checkinDirectoryStale(midnight + 1_000, midnight + 31_000)).toBe(true);
    expect(checkinDirectoryStale(0, midnight)).toBe(true);
  });
});

function makeDirectoryResult(
  overrides?: Partial<HarnessAccountDirectoryListResult>,
): HarnessAccountDirectoryListResult {
  return {
    groups: [
      {
        harnessId: harnessIdSchema.parse("antigravity"),
        harnessName: "Antigravity CLI",
        addMode: "login",
        accounts: [
          { id: "adopted", label: "alice@example.com", signedIn: true, current: true },
          { id: "acct-2", label: "bob@example.com", signedIn: true, current: false },
        ],
      },
      {
        harnessId: harnessIdSchema.parse("trae-cli"),
        harnessName: "TRAE CLI",
        addMode: "login",
        accounts: [
          {
            id: "adopted",
            label: "alice@example.com",
            signedIn: true,
            current: true,
            dailyCheckin: { enabled: false },
          },
        ],
      },
      {
        harnessId: harnessIdSchema.parse("codebuddy"),
        harnessName: "CodeBuddy",
        addMode: "apiKey",
        accounts: [
          {
            id: "adopted",
            label: "本机账号",
            detail: "本地 CodeBuddy 登录",
            signedIn: true,
            current: true,
            removable: false,
          },
        ],
      },
    ],
    ...overrides,
  };
}

function makeHarnessAccountsResult(): HarnessAccountListResult {
  const now = Date.now();
  return {
    accounts: [
      {
        harnessId: harnessIdSchema.parse("antigravity"),
        harnessName: "Antigravity CLI",
        email: "alice@example.com",
        credits: {
          usedPercent: 47,
          periodType: "five_hour",
          resetsAt: "2026-12-03T19:12:00.000Z",
        },
      },
      {
        harnessId: harnessIdSchema.parse("qoder"),
        harnessName: "Qoder CN",
        plan: "Free",
        credits: {
          usedPercent: 0,
          periodType: "monthly",
          used: 0,
          limit: 0,
          unit: "credits",
          label: "Plan credits",
        },
      },
      {
        harnessId: harnessIdSchema.parse("trae-cli"),
        harnessName: "TRAE CLI",
        directoryAccountId: "adopted",
        creditBalance: {
          amount: 12.5,
          expiryDetailsUrl: "https://www.trae.cn/dashboard#usage",
          expirations: [
            { amount: 3.5, expiresAt: new Date(now + 86_400_000).toISOString() },
            { amount: 9, expiresAt: new Date(now + 172_800_000).toISOString() },
          ],
        },
      },
    ],
  };
}

describe("Accounts page unified account & quota view", () => {
  it("refreshes the selected profile's credits when a previous query is still in flight", async () => {
    const harnessId = harnessIdSchema.parse("trae-cli");
    const harnessName = "TRAE CLI";
    const previous = Promise.withResolvers<HarnessAccountInspectResult>();
    const started = Promise.withResolvers<void>();
    const accountResult = (directoryAccountId: string, amount: number) => ({
      harnessId,
      harnessName,
      account: { directoryAccountId, creditBalance: { amount } },
    });
    const controller = new AbortController();
    const state = createHarnessAccounts(
      controller.signal,
      () => ({
        listHarnessAccountSources: async () => ({ sources: [{ harnessId, harnessName }] }),
        inspectHarnessAccount: async ({ refresh }) => {
          if (refresh) return accountResult("new-profile", 0);
          started.resolve();
          return previous.promise;
        },
      }),
      () => undefined,
    );

    try {
      const initial = state.refresh();
      await started.promise;
      void state.refresh(true);
      previous.resolve(accountResult("old-profile", 123));
      await initial;
      await vi.waitFor(() =>
        expect(state.accounts).toMatchObject([
          { directoryAccountId: "new-profile", creditBalance: { amount: 0 } },
        ]),
      );
    } finally {
      controller.abort();
    }
  });

  it("merges multi-account agents and quota snapshots into one deduplicated grouped list", async () => {
    document.body.innerHTML = "<div id='root'></div>";
    const root = document.getElementById("root")!;
    const messages = rendererSettingsMessages("zh-CN");

    const listHarnessAccountDirectory = vi.fn(async () => makeDirectoryResult());
    const listHarnessAccounts = vi.fn(async () => makeHarnessAccountsResult());
    const addHarnessDirectoryAccount = vi.fn(
      async (input: {
        harnessId: string;
        accountId?: string | undefined;
        apiKey?: string | undefined;
        label?: string | undefined;
      }) => {
        if (input.harnessId === "trae-cli") {
          throw new Error("TRAE CLI is not installed");
        }
        return makeDirectoryResult({
          groups: [
            makeDirectoryResult().groups[0]!,
            makeDirectoryResult().groups[1]!,
            {
              harnessId: harnessIdSchema.parse("codebuddy"),
              harnessName: "CodeBuddy",
              addMode: "apiKey",
              accounts: [
                ...makeDirectoryResult().groups[2]!.accounts,
                {
                  id: "key-1",
                  label: input.label ?? "Team Key",
                  detail: "API Key · cb_t…9999",
                  signedIn: true,
                  current: true,
                  removable: true,
                },
              ],
            },
          ],
        });
      },
    );
    const selectHarnessDirectoryAccount = vi.fn(async () => makeDirectoryResult());
    const removeHarnessDirectoryAccount = vi.fn(async () => makeDirectoryResult());
    const setHarnessDailyCheckin = vi.fn(async () => {
      const result = makeDirectoryResult();
      const group = result.groups.find(({ harnessId }) => harnessId === "trae-cli")!;
      group.accounts[0]!.dailyCheckin = {
        enabled: true,
        today: { status: "claimed", credits: 100 },
      };
      return result;
    });

    const client = {
      listCodexAccounts: vi.fn(async () => ({
        version: 2 as const,
        phase: "ready" as const,
        revision: 1,
        accounts: [
          {
            accountId: "codex-1",
            label: "Codex",
            email: "alice@example.com",
            planType: "plus" as const,
          },
        ],
        currentAccountId: "codex-1",
      })),
      listHarnessAccounts,
      listHarnessAccountDirectory,
      addHarnessDirectoryAccount,
      selectHarnessDirectoryAccount,
      removeHarnessDirectoryAccount,
      setHarnessDailyCheckin,
    };

    const controller = new AbortController();
    const page = createAccountsSettingsPage(messages, () => client);
    page.mount({
      content: root,
      signal: controller.signal,
      runLatest: (op, handlers) => op(controller.signal).then(handlers.success, handlers.failure),
    });

    await new Promise((resolve) => setTimeout(resolve, 20));

    // Antigravity appears ONCE (merged directory + quota), not duplicated in a second table.
    const antigravityGroups = root.querySelectorAll(
      '.settings-agent-accounts__group-wrap[data-harness-id="antigravity"]',
    );
    expect(antigravityGroups).toHaveLength(1);
    // Quota meter is rendered inside alice@example.com's row, not bob@example.com's row.
    const aliceRow = root.querySelector('[data-account-id="antigravity:adopted"]')!;
    const bobRow = root.querySelector('[data-account-id="antigravity:acct-2"]')!;
    expect(aliceRow.querySelector(".settings-account-usage__meter")).not.toBeNull();
    expect(aliceRow.textContent).toContain("53%");
    expect(bobRow.querySelector(".settings-account-usage__meter")).toBeNull();

    // Qoder CN (read-only quota harness) appears as a unified group in the exact same list.
    const qoderGroup = root.querySelector(
      '.settings-agent-accounts__group-wrap[data-harness-id="qoder"]',
    );
    expect(qoderGroup).not.toBeNull();
    expect(qoderGroup!.textContent).toContain("Qoder CN");
    expect(qoderGroup!.textContent).toContain("Free");
    expect(qoderGroup!.textContent).toContain("Plan credits");

    const traeRow = root.querySelector('[data-account-id="trae-cli:adopted"]')!;
    expect(traeRow.textContent).toContain(
      messages.accountCreditBalanceRemaining.replace("{amount}", "12.5"),
    );
    expect(traeRow.querySelector("a.settings-account-balance__expiry-link")).toBeNull();
    const expirations = traeRow.querySelector("details.settings-account-credit-expirations");
    expect(expirations?.querySelector("summary time")?.textContent).toContain("3.5");
    expect(expirations?.querySelector("li time")?.textContent).toContain("9");
    const checkinControl = '.settings-agent-accounts__checkin input[type="checkbox"]';
    const checkinToggle = traeRow.querySelector<HTMLInputElement>(checkinControl)!;
    expect(checkinToggle.checked).toBe(false);
    checkinToggle.click();
    await vi.waitFor(() =>
      expect(root.textContent).toContain(
        messages.accountDailyCheckinReward.replace("{amount}", "100"),
      ),
    );
    expect(setHarnessDailyCheckin).toHaveBeenCalledWith({
      harnessId: "trae-cli",
      accountId: "adopted",
      enabled: true,
    });
    expect(root.querySelector<HTMLInputElement>(checkinControl)?.checked).toBe(true);

    // Total count is deduplicated: Codex (1) + Antigravity (2) + CodeBuddy (1) + Qoder (1) + TRAE (1) = 6.
    const countValue = root.querySelector(".settings-account-count > :last-child")!.textContent;
    expect(countValue).toBe("6");

    // Privacy toggle masks emails across Codex and external agents.
    const privacyBtn = root.querySelector<HTMLButtonElement>(".settings-account-privacy-toggle")!;
    privacyBtn.click();
    expect(root.textContent).toContain("al****ce@example.com");

    // Clicking toolbar refresh refreshes external agent account directory and harness quotas.
    const refreshBtn = root.querySelector<HTMLButtonElement>(
      `button[aria-label="${messages.accountCreditsRefresh}"]`,
    )!;
    refreshBtn.click();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(listHarnessAccountDirectory).toHaveBeenCalledTimes(2);
    expect(listHarnessAccounts).toHaveBeenCalledTimes(2);

    // Selecting another account triggers a live quota refresh for harness accounts.
    const selectBobBtn = bobRow.querySelector<HTMLButtonElement>('[data-account-action="select"]')!;
    selectBobBtn.click();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(selectHarnessDirectoryAccount).toHaveBeenCalledWith({
      harnessId: "antigravity",
      accountId: "acct-2",
    });
    expect(listHarnessAccounts).toHaveBeenCalledTimes(3);

    // Failed add surfaces error message instead of falsely showing "sign-in window opened".
    const traeAddBtn = root.querySelector<HTMLButtonElement>(
      '[data-harness-id="trae-cli"] [data-account-action="add"]',
    )!;
    traeAddBtn.click();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(root.textContent).toContain("TRAE CLI is not installed");
    expect(root.textContent).not.toContain(messages.externalAgentAccountPending);

    // API Key mode opens inline form and submits label + apiKey.
    const cbAddBtn = root.querySelector<HTMLButtonElement>(
      '[data-harness-id="codebuddy"] [data-account-action="add"]',
    )!;
    cbAddBtn.click();
    const inputs = root.querySelectorAll<HTMLInputElement>(".settings-agent-accounts__input");
    expect(inputs).toHaveLength(2);
    inputs[0]!.value = "Team Key";
    inputs[0]!.dispatchEvent(new Event("input"));
    inputs[1]!.value = "cb_test_123456789999";
    inputs[1]!.dispatchEvent(new Event("input"));
    const form = root.querySelector<HTMLFormElement>(".settings-agent-accounts__api-form")!;
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(addHarnessDirectoryAccount).toHaveBeenCalledWith({
      harnessId: "codebuddy",
      label: "Team Key",
      apiKey: "cb_test_123456789999",
    });
    expect(root.textContent).toContain("Team Key");

    controller.abort();
  });
});
