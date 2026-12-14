import { applyRendererPopoverChrome } from "../renderer-usage-control.js";
import type { TaskBoardMessages } from "./task-board-messages.js";
import { summarizeTaskBoard, type TaskBoardCountCard } from "./task-board-summary.js";

const POPOVER_Z_INDEX = "2147483640";

const STATE_COLOR = {
  pending: "light-dark(#8b8f98, #727680)",
  running: "light-dark(#2563eb, #60a5fa)",
  review: "light-dark(#b45309, #fbbf24)",
  done: "light-dark(#15803d, #4ade80)",
} as const;

export function installTaskBoardRailStatus(options: {
  button: HTMLButtonElement;
  ownerDocument: Document;
  copy: TaskBoardMessages;
  openWindow(): string | undefined;
}): { update(cards: readonly TaskBoardCountCard[]): void; dispose(): void } {
  const { button, ownerDocument, copy, openWindow } = options;
  const badge = ownerDocument.createElement("span");
  badge.setAttribute("data-codexplus-task-board-badge", "");
  badge.style.position = "absolute";
  badge.style.top = "1px";
  badge.style.right = "1px";
  badge.style.display = "none";
  badge.style.alignItems = "center";
  badge.style.justifyContent = "center";
  badge.style.boxSizing = "border-box";
  badge.style.pointerEvents = "none";
  badge.style.border = "1.5px solid light-dark(#ffffff, #1e1f22)";
  button.append(badge);
  button.title = "";

  let popover: HTMLDivElement | undefined;
  let closeTimer: number | undefined;
  let windowError = "";
  let latest: readonly TaskBoardCountCard[] = [];
  let disposed = false;
  const view = ownerDocument.defaultView;

  const hidePopover = () => {
    if (closeTimer !== undefined) {
      view?.clearTimeout(closeTimer);
      closeTimer = undefined;
    }
    if (popover) popover.hidden = true;
  };

  const placePopover = () => {
    if (!popover || popover.hidden) return;
    const bounds = button.getBoundingClientRect();
    const width = popover.offsetWidth;
    const height = popover.offsetHeight;
    const margin = 8;
    const maxLeft = Math.max(margin, (view?.innerWidth ?? width) - width - margin);
    const maxTop = Math.max(margin, (view?.innerHeight ?? height) - height - margin);
    popover.style.left = `${Math.min(Math.max(margin, bounds.right + margin), maxLeft)}px`;
    popover.style.top = `${Math.min(Math.max(margin, bounds.top), maxTop)}px`;
  };

  const renderPopover = () => {
    if (disposed || !ownerDocument.body) return;
    if (!popover) {
      popover = ownerDocument.createElement("div");
      popover.hidden = true;
      popover.setAttribute("data-codexplus-task-board-status", "");
      popover.setAttribute("role", "dialog");
      popover.setAttribute("aria-label", copy.title);
      applyRendererPopoverChrome(popover);
      popover.style.position = "fixed";
      popover.style.zIndex = POPOVER_Z_INDEX;
      popover.style.minWidth = "196px";
      popover.style.padding = "10px 12px";
      popover.style.fontSize = "12px";
      popover.style.lineHeight = "1.4";
      popover.addEventListener("pointerenter", () => {
        if (closeTimer !== undefined) {
          view?.clearTimeout(closeTimer);
          closeTimer = undefined;
        }
      });
      popover.addEventListener("pointerleave", scheduleClose);
      ownerDocument.body.append(popover);
    }
    const summary = summarizeTaskBoard(latest);
    const panel = popover;
    panel.replaceChildren();
    if (summary.attention > 0) {
      const attention = ownerDocument.createElement("div");
      attention.style.display = "flex";
      attention.style.justifyContent = "space-between";
      attention.style.gap = "16px";
      attention.style.marginBottom = "8px";
      attention.style.fontWeight = "650";
      attention.style.color = STATE_COLOR.review;
      const label = ownerDocument.createElement("span");
      label.textContent = copy.attentionLabel;
      const count = ownerDocument.createElement("span");
      count.textContent = String(summary.attention);
      count.style.fontVariantNumeric = "tabular-nums";
      attention.append(label, count);
      panel.append(attention);
    }
    for (const state of ["pending", "running", "review", "done"] as const) {
      const row = ownerDocument.createElement("div");
      row.style.display = "flex";
      row.style.alignItems = "center";
      row.style.gap = "8px";
      row.style.padding = "3px 0";
      const swatch = ownerDocument.createElement("span");
      swatch.style.width = "8px";
      swatch.style.height = "8px";
      swatch.style.borderRadius = "999px";
      swatch.style.background = STATE_COLOR[state];
      swatch.style.flex = "none";
      const label = ownerDocument.createElement("span");
      label.textContent = copy[state];
      label.style.flex = "1";
      const count = ownerDocument.createElement("span");
      count.textContent = String(summary[state]);
      count.style.fontVariantNumeric = "tabular-nums";
      count.style.fontWeight = "650";
      row.append(swatch, label, count);
      panel.append(row);
    }
    const action = ownerDocument.createElement("button");
    action.type = "button";
    action.textContent = copy.openWindow;
    action.style.marginTop = "8px";
    action.style.width = "100%";
    action.style.padding = "6px 8px";
    action.style.border = "1px solid color-mix(in srgb, currentColor 16%, transparent)";
    action.style.borderRadius = "8px";
    action.style.background = "transparent";
    action.style.color = "inherit";
    action.style.font = "inherit";
    action.style.cursor = "pointer";
    action.onclick = () => {
      windowError = openWindow() ?? "";
      if (!windowError) hidePopover();
      else renderPopover();
    };
    panel.append(action);
    if (windowError) {
      const error = ownerDocument.createElement("p");
      error.textContent = windowError;
      error.style.margin = "8px 0 0";
      error.style.color = "light-dark(#c81e1e, #f87171)";
      panel.append(error);
    }
    panel.hidden = false;
    placePopover();
  };

  function scheduleClose() {
    if (closeTimer !== undefined) view?.clearTimeout(closeTimer);
    closeTimer = view?.setTimeout(() => {
      closeTimer = undefined;
      if (popover) popover.hidden = true;
    }, 180);
  }

  const onEnter = () => {
    if (closeTimer !== undefined) {
      view?.clearTimeout(closeTimer);
      closeTimer = undefined;
    }
    renderPopover();
  };

  button.addEventListener("pointerenter", onEnter);
  button.addEventListener("pointerleave", scheduleClose);
  button.addEventListener("click", hidePopover);
  view?.addEventListener("resize", placePopover);

  return {
    update(cards) {
      latest = cards;
      const summary = summarizeTaskBoard(cards);
      button.setAttribute("aria-label", copy.railLabel(summary.attention, summary.quietRunning));
      if (summary.attention > 0) {
        badge.hidden = false;
        badge.style.display = "inline-flex";
        badge.style.minWidth = "14px";
        badge.style.height = "14px";
        badge.style.padding = "0 3px";
        badge.style.borderRadius = "999px";
        badge.style.background = STATE_COLOR.review;
        badge.style.color = "light-dark(#ffffff, #1a1203)";
        badge.style.fontSize = "9px";
        badge.style.fontWeight = "700";
        badge.style.lineHeight = "14px";
        badge.textContent = summary.attention > 99 ? "99+" : String(summary.attention);
      } else if (summary.quietRunning > 0) {
        badge.hidden = false;
        badge.style.display = "block";
        badge.style.minWidth = "0";
        badge.style.width = "8px";
        badge.style.height = "8px";
        badge.style.padding = "0";
        badge.style.borderRadius = "999px";
        badge.style.background = STATE_COLOR.running;
        badge.style.fontSize = "0";
        badge.textContent = "";
      } else {
        badge.hidden = true;
        badge.style.display = "none";
        badge.textContent = "";
      }
      if (popover && !popover.hidden) renderPopover();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      hidePopover();
      button.removeEventListener("pointerenter", onEnter);
      button.removeEventListener("pointerleave", scheduleClose);
      button.removeEventListener("click", hidePopover);
      view?.removeEventListener("resize", placePopover);
      popover?.remove();
      badge.remove();
    },
  };
}
