import { productBuildStamp } from "../product-build.js";
import { createRendererSettingsBrandGlyph } from "./icons.js";
import {
  DEFAULT_RENDERER_SETTINGS_MESSAGES,
  type RendererSettingsMessages,
} from "./localization.js";
import {
  findNavigationHost,
  findSidebarDestinationList,
  type NavigationHostLayout,
} from "./navigation-host.js";

export const SETTINGS_TRIGGER_ATTRIBUTE = "data-codexhost-settings-trigger";
const SETTINGS_RAIL_SELECTOR = "nav[data-app-navigation-rail]";
const SETTINGS_RAIL_DESTINATION_SELECTOR = "[data-sidebar-destination]";
const NAV_ROW_LABEL_ATTRIBUTE = "data-codexhost-nav-label";
const RAIL_QUOTA_ATTRIBUTE = "data-codexhost-rail-quota";
const UPDATE_ACCENT = "#3b82f6";
const RAIL_ICON_COLOR = "var(--color-text-secondary-ghost, rgba(26, 28, 31, 0.5))";
const RAIL_ICON_HOVER_COLOR = "var(--color-text-secondary-ghost-hover, #1a1c1f)";
const RAIL_ICON_HOVER_BACKGROUND =
  "var(--color-background-secondary-ghost-hover, rgba(26, 28, 31, 0.05))";

export interface RendererSettingsTriggerControl {
  root: HTMLElement;
  button: HTMLButtonElement;
  setUpdateAvailable(available: boolean): void;
  setSelected(selected: boolean): void;
  dispose(): void;
}

export interface RendererSettingsRailTriggerControl {
  readonly root: HTMLElement | null;
  refresh(): boolean;
  setUpdateAvailable(available: boolean): void;
  setSelected(selected: boolean): void;
  dispose(): void;
}

interface RendererSettingsRailInsertionPoint {
  parent: HTMLElement;
  before: ChildNode | null;
  layout: NavigationHostLayout;
}

export interface RendererSettingsContractInspection {
  railCount: number;
  visibleRailCount: number;
  insertionPointCount: number;
}

function isVisible(element: Element): boolean {
  const bounds = element.getBoundingClientRect();
  return bounds.width > 0 && bounds.height > 0;
}

function hasDestination(element: Element): boolean {
  return (
    element.matches(SETTINGS_RAIL_DESTINATION_SELECTOR) ||
    element.querySelector(SETTINGS_RAIL_DESTINATION_SELECTOR) !== null
  );
}

/**
 * Append to the scrolling destination column, after More and pinned plugins.
 * Stay outside the native plugin drag/reorder container. The column remains
 * available even when Codex omits the empty plugin list and its divider.
 */
function findRailInsertionPoint(rail: HTMLElement): RendererSettingsRailInsertionPoint | null {
  const column = [...rail.children].find(hasDestination) as HTMLElement | undefined;
  return column ? { parent: column, before: null, layout: "rail" } : null;
}

function sidebarHosts(ownerDocument: Document): HTMLElement[] {
  if (typeof ownerDocument.querySelectorAll !== "function") return [];
  return [...ownerDocument.querySelectorAll<HTMLElement>("nav")].filter(
    (nav) =>
      !nav.hasAttribute("data-app-navigation-rail") &&
      nav.querySelector(SETTINGS_RAIL_DESTINATION_SELECTOR) !== null,
  );
}

export function inspectRendererSettingsContract(
  ownerDocument: Document = document,
): RendererSettingsContractInspection {
  const rails = [
    ...(typeof ownerDocument.querySelectorAll === "function"
      ? ownerDocument.querySelectorAll<HTMLElement>(SETTINGS_RAIL_SELECTOR)
      : []),
    ...sidebarHosts(ownerDocument),
  ];
  const visibleRails = rails.filter(isVisible);
  return {
    railCount: rails.length,
    visibleRailCount: visibleRails.length,
    insertionPointCount: visibleRails.filter((rail) =>
      rail.hasAttribute("data-app-navigation-rail")
        ? findRailInsertionPoint(rail) !== null
        : findSidebarDestinationList(rail) !== null,
    ).length,
  };
}

function findRendererSettingsRailInsertionPoint(
  ownerDocument: Document,
): RendererSettingsRailInsertionPoint | null {
  const host = findNavigationHost(ownerDocument);
  if (!host) return null;
  if (host.layout === "rail") return findRailInsertionPoint(host.element);
  const list = findSidebarDestinationList(host.element);
  if (!list) return null;
  const quota = [...list.children].find(
    (child) => child instanceof HTMLElement && child.hasAttribute(RAIL_QUOTA_ATTRIBUTE),
  );
  return { parent: list, before: quota ?? null, layout: "sidebar" };
}

