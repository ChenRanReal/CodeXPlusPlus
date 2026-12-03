// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { harnessIdSchema } from "@codexhost/shared-contracts";

import { installRendererRailQuota, RAIL_QUOTA_ATTRIBUTE } from "../../src/settings/rail-quota.js";
import {
  RAIL_QUOTA_STORAGE_KEY,
  readPersistedRailQuotaState,
} from "../../src/settings/rail-quota-store.js";
import {
  createHarnessAccounts,
  publishHarnessAccountResult,
} from "../../src/settings/harness-accounts.js";

function setupRailDom(): { rail: HTMLElement; footer: HTMLElement; codexRing: HTMLElement } {
  document.body.innerHTML = `
    <nav data-app-navigation-rail="true">
      <div class="rail-destinations">
        <button data-sidebar-destination="home">Home</button>
      </div>
      <div class="rail-footer">
        <button class="codex-native-ring">Ring</button>
        <button class="user-avatar">Avatar</button>
      </div>
    </nav>
  `;
  const rail = document.querySelector<HTMLElement>("nav[data-app-navigation-rail]")!;
  const footer = document.querySelector<HTMLElement>(".rail-footer")!;
  const codexRing = document.querySelector<HTMLElement>(".codex-native-ring")!;
  rail.getBoundingClientRect = () => ({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    bottom: 800,
    right: 52,
    width: 52,
    height: 800,
    toJSON() {},
  });
  return { rail, footer, codexRing };
}

