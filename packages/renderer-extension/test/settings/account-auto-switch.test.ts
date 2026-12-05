// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { harnessIdSchema } from "@codexhost/shared-contracts";

import {
  executeAccountAutoSwitch,
  isAccountCreditsExhausted,
  readAccountAutoSwitchConfig,
  type AccountAutoSwitchConfig,
} from "../../src/settings/account-auto-switch.js";
import { mountAccountAutoSwitchCard } from "../../src/settings/account-auto-switch-card.js";

describe("Account auto-switch on quota exhaustion", () => {
  it("detects real exhaustion without false-triggering on zero-cap buckets or expired resets", () => {
    const now = Date.parse("2026-12-03T12:00:00.000Z");

    // Codex 100% used with future reset -> exhausted.
    expect(
      isAccountCreditsExhausted(
        { usedPercent: 100, periodType: "seven_day", resetsAt: "2026-12-10T12:00:00.000Z" },
        null,
        now,
      ),
    ).toBe(true);

    // Expired reset timestamp -> awaiting refresh, NOT exhausted.
    expect(
      isAccountCreditsExhausted(
        { usedPercent: 100, periodType: "five_hour", resetsAt: "2026-12-03T10:00:00.000Z" },
        null,
        now,
      ),
    ).toBe(false);

    // Qoder CN 0/0 Plan credits + 400/400 Add-on credits -> NOT exhausted.
    expect(
      isAccountCreditsExhausted(
        {
          usedPercent: 100,
          periodType: "unknown",
          used: 0,
          limit: 0,
          unit: "credits",
          productUsage: [
            { product: "Add-on credits", usagePercent: 0, used: 0, limit: 400, unit: "credits" },
          ],
        },
        null,
        now,
      ),
    ).toBe(false);

    // Antigravity scoped model groups: Gemini exhausted, Claude still 100% remaining.
    const scopedCredits = {
      usedPercent: 100,
      periodType: "five_hour" as const,
      scope: { id: "gemini", label: "Gemini 模型" },
      resetsAt: "2026-12-03T15:00:00.000Z",
      productUsage: [
        {
          product: "Claude",
          usagePercent: 0,
          periodType: "five_hour" as const,
          scope: { id: "claude-gpt", label: "Claude 与 GPT 模型" },
        },
      ],
    };
    expect(isAccountCreditsExhausted(scopedCredits, "gemini-2.5-pro", now)).toBe(true);
    expect(isAccountCreditsExhausted(scopedCredits, "claude-sonnet-4.5", now)).toBe(false);
  });

  it("rotates to the highest-remaining signed-in account within the same Harness first", async () => {
    const selectHarnessDirectoryAccount = vi.fn(async () => ({ groups: [] }));
    const config: AccountAutoSwitchConfig = {
      enabled: true,
      sameHarnessFirst: true,
      rules: [],
    };
    const outcome = await executeAccountAutoSwitch({
      sourceAgent: "antigravity",
      credits: { usedPercent: 100, periodType: "five_hour" },
      config,
      client: {
        listHarnessAccountDirectory: async () => ({
          groups: [
            {
              harnessId: harnessIdSchema.parse("antigravity"),
              harnessName: "Antigravity CLI",
              addMode: "login",
              accounts: [
                { id: "acct-1", label: "first@gmail.com", signedIn: true, current: true },
                { id: "acct-2", label: "second@gmail.com", signedIn: true, current: false },
                { id: "acct-3", label: "third@gmail.com", signedIn: true, current: false },
              ],
            },
          ],
        }),
        inspectHarnessAccount: async () => ({
          harnessId: harnessIdSchema.parse("antigravity"),
          harnessName: "Antigravity CLI",
          account: {
            email: "first@gmail.com",
            credits: { usedPercent: 100, periodType: "five_hour" },
          },
          accounts: [
            {
              email: "first@gmail.com",
              credits: { usedPercent: 100, periodType: "five_hour" },
            },
            {
              email: "second@gmail.com",
              credits: { usedPercent: 75, periodType: "five_hour" },
            },
            {
              email: "third@gmail.com",
              credits: { usedPercent: 10, periodType: "five_hour" },
            },
          ],
        }),
        selectHarnessDirectoryAccount,
      },
    });

    expect(outcome).toEqual({
      status: "switched",
      kind: "same-harness",
      sourceAgent: "antigravity",
      targetAgent: "antigravity",
      targetAccountId: "acct-3",
      targetAccountLabel: "third@gmail.com",
      switchedActiveComposer: true,
    });
    expect(selectHarnessDirectoryAccount).toHaveBeenCalledWith({
      harnessId: "antigravity",
      accountId: "acct-3",
    });
  });

  it("switches across Agents from Codex to a specific Antigravity account per rule", async () => {
    const selectHarnessDirectoryAccount = vi.fn(async () => ({ groups: [] }));
    const switchComposerAgent = vi.fn(async () => true);
    const config: AccountAutoSwitchConfig = {
      enabled: true,
      sameHarnessFirst: true,
      rules: [
        {
          id: "r1",
          sourceAgent: "codex",
          targetAgent: "antigravity",
          targetAccountId: "acct-2",
        },
      ],
    };

    const outcome = await executeAccountAutoSwitch({
      sourceAgent: "codex",
      credits: { usedPercent: 100, periodType: "seven_day" },
      config,
      client: {
        listHarnessAccountDirectory: async () => ({
          groups: [
            {
              harnessId: harnessIdSchema.parse("antigravity"),
              harnessName: "Antigravity CLI",
              addMode: "login",
              accounts: [
                { id: "acct-1", label: "first@gmail.com", signedIn: true, current: true },
                { id: "acct-2", label: "jeremy@gmail.com", signedIn: true, current: false },
              ],
            },
          ],
        }),
        inspectHarnessAccount: async () => ({
          harnessId: harnessIdSchema.parse("antigravity"),
          harnessName: "Antigravity CLI",
          account: {
            email: "jeremy@gmail.com",
            credits: { usedPercent: 20, periodType: "five_hour" },
          },
        }),
        selectHarnessDirectoryAccount,
      },
      switchComposerAgent,
    });

    expect(outcome).toEqual({
      status: "switched",
      kind: "cross-agent",
      sourceAgent: "codex",
      targetAgent: "antigravity",
      targetAccountId: "acct-2",
      targetAccountLabel: "jeremy@gmail.com",
      switchedActiveComposer: true,
    });
    expect(selectHarnessDirectoryAccount).toHaveBeenCalledWith({
      harnessId: "antigravity",
      accountId: "acct-2",
    });
    expect(switchComposerAgent).toHaveBeenCalledWith("antigravity");
  });

  it("reports all-exhausted with earliest reset time when every fallback account is also at 0%", async () => {
    const now = Date.parse("2026-12-03T12:00:00.000Z");
    const outcome = await executeAccountAutoSwitch({
      sourceAgent: "antigravity",
      credits: {
        usedPercent: 100,
        periodType: "five_hour",
        resetsAt: "2026-12-03T18:00:00.000Z",
      },
      config: { enabled: true, sameHarnessFirst: true, rules: [] },
      nowMs: now,
      client: {
        listHarnessAccountDirectory: async () => ({
          groups: [
            {
              harnessId: harnessIdSchema.parse("antigravity"),
              harnessName: "Antigravity CLI",
              addMode: "login",
              accounts: [
                { id: "acct-1", label: "first@gmail.com", signedIn: true, current: true },
                { id: "acct-2", label: "second@gmail.com", signedIn: true, current: false },
              ],
            },
          ],
        }),
        inspectHarnessAccount: async () => ({
          harnessId: harnessIdSchema.parse("antigravity"),
          harnessName: "Antigravity CLI",
          account: {
            email: "first@gmail.com",
            credits: {
              usedPercent: 100,
              periodType: "five_hour",
              resetsAt: "2026-12-03T18:00:00.000Z",
            },
          },
          accounts: [
            {
              email: "first@gmail.com",
              credits: {
                usedPercent: 100,
                periodType: "five_hour",
                resetsAt: "2026-12-03T18:00:00.000Z",
              },
            },
            {
              email: "second@gmail.com",
              credits: {
                usedPercent: 100,
                periodType: "five_hour",
                resetsAt: "2026-12-03T14:30:00.000Z",
              },
            },
          ],
        }),
        selectHarnessDirectoryAccount: vi.fn(async () => ({ groups: [] })),
      },
    });

    expect(outcome).toEqual({
      status: "all-exhausted",
      sourceAgent: "antigravity",
      earliestResetAt: "2026-12-03T14:30:00.000Z",
    });
  });

  it("persists toggle and cross-agent rule edits from the settings card", () => {
    const store = new Map<string, string>();
    const memoryStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    } as Storage;

    const card = mountAccountAutoSwitchCard(document, "zh-CN", memoryStorage);
    card.update({
      agents: [
        { id: "codex", name: "Codex" },
        { id: "antigravity", name: "Antigravity CLI" },
      ],
      directoryGroups: [
        {
          harnessId: harnessIdSchema.parse("antigravity"),
          harnessName: "Antigravity CLI",
          addMode: "login",
          accounts: [
            { id: "acct-1", label: "first@gmail.com", signedIn: true, current: true },
            { id: "acct-2", label: "second@gmail.com", signedIn: true, current: false },
          ],
        },
      ],
    });

    const toggle = card.root.querySelector<HTMLButtonElement>('[role="switch"]')!;
    toggle.click();
    expect(readAccountAutoSwitchConfig(memoryStorage).enabled).toBe(true);

    const addBtn = card.root.querySelector<HTMLButtonElement>(
      '[data-auto-switch-action="add-rule"]',
    )!;
    addBtn.click();
    const selects = card.root.querySelectorAll<HTMLSelectElement>("select");
    expect(selects).toHaveLength(3);
    // Select specific target account acct-2 on Antigravity.
    selects[2]!.value = "acct-2";
    selects[2]!.dispatchEvent(new Event("change"));

    const saved = readAccountAutoSwitchConfig(memoryStorage);
    expect(saved.rules).toHaveLength(1);
    expect(saved.rules[0]).toMatchObject({
      sourceAgent: "codex",
      targetAgent: "antigravity",
      targetAccountId: "acct-2",
    });
  });
});