function applyNavigationControlLayout(
  button: HTMLElement,
  layout: NavigationHostLayout,
  label: string,
): void {
  const existing = button.querySelector<HTMLElement>(`[${NAV_ROW_LABEL_ATTRIBUTE}]`);
  button.style.display = "inline-flex";
  button.style.alignItems = "center";
  if (layout === "rail") {
    button.style.width = "36px";
    button.style.height = "36px";
    button.style.justifyContent = "center";
    button.style.padding = "0";
    button.style.gap = "0";
    button.style.marginInline = "auto";
    button.dataset.codexhostNavLayout = "rail";
    existing?.remove();
    return;
  }
  button.style.width = "100%";
  button.style.height = "30px";
  button.style.justifyContent = "flex-start";
  button.style.padding = "0 8px";
  button.style.gap = "8px";
  button.style.marginInline = "0";
  button.style.borderRadius = "10px";
  button.style.fontSize = "13px";
  button.style.fontWeight = "430";
  button.dataset.codexhostNavLayout = "sidebar";
  const sample = button.ownerDocument.querySelector<HTMLElement>(
    SETTINGS_RAIL_DESTINATION_SELECTOR,
  );
  const sampleColor = sample
    ? button.ownerDocument.defaultView?.getComputedStyle(sample).color
    : "";
  if (sampleColor) button.style.color = sampleColor;
  const icon = button.querySelector("svg");
  if (icon) {
    icon.setAttribute("width", "16");
    icon.setAttribute("height", "16");
    icon.style.flex = "0 0 16px";
  }
  let text = existing;
  if (!text) {
    text = button.ownerDocument.createElement("span");
    text.setAttribute(NAV_ROW_LABEL_ATTRIBUTE, "");
    text.style.fontSize = "13px";
    text.style.lineHeight = "18px";
    text.style.overflow = "hidden";
    text.style.textOverflow = "ellipsis";
    text.style.whiteSpace = "nowrap";
    button.append(text);
  }
  text.textContent = label;
}

export function mountRendererSettingsTrigger(
  triggerId: string,
  available: boolean,
  onOpen: (opener: HTMLButtonElement, pageId?: "updates") => void,
  ownerDocument: Document = document,
  messages: RendererSettingsMessages = DEFAULT_RENDERER_SETTINGS_MESSAGES,
): RendererSettingsTriggerControl {
  const root = ownerDocument.createElement("div");
  root.setAttribute(SETTINGS_TRIGGER_ATTRIBUTE, triggerId);
  root.style.display = "flex";
  root.style.alignItems = "center";
  root.style.justifyContent = "center";
  root.style.flex = "0 0 auto";

  // Matches the rail's native 36px ghost icon buttons and their color tokens.
  const button = ownerDocument.createElement("button");
  button.type = "button";
  button.disabled = !available;
  button.setAttribute("aria-label", messages.openSettings);
  button.style.position = "relative";
  button.style.display = "inline-flex";
  button.style.alignItems = "center";
  button.style.justifyContent = "center";
  button.style.width = "36px";
  button.style.height = "36px";
  button.style.padding = "0";
  button.style.border = "0";
  button.style.borderRadius = "12.5px";
  button.style.setProperty("corner-shape", "superellipse(1.5)");
  button.style.background = "transparent";
  button.style.color = RAIL_ICON_COLOR;
  button.style.cursor = available ? "pointer" : "not-allowed";
  button.style.opacity = available ? "1" : "0.5";
  button.style.outlineOffset = "2px";
  button.append(createRendererSettingsBrandGlyph(22));

  const updateBadge = ownerDocument.createElement("span");
  updateBadge.setAttribute("aria-hidden", "true");
  updateBadge.style.position = "absolute";
  updateBadge.style.top = "5px";
  updateBadge.style.right = "5px";
  updateBadge.style.width = "8px";
  updateBadge.style.height = "8px";
  updateBadge.style.borderRadius = "50%";
  // One accent that reads on both light and dark rails; the tooltip carries the wording.
  updateBadge.style.background = UPDATE_ACCENT;
  updateBadge.style.display = "none";
  button.append(updateBadge);

  let updateAvailable = false;
  const buildStamp = productBuildStamp();
  const renderTitle = (): void => {
    const title = !available
      ? messages.settingsUnavailableTitle
      : updateAvailable
        ? `${messages.settingsButtonTitle} · ${messages.updateAvailable}`
        : messages.settingsButtonTitle;
    const accessible = !available ? messages.settingsUnavailableTitle : messages.openSettings;
    button.title = buildStamp ? `${title} · ${buildStamp}` : title;
    button.setAttribute("aria-label", buildStamp ? `${accessible} · ${buildStamp}` : accessible);
  };
  renderTitle();

  let selected = false;
  let hovered = false;
  // Mirrors native rail destinations: selected and hovered share one treatment.
  const renderEmphasis = (): void => {
    const emphasized = selected || (hovered && !button.disabled);
    button.style.background = emphasized ? RAIL_ICON_HOVER_BACKGROUND : "transparent";
    button.style.color =
      button.dataset.codexhostNavLayout === "sidebar"
        ? emphasized
          ? RAIL_ICON_HOVER_COLOR
          : (button.ownerDocument.defaultView?.getComputedStyle(
              button.ownerDocument.querySelector(SETTINGS_RAIL_DESTINATION_SELECTOR) ?? button,
            ).color ?? RAIL_ICON_COLOR)
        : emphasized
          ? RAIL_ICON_HOVER_COLOR
          : RAIL_ICON_COLOR;
  };
  const onPointerEnter = (): void => {
    hovered = true;
    renderEmphasis();
  };
  const onPointerLeave = (): void => {
    hovered = false;
    renderEmphasis();
  };
  const onClick = (event: MouseEvent): void => {
    event.stopPropagation();
    if (button.disabled) return;
    if (updateAvailable) onOpen(button, "updates");
    else onOpen(button);
  };
  button.addEventListener("pointerenter", onPointerEnter);
  button.addEventListener("pointerleave", onPointerLeave);
  button.addEventListener("click", onClick);
  root.append(button);

  return {
    root,
    button,
    setUpdateAvailable(next) {
      updateAvailable = next;
      root.toggleAttribute("data-update-available", next);
      updateBadge.style.display = next ? "block" : "none";
      renderTitle();
    },
    setSelected(next) {
      selected = next;
      if (next) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
      renderEmphasis();
    },
    dispose() {
      button.removeEventListener("pointerenter", onPointerEnter);
      button.removeEventListener("pointerleave", onPointerLeave);
      button.removeEventListener("click", onClick);
      root.remove();
    },
  };
}

