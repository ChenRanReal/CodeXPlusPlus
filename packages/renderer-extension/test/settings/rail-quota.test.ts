// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  harnessIdSchema,
  type HarnessAccountInspectResult,
  type HarnessAccountSnapshot,
} from "@codexplus/shared-contracts";

import { installRendererRailQuota, RAIL_QUOTA_ATTRIBUTE } from "../../src/settings/rail-quota.js";
import {
  mergeRailQuotaRows,
  uncoveredDirectoryAccounts,
} from "../../src/settings/rail-quota-accounts.js";
import {
  RAIL_QUOTA_STORAGE_KEY,
  readPersistedRailQuotaState,
} from "../../src/settings/rail-quota-store.js";
import {
  createHarnessAccounts,
  publishHarnessAccountResult,
  type RendererHarnessAccountClient,
} from "../../src/settings/harness-accounts.js";
import type { RendererCodexAccountClient } from "../../src/settings/accounts-page.js";

/** 只关心 Harness 配额时使用的空 Codex 账号快照。 */
const emptyCodexAccounts = async () => ({
  version: 2 as const,
  phase: "ready" as const,
  revision: 1,
  accounts: [],
  currentAccountId: null,
});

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
          version: 2 as const,
          phase: "ready" as const,
          revision: 1,
          accounts: [
            {
              accountId: "codex-1",
              label: "Codex",
              email: "codex-user@example.com",
              planType: "plus" as const,
            },
          ],
          currentAccountId: "codex-1",
        })),
        inspectCodexAccountUsage: vi.fn(async () => ({
          accountId: "codex-1",
          usage: null,
          freshness: "live" as const,
          observedAt: null,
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
    expect(buttons[1]!.querySelectorAll("svg circle")).toHaveLength(2);

    // Clicking Antigravity ring opens popover showing ONLY Antigravity's accounts (not Codex or Qoder CN).
    buttons[0]!.click();
    const popover = document.querySelector<HTMLElement>("[data-codexplus-rail-quota-popover]")!;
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
    expect(document.querySelector("[data-codexplus-rail-quota-popover]")).toBeNull();

    control.dispose();
    expect(footer.querySelector(`[${RAIL_QUOTA_ATTRIBUTE}]`)).toBeNull();
  });

  it("pins a clicked quota popover until an outside click, and still switches on hover before that", async () => {
    const { footer } = setupRailDom();
    const antigravity = harnessIdSchema.parse("antigravity");
    const qoder = harnessIdSchema.parse("qoder-cn");
    const client = {
      listCodexAccounts: emptyCodexAccounts,
      listHarnessPlugins: async () => ({
        plugins: [
          { id: antigravity, name: "Antigravity CLI", version: "1" },
          { id: qoder, name: "Qoder CN", version: "1" },
        ],
      }),
      listHarnessAccountSources: async () => ({
        sources: [
          { harnessId: antigravity, harnessName: "Antigravity CLI" },
          { harnessId: qoder, harnessName: "Qoder CN" },
        ],
      }),
      inspectHarnessAccount: async ({ harnessId }: { harnessId: string }) =>
        harnessId === antigravity
          ? {
              harnessId: antigravity,
              harnessName: "Antigravity CLI",
              account: {
                email: "agy@example.com",
                credits: { usedPercent: 10, periodType: "weekly" as const },
              },
            }
          : {
              harnessId: qoder,
              harnessName: "Qoder CN",
              account: {
                email: "qoder@example.com",
                credits: { usedPercent: 20, periodType: "weekly" as const },
              },
            },
    };
    const control = installRendererRailQuota({
      ownerWindow: window,
      locale: "zh-CN",
      staggerDelayMs: 0,
      refreshIntervalMs: 0,
      getAccountClient: () => client,
      onOpenAccounts: vi.fn(),
    });
    const pointer = (target: EventTarget, type: string) => {
      target.dispatchEvent(new PointerEvent(type, { bubbles: true }));
    };
    try {
      await vi.waitFor(() =>
        expect(footer.querySelectorAll("button[data-rail-quota-harness]")).toHaveLength(2),
      );
      const antigravityButton = footer.querySelector<HTMLButtonElement>(
        'button[data-rail-quota-harness="antigravity"]',
      )!;
      const qoderButton = footer.querySelector<HTMLButtonElement>(
        'button[data-rail-quota-harness="qoder-cn"]',
      )!;
      const popover = () =>
        document.querySelector<HTMLElement>("[data-codexplus-rail-quota-popover]");

      pointer(antigravityButton, "pointerenter");
      expect(popover()?.textContent).toContain("Antigravity CLI");
      pointer(antigravityButton, "pointerleave");
      pointer(qoderButton, "pointerenter");
      expect(popover()?.textContent).toContain("Qoder CN");
      expect(popover()?.textContent).not.toContain("Antigravity CLI");

      antigravityButton.click();
      expect(popover()?.textContent).toContain("Antigravity CLI");
      pointer(antigravityButton, "pointerleave");
      pointer(qoderButton, "pointerenter");
      await new Promise((resolve) => window.setTimeout(resolve, 250));
      expect(popover()?.textContent).toContain("Antigravity CLI");
      expect(popover()?.textContent).not.toContain("Qoder CN");

      pointer(document.body, "pointerdown");
      expect(popover()).toBeNull();
    } finally {
      control.dispose();
    }
  });

  it("shows the next unexpired credit batch in a Harness quota popover", async () => {
    const { footer } = setupRailDom();
    const now = Date.now();
    const next = new Date(now + 3_600_000).toISOString();
    const control = installRendererRailQuota({
      ownerWindow: window,
      locale: "en",
      getAccountClient: () => ({
        listCodexAccounts: emptyCodexAccounts,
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
      const button = footer.querySelector<HTMLButtonElement>(selector)!;
      // Denominator-less credit balances keep only the neutral gray track ring.
      expect(button.querySelectorAll("svg circle")).toHaveLength(1);
      button.click();
      const popover = document.querySelector("[data-codexplus-rail-quota-popover]")!;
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
        version: 2 as const,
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
      // 这个用例会在中途替换实现，返回形状由各分支自行决定，因此显式放宽返回类型。
      inspectHarnessAccount: vi.fn(
        async ({
          harnessId,
        }: {
          harnessId: string;
        }): Promise<{ harnessId: unknown; harnessName: string; account: unknown }> => {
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
        },
      ),
    };

    const control = installRendererRailQuota({
      ownerWindow: window,
      locale: "zh-CN",
      staggerDelayMs: 0,
      refreshIntervalMs: 0,
      getAccountClient: () => sharedClient as RendererCodexAccountClient,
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
      () => sharedClient as unknown as RendererHarnessAccountClient,
      () => undefined,
    );
    await settingsAccounts.refresh(false);

    // Also verify Composer-published Grok quota immediately adds Grok's ring.
    publishHarnessAccountResult(sharedClient as unknown as RendererHarnessAccountClient, {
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

    // Clicking DeepSeek ring opens DeepSeek's balance popover; prepaid balances omit the colored progress arc.
    const deepseekButton = buttons.find(
      (button) => button.dataset.railQuotaHarness === "deepseek-harness",
    )!;
    expect(deepseekButton.querySelectorAll("svg circle")).toHaveLength(1);
    deepseekButton.click();
    const popover = document.querySelector<HTMLElement>("[data-codexplus-rail-quota-popover]")!;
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
    const directoryGroups = [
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
        version: 2 as const,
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
    const popover = document.querySelector<HTMLElement>("[data-codexplus-rail-quota-popover]")!;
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

  it("reorders rail quota icons by vertical pointer drag, persists custom order across remounts, and keeps new Harnesses appended", async () => {
    const { footer } = setupRailDom();
    const sharedClient = {
      listCodexAccounts: emptyCodexAccounts,
      listHarnessAccounts: vi.fn(async () => ({
        accounts: [
          {
            harnessId: harnessIdSchema.parse("antigravity"),
            harnessName: "Antigravity CLI",
            credits: { usedPercent: 30, periodType: "five_hour" as const },
          },
          {
            harnessId: harnessIdSchema.parse("cursor-cli"),
            harnessName: "Cursor CLI",
            credits: { usedPercent: 45, periodType: "monthly" as const },
          },
          {
            harnessId: harnessIdSchema.parse("qoder-cn"),
            harnessName: "Qoder CN",
            credits: { usedPercent: 10, periodType: "monthly" as const },
          },
        ],
      })),
    };

    const dispatchPointer = (
      target: EventTarget,
      type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel",
      coords: { clientX?: number; clientY: number; pointerId?: number; button?: number },
    ) => {
      const event = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: coords.clientX ?? 20,
        clientY: coords.clientY,
        button: coords.button ?? 0,
      });
      Object.defineProperty(event, "pointerId", { value: coords.pointerId ?? 1 });
      Object.defineProperty(event, "isPrimary", { value: true });
      target.dispatchEvent(event);
    };

    const mockStackRects = (container: Element) => {
      const buttons = [
        ...container.querySelectorAll<HTMLButtonElement>("button[data-rail-quota-harness]"),
      ];
      buttons.forEach((button, index) => {
        const top = 100 + index * 40;
        button.getBoundingClientRect = () => ({
          x: 8,
          y: top,
          top,
          left: 8,
          bottom: top + 36,
          right: 44,
          width: 36,
          height: 36,
          toJSON() {},
        });
      });
      return buttons;
    };

    const first = installRendererRailQuota({
      ownerWindow: window,
      locale: "zh-CN",
      staggerDelayMs: 0,
      refreshIntervalMs: 0,
      getAccountClient: () => sharedClient,
      onOpenAccounts: vi.fn(),
    });

    await vi.waitFor(() => {
      expect(footer.querySelectorAll("button[data-rail-quota-harness]")).toHaveLength(3);
    });
    const container = footer.querySelector(`[${RAIL_QUOTA_ATTRIBUTE}]`)!;
    const initialButtons = mockStackRects(container);
    expect(initialButtons.map((b) => b.dataset.railQuotaHarness)).toEqual([
      "antigravity",
      "cursor-cli",
      "qoder-cn",
    ]);

    // Open popover first, then drag Qoder CN (index 2) above Antigravity (index 0).
    const qoderButton = initialButtons[2]!;
    qoderButton.click();
    expect(document.querySelector("[data-codexplus-rail-quota-popover]")).not.toBeNull();

    dispatchPointer(qoderButton, "pointerdown", { clientY: 198 });
    dispatchPointer(window, "pointermove", { clientY: 112 });

    // Active drag closes the popover and shifts siblings downward live.
    expect(document.querySelector("[data-codexplus-rail-quota-popover]")).toBeNull();
    expect(initialButtons[0]!.style.transform).toBe("translateY(40px)");
    expect(initialButtons[1]!.style.transform).toBe("translateY(40px)");

    // A background quota update arriving mid-drag must not tear down the dragged DOM node.
    publishHarnessAccountResult(sharedClient, {
      harnessId: harnessIdSchema.parse("cursor-cli"),
      harnessName: "Cursor CLI",
      account: {
        credits: { usedPercent: 20, periodType: "monthly" as const },
      },
    });
    expect(qoderButton.isConnected).toBe(true);

    dispatchPointer(window, "pointerup", { clientY: 112 });
    // Trailing click immediately after pointerup is suppressed so the popover stays closed.
    qoderButton.click();
    expect(document.querySelector("[data-codexplus-rail-quota-popover]")).toBeNull();

    const reorderedButtons = [
      ...container.querySelectorAll<HTMLButtonElement>("button[data-rail-quota-harness]"),
    ];
    expect(reorderedButtons.map((b) => b.dataset.railQuotaHarness)).toEqual([
      "qoder-cn",
      "antigravity",
      "cursor-cli",
    ]);
    // Deferred mid-drag snapshot update was flushed after drop (Cursor remaining = 80%).
    expect(reorderedButtons[2]!.title).toContain("80%");
    expect(readPersistedRailQuotaState(window.localStorage).harnessOrder).toEqual([
      "qoder-cn",
      "antigravity",
      "cursor-cli",
    ]);

    // Wait a tick for click suppression to expire; normal click opens the popover again.
    await new Promise((resolve) => setTimeout(resolve, 10));
    reorderedButtons[0]!.click();
    expect(document.querySelector("[data-codexplus-rail-quota-popover]")?.textContent).toContain(
      "Qoder CN",
    );

    // Escape cancels an in-progress drag without changing order.
    const beforeCancel = mockStackRects(container);
    dispatchPointer(beforeCancel[0]!, "pointerdown", { clientY: 118 });
    dispatchPointer(window, "pointermove", { clientY: 198 });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(
      [...container.querySelectorAll<HTMLButtonElement>("button[data-rail-quota-harness]")].map(
        (b) => b.dataset.railQuotaHarness,
      ),
    ).toEqual(["qoder-cn", "antigravity", "cursor-cli"]);

    // Alt+ArrowUp reorders via keyboard and keeps focus on the moved Harness button.
    const cursorBtn = container.querySelector<HTMLButtonElement>(
      'button[data-rail-quota-harness="cursor-cli"]',
    )!;
    cursorBtn.focus();
    cursorBtn.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, bubbles: true }),
    );
    expect(
      [...container.querySelectorAll<HTMLButtonElement>("button[data-rail-quota-harness]")].map(
        (b) => b.dataset.railQuotaHarness,
      ),
    ).toEqual(["qoder-cn", "cursor-cli", "antigravity"]);
    expect((document.activeElement as HTMLElement | null)?.dataset.railQuotaHarness).toBe(
      "cursor-cli",
    );
    first.dispose();

    // Remounting restores the custom order immediately and appends newly discovered Harnesses after it.
    const second = installRendererRailQuota({
      ownerWindow: window,
      locale: "zh-CN",
      staggerDelayMs: 0,
      refreshIntervalMs: 0,
      getAccountClient: () => sharedClient,
      onOpenAccounts: vi.fn(),
    });
    expect(
      [...footer.querySelectorAll<HTMLButtonElement>("button[data-rail-quota-harness]")].map(
        (b) => b.dataset.railQuotaHarness,
      ),
    ).toEqual(["qoder-cn", "cursor-cli", "antigravity"]);

    publishHarnessAccountResult(sharedClient, {
      harnessId: harnessIdSchema.parse("trae-cli"),
      harnessName: "TRAE CLI",
      account: {
        creditBalance: { amount: 50 },
      },
    });
    expect(
      [...footer.querySelectorAll<HTMLButtonElement>("button[data-rail-quota-harness]")].map(
        (b) => b.dataset.railQuotaHarness,
      ),
    ).toEqual(["qoder-cn", "cursor-cli", "antigravity", "trae-cli"]);
    second.dispose();
  });

  it("replaces a cached Cursor quota ring with Grok Build while Cursor remains installed", async () => {
    const { footer } = setupRailDom();
    const cursor = harnessIdSchema.parse("cursor-cli");
    const grok = harnessIdSchema.parse("grok");
    const sources = [
      { harnessId: cursor, harnessName: "Cursor CLI" },
      { harnessId: grok, harnessName: "Grok Build" },
    ];
    const cursorAccount = {
      ...sources[0]!,
      credits: { usedPercent: 40, periodType: "monthly" as const },
    };
    window.localStorage.setItem(
      RAIL_QUOTA_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        pluginVersions: { [cursor]: "1", [grok]: "1" },
        supportedHarnesses: [{ ...sources[0], pluginVersion: "1" }],
        snapshotsByHarness: { [cursor]: [cursorAccount] },
      }),
    );
    const inspectHarnessAccount = vi.fn(async () => ({
      harnessId: grok,
      harnessName: "Grok Build",
      account: { credits: { usedPercent: 20, periodType: "monthly" as const } },
    }));
    const client = {
      listCodexAccounts: emptyCodexAccounts,
      listHarnessPlugins: async () => ({
        plugins: [
          { id: cursor, name: "Cursor CLI", version: "1", supersededBy: grok },
          { id: grok, name: "Grok Build", version: "1" },
        ],
      }),
      listHarnessAccountSources: async () => ({ sources }),
      listHarnessAccountDirectory: async () => ({
        groups: sources.map((source) => ({ ...source, accounts: [] })),
      }),
      inspectHarnessAccount,
    };
    const control = installRendererRailQuota({
      ownerWindow: window,
      locale: "zh-CN",
      staggerDelayMs: 0,
      refreshIntervalMs: 0,
      getAccountClient: () => client,
      onOpenAccounts: vi.fn(),
    });
    const visible = () =>
      [...footer.querySelectorAll<HTMLButtonElement>("button[data-rail-quota-harness]")].map(
        (button) => button.dataset.railQuotaHarness,
      );
    try {
      await vi.waitFor(() => expect(visible()).toEqual([grok]));
      expect(inspectHarnessAccount).toHaveBeenCalledExactlyOnceWith({ harnessId: grok });
      publishHarnessAccountResult(client, {
        harnessId: cursor,
        harnessName: cursorAccount.harnessName,
        account: { credits: cursorAccount.credits },
      });
      expect(visible()).toEqual([grok]);
      expect(
        readPersistedRailQuotaState(window.localStorage).snapshotsByHarness,
      ).not.toHaveProperty(cursor);
    } finally {
      control.dispose();
    }
  });

  it("drops a persisted Harness once the account directory no longer lists it as installed", async () => {
    const { footer } = setupRailDom();
    // A previous run persisted Qoder CN's quota. The CLI is now uninstalled, so the
    // directory lists only Cursor CLI while plugin versions stay unchanged.
    window.localStorage.setItem(
      RAIL_QUOTA_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        pluginVersions: { "cursor-cli": "1.0.0", "qoder-cn": "1.0.0" },
        supportedHarnesses: [
          { harnessId: "cursor-cli", harnessName: "Cursor CLI", pluginVersion: "1.0.0" },
          { harnessId: "qoder-cn", harnessName: "Qoder CN", pluginVersion: "1.0.0" },
        ],
        snapshotsByHarness: {
          "cursor-cli": [
            {
              harnessId: "cursor-cli",
              harnessName: "Cursor CLI",
              credits: { usedPercent: 40, periodType: "monthly" },
            },
          ],
          "qoder-cn": [
            {
              harnessId: "qoder-cn",
              harnessName: "Qoder CN",
              credits: { usedPercent: 10, periodType: "monthly" },
            },
          ],
        },
        updatedAtByHarness: { "cursor-cli": Date.now(), "qoder-cn": Date.now() },
        harnessOrder: ["qoder-cn", "cursor-cli"],
      }),
    );

    const listHarnessAccountSources = vi.fn(async () => ({
      sources: [
        { harnessId: harnessIdSchema.parse("cursor-cli"), harnessName: "Cursor CLI" },
        { harnessId: harnessIdSchema.parse("qoder-cn"), harnessName: "Qoder CN" },
      ],
    }));
    const client = {
      listCodexAccounts: vi.fn(async () => ({
        version: 2 as const,
        phase: "ready" as const,
        revision: 1,
        accounts: [],
        currentAccountId: null,
      })),
      listHarnessPlugins: vi.fn(async () => ({
        plugins: [
          { id: harnessIdSchema.parse("cursor-cli"), name: "Cursor CLI", version: "1.0.0" },
          { id: harnessIdSchema.parse("qoder-cn"), name: "Qoder CN", version: "1.0.0" },
        ],
      })),
      listHarnessAccountSources,
      listHarnessAccountDirectory: vi.fn(async () => ({
        groups: [
          {
            harnessId: harnessIdSchema.parse("cursor-cli"),
            harnessName: "Cursor CLI",
            accounts: [],
          },
        ],
      })),
      inspectHarnessAccount: vi.fn(async ({ harnessId }: { harnessId: string }) => ({
        harnessId: harnessIdSchema.parse(harnessId),
        harnessName: "Cursor CLI",
        account: { credits: { usedPercent: 40, periodType: "monthly" as const } },
      })),
    };

    const control = installRendererRailQuota({
      ownerWindow: window,
      locale: "zh-CN",
      staggerDelayMs: 0,
      refreshIntervalMs: 0,
      getAccountClient: () => client,
      onOpenAccounts: vi.fn(),
    });

    await vi.waitFor(() => {
      const buttons = footer.querySelectorAll<HTMLButtonElement>("button[data-rail-quota-harness]");
      expect([...buttons].map((b) => b.dataset.railQuotaHarness)).toEqual(["cursor-cli"]);
    });
    expect(
      readPersistedRailQuotaState(window.localStorage).supportedHarnesses.map((h) => h.harnessId),
    ).toEqual(["cursor-cli"]);
    expect(
      Object.keys(readPersistedRailQuotaState(window.localStorage).snapshotsByHarness),
    ).toEqual(["cursor-cli"]);
    expect(listHarnessAccountSources).not.toHaveBeenCalled();
    control.dispose();
  });

  it("reorders a horizontal quota row by dragging left and with Alt+ArrowLeft", async () => {
    document.body.innerHTML = `
      <nav>
        <div data-sidebar-nav-list>
          <button data-sidebar-destination="builtin:space">Space</button>
          <button data-sidebar-destination="builtin:sites">Sites</button>
        </div>
      </nav>
    `;
    const nav = document.querySelector("nav")!;
    nav.getBoundingClientRect = () => ({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      bottom: 800,
      right: 320,
      width: 320,
      height: 800,
      toJSON() {},
    });
    const control = installRendererRailQuota({
      ownerWindow: window,
      locale: "zh-CN",
      staggerDelayMs: 0,
      refreshIntervalMs: 0,
      getAccountClient: () => ({
        listCodexAccounts: emptyCodexAccounts,
        listHarnessAccounts: async () => ({
          accounts: [
            {
              harnessId: harnessIdSchema.parse("antigravity"),
              harnessName: "Antigravity CLI",
              credits: { usedPercent: 30, periodType: "five_hour" as const },
            },
            {
              harnessId: harnessIdSchema.parse("cursor-cli"),
              harnessName: "Cursor CLI",
              credits: { usedPercent: 45, periodType: "monthly" as const },
            },
            {
              harnessId: harnessIdSchema.parse("qoder-cn"),
              harnessName: "Qoder CN",
              credits: { usedPercent: 10, periodType: "monthly" as const },
            },
          ],
        }),
      }),
      onOpenAccounts: vi.fn(),
    });
    const dispatchPointer = (
      target: EventTarget,
      type: "pointerdown" | "pointermove" | "pointerup",
      clientX: number,
    ) => {
      const event = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX,
        clientY: 40,
        button: 0,
      });
      Object.defineProperty(event, "pointerId", { value: 1 });
      Object.defineProperty(event, "isPrimary", { value: true });
      target.dispatchEvent(event);
    };
    try {
      await vi.waitFor(() => {
        expect(document.querySelectorAll("button[data-rail-quota-harness]")).toHaveLength(3);
      });
      const container = document.querySelector<HTMLElement>(`[${RAIL_QUOTA_ATTRIBUTE}]`)!;
      expect(container.style.flexDirection).toBe("row");
      const buttons = [
        ...container.querySelectorAll<HTMLButtonElement>("button[data-rail-quota-harness]"),
      ];
      buttons.forEach((button, index) => {
        const left = 20 + index * 40;
        button.getBoundingClientRect = () => ({
          x: left,
          y: 20,
          top: 20,
          left,
          bottom: 56,
          right: left + 36,
          width: 36,
          height: 36,
          toJSON() {},
        });
      });
      dispatchPointer(buttons[2]!, "pointerdown", 120);
      dispatchPointer(window, "pointermove", 30);
      expect(buttons[0]!.style.transform).toBe("translateX(40px)");
      expect(buttons[1]!.style.transform).toBe("translateX(40px)");
      dispatchPointer(window, "pointerup", 30);
      expect(
        [...container.querySelectorAll<HTMLButtonElement>("button[data-rail-quota-harness]")].map(
          (button) => button.dataset.railQuotaHarness,
        ),
      ).toEqual(["qoder-cn", "antigravity", "cursor-cli"]);

      const cursor = container.querySelector<HTMLButtonElement>(
        'button[data-rail-quota-harness="cursor-cli"]',
      )!;
      cursor.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true, bubbles: true }),
      );
      expect(
        [...container.querySelectorAll<HTMLButtonElement>("button[data-rail-quota-harness]")].map(
          (button) => button.dataset.railQuotaHarness,
        ),
      ).toEqual(["qoder-cn", "cursor-cli", "antigravity"]);
    } finally {
      control.dispose();
    }
  });

  it("follows the current account and lets the popover pin one account and quota window", async () => {
    const { footer } = setupRailDom();
    const antigravity = harnessIdSchema.parse("antigravity");
    const accounts = [
      {
        email: "a@example.com",
        credits: { usedPercent: 90, periodType: "weekly" as const },
      },
      {
        email: "b@example.com",
        credits: {
          usedPercent: 10,
          periodType: "five_hour" as const,
          productUsage: [
            {
              product: "Gemini Models · Weekly window",
              periodType: "weekly" as const,
              usagePercent: 70,
            },
          ],
        },
      },
      {
        email: "c@example.com",
        credits: { usedPercent: 50, periodType: "weekly" as const },
      },
    ] satisfies HarnessAccountSnapshot[];
    const client = {
      listCodexAccounts: emptyCodexAccounts,
      listHarnessPlugins: async () => ({
        plugins: [{ id: antigravity, name: "Antigravity CLI", version: "1" }],
      }),
      listHarnessAccountSources: async () => ({
        sources: [{ harnessId: antigravity, harnessName: "Antigravity CLI" }],
      }),
      listHarnessAccountDirectory: async () => ({
        groups: [
          {
            harnessId: antigravity,
            harnessName: "Antigravity CLI",
            accounts: [
              { id: "a", label: "a@example.com", signedIn: true, current: false },
              { id: "b", label: "b@example.com", signedIn: true, current: true },
              { id: "c", label: "c@example.com", signedIn: true, current: false },
            ],
          },
        ],
      }),
      // Adapter order starts with a sub-account, as when the current account's probe fails.
      inspectHarnessAccount: async (): Promise<HarnessAccountInspectResult> => ({
        harnessId: antigravity,
        harnessName: "Antigravity CLI",
        account: accounts[0] ?? null,
        accounts,
      }),
    };
    const options = {
      ownerWindow: window,
      locale: "zh-CN" as const,
      staggerDelayMs: 0,
      refreshIntervalMs: 0,
      getAccountClient: () => client,
      onOpenAccounts: vi.fn(),
    };

    const first = installRendererRailQuota(options);
    try {
      const selector = 'button[data-rail-quota-harness="antigravity"]';
      await vi.waitFor(() => expect(footer.querySelector(selector)).not.toBeNull());
      const button = footer.querySelector<HTMLButtonElement>(selector)!;
      // The ring follows the account marked Current (b) and its tightest window, not the first row.
      expect(button.title).toContain("b@example.com");
      expect(button.title).toContain("30%");

      button.click();
      const popover = document.querySelector<HTMLElement>("[data-codexplus-rail-quota-popover]")!;
      const select = popover.querySelector<HTMLSelectElement>(
        'select[data-rail-quota-monitor="antigravity"]',
      )!;
      expect(select).not.toBeNull();
      expect(select.value).toBe("");

      const fiveHour = [...select.options].find((option) =>
        option.textContent?.includes("5 小时"),
      )!;
      select.value = fiveHour.value;
      select.dispatchEvent(new Event("change"));

      // Pinning b's 5-hour window moves the ring from the tightest window to that window.
      expect(footer.querySelector<HTMLButtonElement>(selector)!.title).toContain("90%");
      const persisted = readPersistedRailQuotaState(window.localStorage);
      expect(persisted.monitorByHarness.antigravity).toEqual({
        account: "b@example.com",
        window: "primary",
      });
      expect(document.querySelector("[data-codexplus-rail-quota-popover]")?.textContent).toContain(
        "监控中",
      );
    } finally {
      first.dispose();
    }

    // Remounting keeps the chosen account/window without waiting for a refresh.
    const second = installRendererRailQuota(options);
    try {
      const button = footer.querySelector<HTMLButtonElement>(
        'button[data-rail-quota-harness="antigravity"]',
      )!;
      expect(button.title).toContain("b@example.com");
      expect(button.title).toContain("90%");
    } finally {
      second.dispose();
    }
  });

  it("drops a stale copied quota when a multi-account refresh omits that account", () => {
    const previous = [
      {
        harnessId: harnessIdSchema.parse("antigravity"),
        harnessName: "Antigravity CLI",
        email: "a@example.com",
        credits: { usedPercent: 70, periodType: "weekly" as const },
      },
      {
        harnessId: harnessIdSchema.parse("antigravity"),
        harnessName: "Antigravity CLI",
        email: "b@example.com",
        credits: { usedPercent: 70, periodType: "weekly" as const },
      },
      {
        harnessId: harnessIdSchema.parse("antigravity"),
        harnessName: "Antigravity CLI",
        email: "c@example.com",
        credits: { usedPercent: 70, periodType: "weekly" as const },
      },
    ];
    const incoming = [
      {
        harnessId: harnessIdSchema.parse("antigravity"),
        harnessName: "Antigravity CLI",
        email: "a@example.com",
        credits: { usedPercent: 0, periodType: "weekly" as const },
      },
      {
        harnessId: harnessIdSchema.parse("antigravity"),
        harnessName: "Antigravity CLI",
        email: "c@example.com",
        credits: { usedPercent: 70, periodType: "weekly" as const },
      },
    ];
    expect(
      mergeRailQuotaRows(previous, incoming, [
        { id: "a", label: "a@example.com" },
        { id: "b", label: "b@example.com" },
        { id: "c", label: "c@example.com" },
      ]).map((row) => row.email),
    ).toEqual(["a@example.com", "c@example.com"]);
  });

  it("keeps the other directory accounts in the popover when a refresh only returns the current one", async () => {
    const { footer } = setupRailDom();
    const antigravity = harnessIdSchema.parse("antigravity");
    const current = {
      email: "b@example.com",
      credits: { usedPercent: 10, periodType: "five_hour" as const },
    } satisfies HarnessAccountSnapshot;
    const others = [
      {
        email: "a@example.com",
        credits: { usedPercent: 87, periodType: "weekly" as const },
      },
      {
        email: "c@example.com",
        credits: { usedPercent: 40, periodType: "weekly" as const },
      },
    ] satisfies HarnessAccountSnapshot[];
    let reported: readonly HarnessAccountSnapshot[] = [current];
    const client = {
      listCodexAccounts: emptyCodexAccounts,
      listHarnessPlugins: async () => ({
        plugins: [{ id: antigravity, name: "Antigravity CLI", version: "1" }],
      }),
      listHarnessAccountSources: async () => ({
        sources: [{ harnessId: antigravity, harnessName: "Antigravity CLI" }],
      }),
      listHarnessAccountDirectory: async () => ({
        groups: [
          {
            harnessId: antigravity,
            harnessName: "Antigravity CLI",
            accounts: [
              { id: "a", label: "a@example.com", signedIn: true, current: false },
              { id: "b", label: "b@example.com", signedIn: true, current: true },
              { id: "c", label: "c@example.com", signedIn: true, current: false },
            ],
          },
        ],
      }),
      inspectHarnessAccount: async (): Promise<HarnessAccountInspectResult> => ({
        harnessId: antigravity,
        harnessName: "Antigravity CLI",
        account: reported[0] ?? null,
        ...(reported.length > 1 ? { accounts: reported } : {}),
      }),
    };
    const control = installRendererRailQuota({
      ownerWindow: window,
      locale: "zh-CN",
      staggerDelayMs: 0,
      refreshIntervalMs: 0,
      getAccountClient: () => client,
      onOpenAccounts: vi.fn(),
    });
    try {
      const selector = 'button[data-rail-quota-harness="antigravity"]';
      await vi.waitFor(() => expect(footer.querySelector(selector)).not.toBeNull());
      const button = footer.querySelector<HTMLButtonElement>(selector)!;
      expect(button.textContent).toContain("3");
      button.click();
      const popover = () =>
        document.querySelector<HTMLElement>("[data-codexplus-rail-quota-popover]")!;
      await vi.waitFor(() => {
        expect(popover().textContent).toContain("a@example.com");
        expect(popover().textContent).toContain("c@example.com");
        expect(popover().textContent).toContain("正在获取额度");
      });

      reported = [others[0]!, current, others[1]!];
      popover().querySelector<HTMLButtonElement>('button[aria-label="刷新额度"]')!.click();
      await vi.waitFor(() => {
        expect(popover().textContent).toContain("13%");
        expect(popover().textContent).toContain("60%");
        expect(popover().textContent).not.toContain("正在获取额度");
      });

      reported = [current];
      popover().querySelector<HTMLButtonElement>('button[aria-label="刷新额度"]')!.click();
      await vi.waitFor(() => {
        expect(popover().textContent).toContain("a@example.com");
        expect(popover().textContent).toContain("13%");
        expect(popover().textContent).toContain("c@example.com");
        expect(popover().textContent).toContain("60%");
      });
    } finally {
      control.dispose();
    }
  });

  it("does not list a directory account as pending after its quota row has already arrived", async () => {
    expect(
      uncoveredDirectoryAccounts(
        [
          {
            harnessId: harnessIdSchema.parse("deepseek-harness"),
            harnessName: "DeepSeek Harness",
            email: "10*****en@gmail.com",
            label: "DeepSeek 账号",
            balance: { amount: 33.02, currency: "CNY", label: "DeepSeek 账号" },
          },
        ],
        [{ id: "adopted", label: "本机配置", detail: "本地 ~/.dsh 配置", current: true }],
      ),
    ).toEqual([]);
    expect(
      uncoveredDirectoryAccounts(
        [
          {
            harnessId: harnessIdSchema.parse("trae-cli"),
            harnessName: "TRAE CLI",
            directoryAccountId: "adopted",
            creditBalance: { amount: 486.84 },
          },
        ],
        [{ id: "adopted", label: "还是那个麦", current: true }],
      ),
    ).toEqual([]);
    expect(
      uncoveredDirectoryAccounts(
        [
          {
            harnessId: harnessIdSchema.parse("antigravity"),
            harnessName: "Antigravity CLI",
            email: "b@example.com",
            credits: { usedPercent: 10, periodType: "five_hour" as const },
          },
        ],
        [
          { id: "a", label: "a@example.com", current: false },
          { id: "b", label: "b@example.com", current: true },
          { id: "c", label: "c@example.com", current: false },
        ],
      ).map((entry) => entry.label),
    ).toEqual(["a@example.com", "c@example.com"]);

    const { footer } = setupRailDom();
    const deepseek = harnessIdSchema.parse("deepseek-harness");
    const trae = harnessIdSchema.parse("trae-cli");
    const client = {
      listCodexAccounts: emptyCodexAccounts,
      listHarnessPlugins: async () => ({
        plugins: [
          { id: deepseek, name: "DeepSeek Harness", version: "1" },
          { id: trae, name: "TRAE CLI", version: "1" },
        ],
      }),
      listHarnessAccountSources: async () => ({
        sources: [
          { harnessId: deepseek, harnessName: "DeepSeek Harness" },
          { harnessId: trae, harnessName: "TRAE CLI" },
        ],
      }),
      listHarnessAccountDirectory: async () => ({
        groups: [
          {
            harnessId: deepseek,
            harnessName: "DeepSeek Harness",
            accounts: [
              {
                id: "adopted",
                label: "本机配置",
                detail: "本地 ~/.dsh 配置",
                signedIn: true,
                current: true,
              },
            ],
          },
          {
            harnessId: trae,
            harnessName: "TRAE CLI",
            accounts: [{ id: "adopted", label: "还是那个麦", signedIn: true, current: true }],
          },
        ],
      }),
      inspectHarnessAccount: async ({
        harnessId,
      }: {
        harnessId: string;
      }): Promise<HarnessAccountInspectResult> => {
        if (harnessId === "deepseek-harness") {
          return {
            harnessId: deepseek,
            harnessName: "DeepSeek Harness",
            account: {
              email: "10*****en@gmail.com",
              label: "DeepSeek 账号",
              balance: { amount: 33.02, currency: "CNY", label: "DeepSeek 账号" },
            },
          };
        }
        return {
          harnessId: trae,
          harnessName: "TRAE CLI",
          account: { directoryAccountId: "adopted", creditBalance: { amount: 486.84 } },
        };
      },
    };
    const control = installRendererRailQuota({
      ownerWindow: window,
      locale: "zh-CN",
      staggerDelayMs: 0,
      refreshIntervalMs: 0,
      getAccountClient: () => client,
      onOpenAccounts: vi.fn(),
    });
    try {
      const popover = () =>
        document.querySelector<HTMLElement>("[data-codexplus-rail-quota-popover]")!;
      await vi.waitFor(() =>
        expect(
          footer.querySelector('button[data-rail-quota-harness="deepseek-harness"]'),
        ).not.toBeNull(),
      );
      footer
        .querySelector<HTMLButtonElement>('button[data-rail-quota-harness="deepseek-harness"]')!
        .click();
      await vi.waitFor(() => {
        expect(popover().textContent).toContain("CNY 33.02");
        expect(popover().textContent).not.toContain("正在获取额度");
        expect(popover().textContent).not.toContain("本机配置");
      });
      footer
        .querySelector<HTMLButtonElement>('button[data-rail-quota-harness="trae-cli"]')!
        .click();
      await vi.waitFor(() => {
        expect(popover().textContent).toContain("486.84");
        expect(popover().textContent).not.toContain("正在获取额度");
      });
    } finally {
      control.dispose();
    }
  });

  it("opens the current Codex quota with reset cards and keeps popover actions after a redraw", async () => {
    document.body.innerHTML = `
      <nav>
        <div data-sidebar-nav-list>
          <button data-sidebar-destination="builtin:space">Space</button>
        </div>
      </nav>
    `;
    document.querySelector("nav")!.getBoundingClientRect = () => ({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      bottom: 800,
      right: 320,
      width: 320,
      height: 800,
      toJSON() {},
    });
    const resetsAt = new Date(Date.now() + 6 * 86_400_000).toISOString();
    const expiresAt = new Date(Date.now() + 13 * 86_400_000).toISOString();
    const inspectCodexAccountUsage = vi.fn(async () => ({
      accountId: "acc",
      usage: null,
      freshness: "live" as const,
      observedAt: new Date().toISOString(),
      accountCredits: {
        usedPercent: 17,
        periodType: "seven_day" as const,
        resetsAt,
        resetCredits: {
          availableCount: 1,
          nextExpiresAt: expiresAt,
          expiresAt: [expiresAt],
        },
        productUsage: [
          {
            product: "5-hour",
            usagePercent: 0,
            periodType: "five_hour" as const,
          },
        ],
      },
    }));
    const onOpenAccounts = vi.fn();
    const client = {
      listCodexAccounts: async () => ({
        version: 2 as const,
        currentAccountId: "acc",
        phase: "ready" as const,
        revision: 1,
        accounts: [{ accountId: "acc", label: "Codex", planType: "plus" as const }],
      }),
      inspectCodexAccountUsage,
      listHarnessAccounts: async () => ({
        accounts: [
          {
            harnessId: harnessIdSchema.parse("antigravity"),
            harnessName: "Antigravity CLI",
            credits: { usedPercent: 20, periodType: "five_hour" as const },
          },
        ],
      }),
    };
    const control = installRendererRailQuota({
      ownerWindow: window,
      locale: "zh-CN",
      staggerDelayMs: 0,
      refreshIntervalMs: 0,
      getAccountClient: () => client,
      onOpenAccounts,
    });
    try {
      await vi.waitFor(() => {
        expect(document.querySelector("[data-rail-quota-codex]")).not.toBeNull();
      });
      const codex = document.querySelector<HTMLButtonElement>("[data-rail-quota-codex]")!;
      const harness = document.querySelector<HTMLButtonElement>("[data-rail-quota-harness]")!;
      expect(
        codex.compareDocumentPosition(harness) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      codex.click();
      const popover = document.querySelector("[data-codexplus-rail-quota-popover]")!;
      expect(popover.textContent).toContain("Codex · Plus");
      expect(popover.textContent).toContain("本周");
      expect(popover.textContent).toContain("5 小时");
      expect(codex.title).toContain("83%");
      const monitor = popover.querySelector<HTMLSelectElement>(
        'select[data-rail-quota-monitor="codex"]',
      )!;
      expect(monitor.value).toBe("");
      const fiveHour = [...monitor.options].find((option) => option.textContent === "5 小时")!;
      monitor.value = fiveHour.value;
      monitor.dispatchEvent(new Event("change"));
      expect(document.querySelector<HTMLButtonElement>("[data-rail-quota-codex]")!.title).toContain(
        "100%",
      );
      expect(readPersistedRailQuotaState(window.localStorage).codexMonitorWindow).toBe("five_hour");
      expect(document.querySelector("[data-codexplus-rail-quota-popover]")?.textContent).toContain(
        "监控中",
      );
      expect(popover.textContent).toContain("后重置");
      expect(popover.textContent).toContain("可用重置卡 1 张");
      expect(popover.textContent).toContain("过期");
      expect(popover.textContent).not.toContain("使用");
      const refresh = popover.querySelector<HTMLButtonElement>('button[aria-label="刷新额度"]')!;
      refresh.click();
      await vi.waitFor(() => {
        expect(inspectCodexAccountUsage).toHaveBeenCalledWith({ accountId: "acc", refresh: true });
      });

      harness.click();
      const manage = [...popover.querySelectorAll("button")].find((button) =>
        button.textContent?.includes("管理账号"),
      )!;
      manage.dispatchEvent(new Event("pointerup", { bubbles: true }));
      expect(onOpenAccounts).toHaveBeenCalledOnce();
    } finally {
      control.dispose();
    }
  });
});
