// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { rendererSettingsMessages } from "../../src/settings/localization.js";
import { installRendererSettingsShell } from "../../src/settings/shell.js";

function installDialogPolyfill(): void {
  if (typeof HTMLDialogElement === "undefined") return;
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
      this.open = true;
      this.setAttribute("open", "");
    };
  }
  if (!HTMLDialogElement.prototype.close) {
    HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
      this.open = false;
      this.removeAttribute("open");
      this.dispatchEvent(new Event("close"));
    };
  }
}

afterEach(() => {
  window.__codexhostSettingsShellV1?.dispose();
  document.body.innerHTML = "";
});

describe("CodeX++ settings shell one-click restart", () => {
  it("opens a confirmation dialog and invokes restartHost on confirm", async () => {
    installDialogPolyfill();
    const restartHost = vi.fn(async () => ({ restarting: true as const }));
    const shell = installRendererSettingsShell(
      undefined,
      rendererSettingsMessages("zh-CN"),
      document,
      { getRestartClient: () => ({ restartHost }) },
    );
    shell.openSettings();

    const shadow = shell.root.shadowRoot!;
    const trigger = shadow.querySelector<HTMLButtonElement>("[data-codexhost-restart-button]");
    expect(trigger).not.toBeNull();
    expect(trigger?.textContent).toContain("重启 CodeX++");

    trigger?.click();
    const dialog = shadow.querySelector<HTMLDialogElement>("[data-codexhost-restart-dialog]");
    expect(dialog?.open).toBe(true);
    expect(dialog?.textContent).toContain("Host");

    const confirm = dialog?.querySelector<HTMLButtonElement>("[data-codexhost-restart-confirm]");
    confirm?.click();
    await Promise.resolve();

    expect(restartHost).toHaveBeenCalledTimes(1);
    expect(trigger?.disabled).toBe(true);
    expect(trigger?.hasAttribute("data-restarting")).toBe(true);
    expect(dialog?.querySelector('[role="status"]')?.textContent).toContain("正在重启");
  });

  it("shows an error and restores controls when restartHost fails", async () => {
    installDialogPolyfill();
    const restartHost = vi.fn(async () => {
      throw new Error("Launcher unavailable");
    });
    const shell = installRendererSettingsShell(
      undefined,
      rendererSettingsMessages("en"),
      document,
      { getRestartClient: () => ({ restartHost }) },
    );
    shell.openSettings();

    const shadow = shell.root.shadowRoot!;
    const trigger = shadow.querySelector<HTMLButtonElement>("[data-codexhost-restart-button]")!;
    trigger.click();
    const dialog = shadow.querySelector<HTMLDialogElement>("[data-codexhost-restart-dialog]")!;
    dialog.querySelector<HTMLButtonElement>("[data-codexhost-restart-confirm]")?.click();

    await vi.waitFor(() => {
      expect(dialog.querySelector('[role="alert"]')?.textContent).toBe("Launcher unavailable");
    });
    expect(trigger.disabled).toBe(false);
    expect(
      dialog.querySelector<HTMLButtonElement>("[data-codexhost-restart-confirm]")?.disabled,
    ).toBe(false);
  });
});