describe("Left rail Harness quota widget", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("mounts per-Harness quota rings above Codex's footer ring and opens a multi-account popover", async () => {
    const { footer, codexRing } = setupRailDom();
    const onOpenAccounts = vi.fn();
    const listHarnessAccounts = vi.fn(async () => ({
      accounts: [
        {
          harnessId: harnessIdSchema.parse("antigravity"),
          harnessName: "Antigravity CLI",
          email: "first@gmail.com",
          credits: {
            usedPercent: 61,
            periodType: "five_hour" as const,
            scope: { id: "gemini", label: "Gemini 模型" },
            resetsAt: "2026-12-03T19:12:00.000Z",
          },
        },
        {
          harnessId: harnessIdSchema.parse("antigravity"),
          harnessName: "Antigravity CLI",
          email: "second@gmail.com",
          credits: {
            usedPercent: 10,
            periodType: "five_hour" as const,
            scope: { id: "gemini", label: "Gemini 模型" },
          },
        },
        {
          harnessId: harnessIdSchema.parse("qoder-cn"),
          harnessName: "Qoder CN",
          email: "first@gmail.com",
          plan: "personal_standard",
          credits: {
            usedPercent: 0,
            periodType: "unknown" as const,
            label: "Plan credits",
            used: 0,
            limit: 0,
            unit: "credits",
            productUsage: [
              {
                product: "Add-on credits",
                usagePercent: 0,
                used: 0,
                limit: 400,
                unit: "credits",
              },
            ],
          },
        },
      ],
    }));

    const control = installRendererRailQuota({
      ownerWindow: window,
      locale: "zh-CN",
      getAccountClient: () => ({
        listCodexAccounts: vi.fn(async () => ({
          phase: "ready" as const,
          revision: 1,
          accounts: [
            {
              accountId: "codex-1",
              email: "codex-user@example.com",
              planType: "plus",
              authMode: "chatgpt" as const,
              isCurrent: true,
              isActive: true,
              hasStoredCredentials: true,
              updatedAt: "2026-12-03T18:00:00.000Z",
            },
          ],
          currentAccountId: "codex-1",
        })),
        inspectCodexAccountUsage: vi.fn(async () => ({
          accountId: "codex-1",
          accountCredits: {
            usedPercent: 25,
            periodType: "five_hour" as const,
            resetsAt: "2026-12-03T21:00:00.000Z",
          },
        })),
        listHarnessAccounts,
      }),
      onOpenAccounts,
    });

    await new Promise((resolve) => setTimeout(resolve, 25));

    const container = footer.querySelector(`[${RAIL_QUOTA_ATTRIBUTE}]`)!;
    expect(container).not.toBeNull();
    // Placed right before Codex's native ring inside the footer.
    expect(container.nextElementSibling).toBe(codexRing);

    const buttons = container.querySelectorAll<HTMLButtonElement>(
      "button[data-rail-quota-harness]",
    );
    expect(buttons).toHaveLength(2);
    expect(buttons[0]!.dataset.railQuotaHarness).toBe("antigravity");
    expect(buttons[0]!.title).toContain("39%");
    // Multi-account count badge shown for Antigravity (2 accounts).
    expect(buttons[0]!.textContent).toContain("2");

    // Qoder CN skips 0/0 Plan credits cap and reports 100% from 400/400 Add-on credits.
    expect(buttons[1]!.dataset.railQuotaHarness).toBe("qoder-cn");
    expect(buttons[1]!.title).toContain("100%");

    // Clicking Antigravity ring opens popover showing ONLY Antigravity's accounts (not Codex or Qoder CN).
    buttons[0]!.click();
    const popover = document.querySelector<HTMLElement>("[data-codexhost-rail-quota-popover]")!;
    expect(popover).not.toBeNull();
    expect(popover.textContent).toContain("Antigravity CLI");
    expect(popover.textContent).toContain("first@gmail.com");
    expect(popover.textContent).toContain("second@gmail.com");
    expect(popover.textContent).toContain("39%");
    expect(popover.textContent).toContain("90%");
    expect(popover.textContent).not.toContain("codex-user@example.com");
    expect(popover.textContent).not.toContain("Qoder CN");

    // Clicking Qoder CN ring switches the popover to Qoder CN's own quota only (skipping 0/0 Plan credits).
    buttons[1]!.click();
    expect(popover.textContent).toContain("Qoder CN");
    expect(popover.textContent).toContain("Add-on credits");
    expect(popover.textContent).toContain("400 / 400 credits");
    expect(popover.textContent).not.toContain("second@gmail.com");
    expect(popover.textContent).not.toContain("codex-user@example.com");

    const manageBtn = [...popover.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("管理账号"),
    )!;
    manageBtn.click();
    expect(onOpenAccounts).toHaveBeenCalledOnce();
    expect(document.querySelector("[data-codexhost-rail-quota-popover]")).toBeNull();

    control.dispose();
    expect(footer.querySelector(`[${RAIL_QUOTA_ATTRIBUTE}]`)).toBeNull();
  });

  it("shows the next unexpired credit batch in a Harness quota popover", async () => {
    const { footer } = setupRailDom();
    const now = Date.now();
    const next = new Date(now + 3_600_000).toISOString();
    const control = installRendererRailQuota({
      ownerWindow: window,
      locale: "en-US",
      getAccountClient: () => ({
        listHarnessAccounts: async () => ({
          accounts: [
            {
              harnessId: harnessIdSchema.parse("workbuddy"),
              harnessName: "WorkBuddy",
              creditBalance: {
                amount: 145.5,
                expirations: [
                  { amount: 20, expiresAt: new Date(now - 3_600_000).toISOString() },
                  { amount: 45.5, expiresAt: next },
                  { amount: 100, expiresAt: new Date(now + 86_400_000).toISOString() },
                ],
              },
            },
          ],
        }),
      }),
      onOpenAccounts: () => undefined,
    });

    try {
      const selector = 'button[data-rail-quota-harness="workbuddy"]';
      await vi.waitFor(() => expect(footer.querySelector(selector)).not.toBeNull());
      footer.querySelector<HTMLButtonElement>(selector)!.click();
      const popover = document.querySelector("[data-codexhost-rail-quota-popover]")!;
      const expirations = popover.querySelectorAll("time");
      expect(popover.textContent).toContain("145.5");
      expect(expirations).toHaveLength(1);
      expect(expirations[0]!.dateTime).toBe(next);
      expect(expirations[0]!.textContent).toContain("45.5 credits expire");
    } finally {
      control.dispose();
    }
  });

  it("syncs newly loaded Harness quotas from Settings or Composer into the left rail immediately", async () => {
    const { footer } = setupRailDom();
    const sharedClient = {
      listCodexAccounts: vi.fn(async () => ({
        phase: "ready" as const,
        revision: 1,
        accounts: [],
        currentAccountId: null,
      })),
      listHarnessAccountSources: vi.fn(async () => ({
        sources: [
          { harnessId: harnessIdSchema.parse("antigravity"), harnessName: "Antigravity CLI" },
          { harnessId: harnessIdSchema.parse("cursor-cli"), harnessName: "Cursor CLI" },
          { harnessId: harnessIdSchema.parse("deepseek-harness"), harnessName: "DeepSeek Harness" },
          { harnessId: harnessIdSchema.parse("qoder-cn"), harnessName: "Qoder CN" },
        ],
      })),
      inspectHarnessAccount: vi.fn(async ({ harnessId }: { harnessId: string }) => {
        // Simulate a partial startup load where only Antigravity responds on the first pass.
        if (harnessId === "antigravity") {
          return {
            harnessId: harnessIdSchema.parse("antigravity"),
            harnessName: "Antigravity CLI",
            account: {
              email: "first@gmail.com",
              credits: { usedPercent: 57, periodType: "weekly" as const },
            },
          };
        }
        return {
          harnessId: harnessIdSchema.parse(harnessId),
          harnessName: harnessId,
          account: null,
        };
      }),
    };

    const control = installRendererRailQuota({
      ownerWindow: window,
      locale: "zh-CN",
      staggerDelayMs: 0,
      refreshIntervalMs: 0,
      getAccountClient: () => sharedClient,
      onOpenAccounts: vi.fn(),
    });

    await new Promise((resolve) => setTimeout(resolve, 30));
    const container = footer.querySelector(`[${RAIL_QUOTA_ATTRIBUTE}]`)!;
    expect(container.querySelectorAll("button[data-rail-quota-harness]")).toHaveLength(1);

    // Later, Settings -> Accounts inspects Cursor, DeepSeek, and Qoder CN on the same client.
    sharedClient.inspectHarnessAccount.mockImplementation(async ({ harnessId }) => {
      if (harnessId === "cursor-cli") {
        return {
          harnessId: harnessIdSchema.parse("cursor-cli"),
          harnessName: "Cursor CLI",
          account: {
            email: "first@gmail.com",
            plan: "Premium",
            credits: { usedPercent: 50, periodType: "monthly" as const, label: "Auto · monthly" },
          },
        };
      }
      if (harnessId === "deepseek-harness") {
        return {
          harnessId: harnessIdSchema.parse("deepseek-harness"),
          harnessName: "DeepSeek Harness",
          account: {
            email: "10*****en@gmail.com",
            label: "还是那个麦",
            balance: { amount: 33.02, currency: "CNY", label: "DeepSeek 账号" },
          },
        };
      }
      if (harnessId === "qoder-cn") {
        return {
          harnessId: harnessIdSchema.parse("qoder-cn"),
          harnessName: "Qoder CN",
          account: {
            email: "first@gmail.com",
            plan: "personal_standard",
            credits: {
              usedPercent: 0,
              periodType: "unknown" as const,
              used: 0,
              limit: 0,
              unit: "credits",
              productUsage: [
                {
                  product: "Add-on credits",
                  usagePercent: 1,
                  used: 1,
                  limit: 400,
                  unit: "credits",
                },
              ],
            },
          },
        };
      }
      return {
        harnessId: harnessIdSchema.parse(harnessId),
        harnessName: harnessId,
        account: null,
      };
    });

    const settingsAbort = new AbortController();
    const settingsAccounts = createHarnessAccounts(
      settingsAbort.signal,
      () => sharedClient,
      () => undefined,
    );
    await settingsAccounts.refresh(false);

    // Also verify Composer-published Grok quota immediately adds Grok's ring.
    publishHarnessAccountResult(sharedClient, {
      harnessId: harnessIdSchema.parse("grok"),
      harnessName: "Grok",
      account: {
        email: "first@gmail.com",
        plan: "SuperGrok",
        credits: { usedPercent: 50, periodType: "weekly" as const },
      },
    });

    const buttons = [
      ...container.querySelectorAll<HTMLButtonElement>("button[data-rail-quota-harness]"),
    ];
    expect(buttons.map((button) => button.dataset.railQuotaHarness)).toEqual([
      "antigravity",
      "cursor-cli",
      "deepseek-harness",
      "grok",
      "qoder-cn",
    ]);

    // Clicking DeepSeek ring opens DeepSeek's balance popover.
    buttons.find((button) => button.dataset.railQuotaHarness === "deepseek-harness")!.click();
    const popover = document.querySelector<HTMLElement>("[data-codexhost-rail-quota-popover]")!;
    expect(popover.textContent).toContain("DeepSeek Harness");
    expect(popover.textContent).toContain("CNY 33.02");

    settingsAbort.abort();
    control.dispose();
  });

  it("persists version-keyed supported Harnesses, renders immediately on remount, and re-checks on plugin version change", async () => {
    const { footer } = setupRailDom();
    let pluginVersion = "1.0.0";
    let sourcesList = [
      { harnessId: harnessIdSchema.parse("antigravity"), harnessName: "Antigravity CLI" },
      { harnessId: harnessIdSchema.parse("cursor-cli"), harnessName: "Cursor CLI" },
      // Uninstalled Harness advertising quota support must NOT be pinned.
      { harnessId: harnessIdSchema.parse("claude-code"), harnessName: "Claude Code" },
    ];
    let directoryGroups = [
      {
        harnessId: harnessIdSchema.parse("antigravity"),
        harnessName: "Antigravity CLI",
        accounts: [],
      },
      { harnessId: harnessIdSchema.parse("cursor-cli"), harnessName: "Cursor CLI", accounts: [] },
      { harnessId: harnessIdSchema.parse("trae-cli"), harnessName: "TRAE CLI", accounts: [] },
    ];

    const listHarnessPlugins = vi.fn(async () => ({
      plugins: [
        {
          id: harnessIdSchema.parse("antigravity"),
          name: "Antigravity CLI",
          version: pluginVersion,
        },
        { id: harnessIdSchema.parse("cursor-cli"), name: "Cursor CLI", version: "1.0.0" },
        { id: harnessIdSchema.parse("trae-cli"), name: "TRAE CLI", version: pluginVersion },
      ],
    }));
    const listHarnessAccountSources = vi.fn(async () => ({ sources: sourcesList }));
    const listHarnessAccountDirectory = vi.fn(async () => ({ groups: directoryGroups }));
    const inspectHarnessAccount = vi.fn(async ({ harnessId }: { harnessId: string }) => {
      if (harnessId === "cursor-cli") {
        return {
          harnessId: harnessIdSchema.parse("cursor-cli"),
          harnessName: "Cursor CLI",
          account: {
            email: "user@example.com",
            credits: { usedPercent: 25, periodType: "monthly" as const },
          },
        };
      }
      if (harnessId === "antigravity") {
        return {
          harnessId: harnessIdSchema.parse("antigravity"),
          harnessName: "Antigravity CLI",
          account: {
            email: "user@example.com",
            credits: { usedPercent: 40, periodType: "five_hour" as const },
          },
        };
      }
      return {
        harnessId: harnessIdSchema.parse(harnessId),
        harnessName: harnessId,
        account: null,
      };
    });

    const client = {
      listCodexAccounts: vi.fn(async () => ({
        phase: "ready" as const,
        revision: 1,
        accounts: [],
        currentAccountId: null,
      })),
      listHarnessPlugins,
      listHarnessAccountSources,
      listHarnessAccountDirectory,
      inspectHarnessAccount,
    };

    const first = installRendererRailQuota({
      ownerWindow: window,
      locale: "zh-CN",
      staggerDelayMs: 0,
      refreshIntervalMs: 0,
      getAccountClient: () => client,
      onOpenAccounts: vi.fn(),
    });

    await vi.waitFor(() => {
      const buttons = footer.querySelectorAll<HTMLButtonElement>("button[data-rail-quota-harness]");
      expect([...buttons].map((b) => b.dataset.railQuotaHarness)).toEqual([
        "antigravity",
        "cursor-cli",
      ]);
    });
    expect(listHarnessAccountSources).toHaveBeenCalledTimes(1);
    expect(
      readPersistedRailQuotaState(window.localStorage).supportedHarnesses.map((h) => h.harnessId),
    ).toEqual(["antigravity", "cursor-cli"]);

    // Opening Settings -> Accounts triggers a fresh Harness refresh; rail icons stay pinned without vanishing.
    const settingsAbort = new AbortController();
    let resolvePendingInspect: (() => void) | null = null;
    inspectHarnessAccount.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePendingInspect = () =>
            resolve({
              harnessId: harnessIdSchema.parse("antigravity"),
              harnessName: "Antigravity CLI",
              account: {
                email: "user@example.com",
                credits: { usedPercent: 45, periodType: "five_hour" as const },
              },
            });
        }),
    );
    const settingsAccounts = createHarnessAccounts(
      settingsAbort.signal,
      () => client,
      () => undefined,
    );
    const pendingSettingsRefresh = settingsAccounts.refresh(true);
    await vi.waitFor(() => {
      expect(resolvePendingInspect).not.toBeNull();
    });
    expect(
      [...footer.querySelectorAll<HTMLButtonElement>("button[data-rail-quota-harness]")].map(
        (b) => b.dataset.railQuotaHarness,
      ),
    ).toEqual(["antigravity", "cursor-cli"]);
    resolvePendingInspect!();
    await pendingSettingsRefresh;
    settingsAbort.abort();

    // Clicking refresh inside Cursor's popover refreshes ONLY cursor-cli.
    inspectHarnessAccount.mockClear();
    footer
      .querySelector<HTMLButtonElement>('button[data-rail-quota-harness="cursor-cli"]')!
      .click();
    const popover = document.querySelector<HTMLElement>("[data-codexhost-rail-quota-popover]")!;
    const refreshBtn = popover.querySelector<HTMLButtonElement>('button[aria-label="刷新额度"]')!;
    refreshBtn.click();
    await vi.waitFor(() => {
      expect(inspectHarnessAccount).toHaveBeenCalledTimes(1);
    });
    expect(inspectHarnessAccount).toHaveBeenCalledWith({
      harnessId: "cursor-cli",
      refresh: true,
    });
    first.dispose();

    // Remount with unchanged plugin versions: icons render IMMEDIATELY from localStorage and do NOT re-probe sources.
    listHarnessAccountSources.mockClear();
    inspectHarnessAccount.mockClear();
    const second = installRendererRailQuota({
      ownerWindow: window,
      locale: "zh-CN",
      staggerDelayMs: 0,
      refreshIntervalMs: 0,
      getAccountClient: () => client,
      onOpenAccounts: vi.fn(),
    });
    expect(
      [...footer.querySelectorAll<HTMLButtonElement>("button[data-rail-quota-harness]")].map(
        (b) => b.dataset.railQuotaHarness,
      ),
    ).toEqual(["antigravity", "cursor-cli"]);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(listHarnessAccountSources).not.toHaveBeenCalled();
    // Recently refreshed (<60s) snapshots skip redundant startup probes.
    expect(inspectHarnessAccount).not.toHaveBeenCalled();
    second.dispose();

    // Simulate plugin update (version bump adding TRAE CLI quota support): automatically re-probes and pins trae-cli.
    pluginVersion = "1.1.0";
    sourcesList = [
      ...sourcesList,
      { harnessId: harnessIdSchema.parse("trae-cli"), harnessName: "TRAE CLI" },
    ];
    expect(window.localStorage.getItem(RAIL_QUOTA_STORAGE_KEY)).not.toBeNull();
    const third = installRendererRailQuota({
      ownerWindow: window,
      locale: "zh-CN",
      staggerDelayMs: 0,
      refreshIntervalMs: 0,
      getAccountClient: () => client,
      onOpenAccounts: vi.fn(),
    });
    await vi.waitFor(() => {
      const buttons = footer.querySelectorAll<HTMLButtonElement>("button[data-rail-quota-harness]");
      expect([...buttons].map((b) => b.dataset.railQuotaHarness)).toEqual([
        "antigravity",
        "cursor-cli",
        "trae-cli",
      ]);
    });
    expect(listHarnessAccountSources).toHaveBeenCalledTimes(1);
    third.dispose();
  });
});
