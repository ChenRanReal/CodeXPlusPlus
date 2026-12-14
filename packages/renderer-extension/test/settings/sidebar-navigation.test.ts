// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { harnessIdSchema } from "@codexplus/shared-contracts";

import { attachRendererSettingsRailPage } from "../../src/settings/rail-page.js";
import { installRendererRailQuota, RAIL_QUOTA_ATTRIBUTE } from "../../src/settings/rail-quota.js";
import { installRendererSettingsRailTrigger } from "../../src/settings/trigger.js";

function show(element: HTMLElement, right = 450): void {
  element.getBoundingClientRect = () => ({
    x: 0,
    y: 36,
    top: 36,
    left: 0,
    bottom: 900,
    right,
    width: right,
    height: 864,
    toJSON() {},
  });
}

function sidebarDocument(): HTMLElement {
  document.body.innerHTML = `
    <nav id="sidebar">
      <div data-sidebar-nav-list>
        <button data-sidebar-destination="builtin:orbit:one">新聊天</button>
      </div>
      <div data-app-action-sidebar-scroll>
        <div id="destinations" data-sidebar-nav-list>
          <button data-sidebar-destination="builtin:space">资料空间</button>
          <button data-sidebar-destination="builtin:sites">站点</button>
          <button type="button">更多</button>
        </div>
      </div>
    </nav>
  `;
  const nav = document.querySelector<HTMLElement>("#sidebar")!;
  show(nav);
  return nav;
}

describe("sidebar navigation host", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("places settings and the task board after the sidebar destinations", () => {
    sidebarDocument();
    const board = document.createElement("button");
    board.title = "任务看板";
    board.setAttribute("aria-label", "任务看板");
    const trigger = installRendererSettingsRailTrigger({
      available: true,
      precedingButtons: [board],
      onOpen() {},
    });

    const list = document.querySelector<HTMLElement>("#destinations")!;
    expect(board.parentElement).toBe(list);
    expect(trigger.root?.parentElement).toBe(list);
    expect(board.nextElementSibling).toBe(trigger.root);
    expect(list.lastElementChild).toBe(trigger.root);
    expect(board.style.width).toBe("100%");
    expect(board.style.display).toBe("inline-flex");
    expect(board.textContent).toContain("任务看板");
    const settingsButton = trigger.root?.querySelector("button");
    expect(settingsButton?.style.width).toBe("100%");
    expect(settingsButton?.textContent).toContain("CodeX++ settings");
    trigger.dispose();
  });

  it("keeps the narrow rail when Desktop still renders it", () => {
    document.body.innerHTML = `
      <nav id="rail" data-app-navigation-rail="true">
        <div id="column"><button data-sidebar-destination="builtin:home">Home</button></div>
      </nav>
      <nav id="sidebar">
        <div data-sidebar-nav-list>
          <button data-sidebar-destination="builtin:space">资料空间</button>
          <button data-sidebar-destination="builtin:sites">站点</button>
        </div>
      </nav>
    `;
    show(document.querySelector<HTMLElement>("#rail")!, 52);
    show(document.querySelector<HTMLElement>("#sidebar")!);
    const trigger = installRendererSettingsRailTrigger({ available: true, onOpen() {} });
    expect(trigger.root?.parentElement?.id).toBe("column");
    expect(trigger.root?.querySelector("button")?.style.width).toBe("36px");
    trigger.dispose();
  });

  it("anchors the settings page to the sidebar's right edge", () => {
    const nav = sidebarDocument();
    const surface = document.createElement("div");
    document.body.append(surface);
    const page = attachRendererSettingsRailPage({
      ownerDocument: document,
      surface,
      onNavigateAway() {},
    });
    expect(nav.hasAttribute("data-codexplus-settings-open")).toBe(true);
    expect(surface.style.getPropertyValue("--codexplus-settings-rail-right")).toBe("450px");
    page.dispose();
    expect(nav.hasAttribute("data-codexplus-settings-open")).toBe(false);
  });

  it("mounts quota rings at the end of the sidebar destination list", async () => {
    sidebarDocument();
    const control = installRendererRailQuota({
      ownerWindow: window,
      locale: "zh-CN",
      refreshIntervalMs: 60_000,
      getAccountClient: () => ({
        listCodexAccounts: async () => ({
          version: 2 as const,
          phase: "ready" as const,
          revision: 1,
          accounts: [],
          currentAccountId: null,
        }),
        listHarnessAccounts: vi.fn(async () => ({
          accounts: [
            {
              harnessId: harnessIdSchema.parse("antigravity"),
              harnessName: "Antigravity CLI",
              email: "first@gmail.com",
              credits: { usedPercent: 61, periodType: "five_hour" as const },
            },
          ],
        })),
      }),
      onOpenAccounts() {},
    });

    await new Promise((resolve) => setTimeout(resolve, 25));

    const list = document.querySelector<HTMLElement>("#destinations")!;
    const rings = list.querySelector<HTMLElement>(`[${RAIL_QUOTA_ATTRIBUTE}]`);
    expect(rings).not.toBeNull();
    expect(list.lastElementChild).toBe(rings);
    expect(rings?.style.flexDirection).toBe("row");
    expect(rings?.querySelectorAll("button[data-rail-quota-harness]")).toHaveLength(1);
    control.dispose();
    expect(list.querySelector(`[${RAIL_QUOTA_ATTRIBUTE}]`)).toBeNull();
  });
});