export function installRendererSettingsRailTrigger(options: {
  available: boolean;
  onOpen(opener: HTMLButtonElement, pageId?: "updates"): void;
  messages?: RendererSettingsMessages;
  ownerDocument?: Document;
  precedingButtons?: readonly HTMLElement[];
}): RendererSettingsRailTriggerControl {
  const ownerDocument = options.ownerDocument ?? document;
  let trigger: RendererSettingsTriggerControl | null = null;
  let updateAvailable = false;
  let selected = false;
  let disposed = false;

  const refresh = (): boolean => {
    if (disposed) return false;
    const insertionPoint = findRendererSettingsRailInsertionPoint(ownerDocument);
    if (!insertionPoint) {
      trigger?.root.remove();
      for (const button of options.precedingButtons ?? []) button.remove();
      return false;
    }
    if (!trigger) {
      for (const duplicate of ownerDocument.querySelectorAll(`[${SETTINGS_TRIGGER_ATTRIBUTE}]`)) {
        duplicate.remove();
      }
      trigger = mountRendererSettingsTrigger(
        "navigation-rail",
        options.available,
        options.onOpen,
        ownerDocument,
        options.messages,
      );
      trigger.setUpdateAvailable(updateAvailable);
      trigger.setSelected(selected);
    }
    trigger.root.style.width = insertionPoint.layout === "sidebar" ? "100%" : "";
    trigger.root.style.justifyContent = insertionPoint.layout === "sidebar" ? "stretch" : "center";
    applyNavigationControlLayout(
      trigger.button,
      insertionPoint.layout,
      options.messages?.settingsButtonTitle ??
        DEFAULT_RENDERER_SETTINGS_MESSAGES.settingsButtonTitle,
    );
    if (
      trigger.root.parentElement !== insertionPoint.parent ||
      trigger.root.nextSibling !== insertionPoint.before
    ) {
      insertionPoint.parent.insertBefore(trigger.root, insertionPoint.before);
    }
    let next = trigger.root;
    for (const button of [...(options.precedingButtons ?? [])].reverse()) {
      applyNavigationControlLayout(
        button,
        insertionPoint.layout,
        button.title || button.getAttribute("aria-label") || "",
      );
      if (button.parentElement !== insertionPoint.parent || button.nextSibling !== next)
        insertionPoint.parent.insertBefore(button, next);
      next = button;
    }
    return true;
  };

  refresh();
  return {
    get root() {
      return trigger?.root ?? null;
    },
    refresh,
    setUpdateAvailable(available) {
      updateAvailable = available;
      trigger?.setUpdateAvailable(available);
    },
    setSelected(next) {
      selected = next;
      trigger?.setSelected(next);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      trigger?.dispose();
      for (const button of options.precedingButtons ?? []) button.remove();
      trigger = null;
    },
  };
}
