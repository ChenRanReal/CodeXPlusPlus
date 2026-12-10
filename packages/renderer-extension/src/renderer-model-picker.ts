import {
  catalogModelForRef,
  harnessModelRefFromKey,
  harnessModelRefKey,
  sameHarnessModelRef,
} from "@codexhost/shared-contracts";
import createElement from "lucide/dist/esm/createElement.mjs";
import CircleAlert from "lucide/dist/esm/icons/circle-alert.mjs";
import RefreshCw from "lucide/dist/esm/icons/refresh-cw.mjs";
import {
  mountRendererModelFastControl,
  type RendererModelFastControl,
} from "./renderer-model-fast-control.js";
import type {
  HarnessContextWindowOption,
  HarnessContextWindowOptionId,
  HarnessModelCatalog,
  HarnessModelRef,
  HarnessThinkingOption,
  HarnessThinkingOptionId,
} from "@codexhost/shared-contracts";

import {
  HIDDEN_COMPOSER_ACCOUNT_PICKER,
  mountModelMenuAccountLayer,
  type ComposerAccountPickerView,
  type ModelMenuAccountLayer,
} from "./renderer-account-picker.js";
import {
  rendererModelPickerMainMenuPlacement,
  rendererModelPickerModelMenuPlacement,
  rendererModelPickerStandaloneModelMenuPlacement,
  RENDERER_MODEL_PICKER_MAIN_MENU_WIDTH,
  RENDERER_MODEL_PICKER_MODEL_MENU_MAX_HEIGHT,
  type RendererMenuPlacement,
} from "./renderer-model-picker-positioning.js";
import {
  applyRendererTriggerChipSqueezeRoot,
  applyRendererTriggerChipSqueezeTrigger,
  ensureRendererTriggerChipStyle,
  rendererModelTriggerMaxWidth,
  TRIGGER_CHIP_CLASS,
} from "./renderer-trigger-chip-style.js";

import { rendererHarnessMessages } from "./renderer-harness-localization.js";
import {
  modelFavoritesPending,
  readModelFavorites,
  writeModelFavorites,
} from "./renderer-model-favorites.js";
import {
  HARNESS_PREFERENCES_UPDATED_EVENT,
  rendererHarnessPreferenceGeneration,
} from "./renderer-harness-preferences.js";
import { createModelFavoriteIcon, ensureModelOptionStyle } from "./renderer-model-option-style.js";
import {
  mountRendererModelSelectionNotice,
  type RendererModelSelectionNotice,
} from "./renderer-model-selection-notice.js";
import type { RendererSettingsLocale } from "./settings/localization.js";

const MENU_CLASSES =
  "fixed z-50 overflow-hidden rounded-xl bg-token-dropdown-background/90 text-token-foreground shadow-lg backdrop-blur-xl";

const SEARCH_INPUT_CLASSES =
  "mb-1 w-full shrink-0 rounded-lg border border-token-border bg-token-dropdown-background/95 px-2 py-1.5 text-sm text-token-foreground outline-none placeholder:text-token-text-tertiary disabled:cursor-not-allowed disabled:opacity-40";

const OPTION_CLASSES =
  "flex w-full cursor-interaction items-center gap-2 rounded-lg px-2 py-2 text-left text-sm text-token-foreground outline-none enabled:hover:bg-token-list-hover-background enabled:active:bg-token-foreground/15 disabled:cursor-not-allowed disabled:opacity-40";

const HEADING_CLASSES = "px-2 pb-1 pt-1.5 text-sm text-token-text-tertiary";
const MODEL_SCROLLBAR_STYLE_ATTRIBUTE = "data-codexhost-model-picker-scrollbar";

export interface RendererModelControlView {
  status: "idle" | "waitingForAdapter" | "loading" | "ready" | "selecting" | "empty" | "error";
  refreshing?: boolean;
  catalog?: HarnessModelCatalog;
  selected?: HarnessModelRef;
  selectedThinkingOptionId?: HarnessThinkingOptionId;
  selectedContextWindowOptionId?: HarnessContextWindowOptionId;
  resolvedModelLabel?: string;
  thinkingSelectionSupported?: boolean;
  contextWindowSelectionSupported?: boolean;
  error?: string;
  /**
   * Which user choice Host rejected. Set only for a rejected Model, Thinking, or
   * Context Window selection, never when the catalog or Thread inspection failed to load.
   */
  selectionRejected?: "model" | "thinking" | "contextWindow";
  /** Unique per rejection, so repeating a rejected choice shows its notice again. */
  selectionErrorId?: number;
}

export interface RendererModelPickerPresentation {
  modelLabel: string;
  thinkingLabel?: string;
  contextWindowLabel?: string;
  resolvedModelLabel?: string;
  thinkingOptions: HarnessThinkingOption[];
  showThinkingSection: boolean;
  thinkingSelectionEnabled: boolean;
  contextWindowOptions: HarnessContextWindowOption[];
  showContextWindowSection: boolean;
  contextWindowSelectionEnabled: boolean;
}

interface ModelOptionControl {
  row: HTMLElement;
  favorite: HTMLButtonElement;
  label: string;
  button: HTMLButtonElement;
  check: HTMLElement;
  searchText: string;
}

interface ThinkingOptionControl {
  button: HTMLButtonElement;
  check: HTMLElement;
}

export interface RendererModelPickerControl {
  root: HTMLElement;
  fast: RendererModelFastControl;
  trigger: HTMLButtonElement;
  label: HTMLElement;
  thinkingLabel: HTMLElement;
  errorMark: HTMLElement;
  selectionNotice: RendererModelSelectionNotice;
  /** Newest `selectionErrorId` this control has presented (or skipped while its menu was open). */
  lastSelectionErrorId: number;
  menu: HTMLElement;
  modelMenu: HTMLElement;
  accountLayer: ModelMenuAccountLayer;
  accountView: ComposerAccountPickerView;
  modelButton: HTMLButtonElement;
  modelHeading: HTMLElement;
  refreshButton?: HTMLButtonElement;
  searchInput: HTMLInputElement;
  searchEmpty: HTMLElement;
  harnessId: string;
  favorites: Set<string>;
  options: Map<string, ModelOptionControl>;
  thinkingOptions: Map<string, ThinkingOptionControl>;
  contextWindowOptions: Map<string, ThinkingOptionControl>;
  close(): void;
  dispose(): void;
}

// A Composer remount inherits its previous Model view. New controls start from
// the newest rejection already presented, so a remount never replays a notice.
let latestPresentedSelectionErrorId = 0;

function popoverOpen(menu: HTMLElement): boolean {
  return menu.matches(":popover-open");
}

function ensureModelScrollbarStyle(ownerDocument: Document): void {
  if (ownerDocument.querySelector(`style[${MODEL_SCROLLBAR_STYLE_ATTRIBUTE}]`)) return;
  const style = ownerDocument.createElement("style");
  style.setAttribute(MODEL_SCROLLBAR_STYLE_ATTRIBUTE, "true");
  style.textContent = `
    [data-codexhost-model-scrollable] {
      scrollbar-width: thin;
      scrollbar-color: rgba(255, 255, 255, 0.28) transparent;
    }
    [data-codexhost-model-scrollable]::-webkit-scrollbar {
      width: 6px;
      height: 6px;
    }
    [data-codexhost-model-scrollable]::-webkit-scrollbar-track {
      background: transparent;
    }
    [data-codexhost-model-scrollable]::-webkit-scrollbar-thumb {
      min-height: 28px;
      border: 1px solid transparent;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.28);
      background-clip: padding-box;
    }
    [data-codexhost-model-scrollable]::-webkit-scrollbar-thumb:hover {
      background: rgba(255, 255, 255, 0.42);
      background-clip: padding-box;
    }
    [data-codexhost-model-scrollable]::-webkit-scrollbar-button {
      display: none;
      width: 0;
      height: 0;
    }
    [data-codexhost-refresh-models] {
      display: inline-grid;
      place-items: center;
      width: 28px;
      height: 28px;
      padding: 0;
      border: 0;
      border-radius: 6px;
      background: transparent;
      color: inherit;
      cursor: pointer;
    }
    [data-codexhost-refresh-models]:hover:not([aria-disabled="true"]) {
      background: var(--color-list-hover-background, color-mix(in srgb, currentColor 10%, transparent));
    }
    [data-codexhost-refresh-models]:focus-visible {
      outline: 2px solid currentColor;
      outline-offset: -2px;
    }
    [data-codexhost-refresh-models][aria-disabled="true"] {
      cursor: default;
      opacity: 0.65;
    }
    [data-codexhost-refresh-models][data-refreshing] > span {
      display: inline-flex;
      animation: codexhost-model-refresh-spin 0.9s linear infinite;
    }
    @keyframes codexhost-model-refresh-spin {
      to { transform: rotate(360deg); }
    }
    @media (prefers-reduced-motion: reduce) {
      [data-codexhost-refresh-models][data-refreshing] > span { animation: none; }
    }
  `;
  (ownerDocument.head ?? ownerDocument.documentElement).append(style);
}

export function thinkingOptionsForModel(
  catalog: HarnessModelCatalog | undefined,
  selected: HarnessModelRef | undefined,
): HarnessThinkingOption[] {
  const supported = catalogModelForRef(catalog, selected)?.supportedThinkingOptionIds;
  if (!supported) return [];
  return catalog?.thinkingOptions.filter((option) => supported.includes(option.id)) ?? [];
}

export function contextWindowOptionsForModel(
  catalog: HarnessModelCatalog | undefined,
  selected: HarnessModelRef | undefined,
): HarnessContextWindowOption[] {
  const supported = catalogModelForRef(catalog, selected)?.supportedContextWindowOptionIds;
  if (!supported || !catalog?.contextWindowOptions?.length) return [];
  return catalog.contextWindowOptions.filter((option) => supported.includes(option.id));
}

export function isRendererModelPickerDisabled(view: RendererModelControlView): boolean {
  return (
    view.status === "waitingForAdapter" ||
    view.status === "loading" ||
    view.status === "selecting" ||
    view.status === "empty" ||
    view.catalog === undefined
  );
}

/**
 * A Thread the Host already named keeps that Model on the button while a fresher
 * catalog is still being read. The menu stays disabled until that read settles.
 */
export function loadingModelViewKeepingSelection(input: {
  adapterReady: boolean;
  catalog?: HarnessModelCatalog;
  selected?: HarnessModelRef;
  selectedThinkingOptionId?: HarnessThinkingOptionId;
  resolvedModelLabel?: string;
}): RendererModelControlView {
  const status = input.adapterReady ? "loading" : "waitingForAdapter";
  const selectedModel = catalogModelForRef(input.catalog, input.selected);
  if (!input.catalog || !input.selected || !selectedModel) {
    return { status, thinkingSelectionSupported: false };
  }
  const thinkingId =
    input.selectedThinkingOptionId !== undefined &&
    selectedModel.supportedThinkingOptionIds?.includes(input.selectedThinkingOptionId)
      ? input.selectedThinkingOptionId
      : undefined;
  return {
    status,
    catalog: input.catalog,
    selected: input.selected,
    ...(thinkingId
      ? { selectedThinkingOptionId: thinkingId, thinkingSelectionSupported: true }
      : { thinkingSelectionSupported: false }),
    ...(input.resolvedModelLabel ? { resolvedModelLabel: input.resolvedModelLabel } : {}),
  };
}

/**
 * A first load that failed has no catalog to open. The trigger stays pressable
 * and retries that load instead, so the Composer is not left without a Model.
 */
export function canRetryRendererModelCatalog(view: RendererModelControlView): boolean {
  return view.status === "error" && view.catalog === undefined && view.refreshing !== true;
}

export function shouldCloseRendererModelPicker(view: RendererModelControlView): boolean {
  return isRendererModelPickerDisabled(view) && view.status !== "selecting";
}

function isTransientPickerState(view: RendererModelControlView): boolean {
  return view.status === "idle" || view.status === "loading";
}

/**
 * A rejected selection reverts the trigger to the confirmed choice, so the label
 * alone looks unchanged. Mark the trigger until the next selection or reload.
 */
export function rendererModelSelectionFailed(view: RendererModelControlView): boolean {
  return view.status === "error" && view.selectionRejected !== undefined && Boolean(view.error);
}

/** Only a rejection newer than the last presented one opens the notice; re-renders never do. */
export function shouldOpenRendererModelSelectionNotice(
  view: RendererModelControlView,
  lastPresentedErrorId: number,
): view is RendererModelControlView & { selectionErrorId: number } {
  return (
    rendererModelSelectionFailed(view) &&
    view.selectionErrorId !== undefined &&
    view.selectionErrorId > lastPresentedErrorId
  );
}

export function rendererModelSelectionNoticeContent(
  view: RendererModelControlView,
  locale: RendererSettingsLocale = "en",
): { heading: string; message: string } {
  const messages = rendererHarnessMessages(locale);
  return {
    heading:
      view.selectionRejected === "thinking"
        ? messages.thinkingSelectionRejected
        : view.selectionRejected === "contextWindow"
          ? messages.contextWindowSelectionRejected
          : messages.modelSelectionRejected,
    message: view.error ?? "",
  };
}

export function rendererModelPickerPresentation(
  view: RendererModelControlView,
): RendererModelPickerPresentation {
  const selectedModel = catalogModelForRef(view.catalog, view.selected);
  const thinkingOptions =
    view.thinkingSelectionSupported === false
      ? []
      : thinkingOptionsForModel(view.catalog, view.selected);
  const selectedThinking = thinkingOptions.find(({ id }) => id === view.selectedThinkingOptionId);
  const showThinkingSection =
    thinkingOptions.length > 0 &&
    !(thinkingOptions.length === 1 && thinkingOptions[0]?.id === "off");
  const contextWindowOptions =
    view.contextWindowSelectionSupported === true
      ? contextWindowOptionsForModel(view.catalog, view.selected)
      : [];
  const selectedContextWindow = contextWindowOptions.find(
    ({ id }) => id === view.selectedContextWindowOptionId,
  );
  const showContextWindowSection = contextWindowOptions.length > 1;
  const resolvedModelLabel = view.resolvedModelLabel ?? selectedModel?.resolvedModelLabel;
  let modelLabel = "Select model";
  if (selectedModel) modelLabel = selectedModel.label;
  else if (view.status === "waitingForAdapter" || view.status === "loading") {
    modelLabel = "Loading models...";
  } else if (view.status === "selecting") modelLabel = "Selecting...";
  else if (view.status === "empty") modelLabel = "No models";
  else if (view.status === "error") modelLabel = "Models unavailable";
  return {
    modelLabel,
    ...(resolvedModelLabel && resolvedModelLabel !== modelLabel ? { resolvedModelLabel } : {}),
    thinkingOptions,
    showThinkingSection,
    thinkingSelectionEnabled: thinkingOptions.length > 1,
    ...(showThinkingSection && selectedThinking ? { thinkingLabel: selectedThinking.label } : {}),
    contextWindowOptions,
    showContextWindowSection,
    contextWindowSelectionEnabled: contextWindowOptions.length > 1,
    ...(showContextWindowSection && selectedContextWindow
      ? { contextWindowLabel: selectedContextWindow.label }
      : {}),
  };
}

function positionMainMenu(control: RendererModelPickerControl): void {
  const triggerRect = control.trigger.getBoundingClientRect();
  const placement = rendererModelPickerMainMenuPlacement(
    triggerRect,
    { width: window.innerWidth, height: window.innerHeight },
    RENDERER_MODEL_PICKER_MAIN_MENU_WIDTH,
  );
  control.menu.style.setProperty("width", `${placement.width}px`, "important");
  control.menu.style.left = `${placement.left}px`;
  control.menu.style.maxWidth = `${placement.width}px`;
  control.menu.style.right = "auto";
  control.menu.style.top = "auto";
  control.menu.style.bottom = `${placement.bottom}px`;
}

function applySubmenuPlacement(submenu: HTMLElement, placement: RendererMenuPlacement): void {
  submenu.style.setProperty("width", `${placement.width}px`, "important");
  submenu.style.left = `${placement.left}px`;
  submenu.style.maxWidth = `${placement.width}px`;
  submenu.style.maxHeight = placement.maxHeight === undefined ? "" : `${placement.maxHeight}px`;
  submenu.style.right = "auto";
  submenu.style.top = placement.top === undefined ? "auto" : `${placement.top}px`;
  submenu.style.bottom = placement.bottom === undefined ? "auto" : `${placement.bottom}px`;
}

function positionAdvancedMenus(control: RendererModelPickerControl): void {
  positionMainMenu(control);
  positionModelMenu(control);
  if (control.accountLayer.isOpen()) positionAccountMenu(control);
}

function positionModelMenu(control: RendererModelPickerControl, standalone = false): void {
  const anchorRect = standalone
    ? control.trigger.getBoundingClientRect()
    : control.menu.getBoundingClientRect();
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  applySubmenuPlacement(
    control.modelMenu,
    standalone
      ? rendererModelPickerStandaloneModelMenuPlacement(anchorRect, viewport)
      : rendererModelPickerModelMenuPlacement(anchorRect, viewport),
  );
}

function positionAccountMenu(control: RendererModelPickerControl): void {
  applySubmenuPlacement(
    control.accountLayer.menu,
    rendererModelPickerModelMenuPlacement(control.menu.getBoundingClientRect(), {
      width: window.innerWidth,
      height: window.innerHeight,
    }),
  );
}

function placeAccountLayer(control: RendererModelPickerControl): void {
  const layer = control.accountLayer;
  if (!control.accountView.visible || !control.menu.contains(control.modelButton)) {
    layer.heading.remove();
    layer.button.remove();
    layer.divider.remove();
    return;
  }
  control.menu.insertBefore(layer.heading, control.modelButton);
  control.menu.insertBefore(layer.button, control.modelButton);
  control.menu.insertBefore(layer.divider, control.modelButton);
}

export function syncRendererModelTriggerClass(control: RendererModelPickerControl): void {
  // Keep codexhost controls independent from Codex's private utility classes.
  // Codex can rename or remove those between Desktop releases; our own
  // `TRIGGER_CHIP_CLASS` chrome (see renderer-trigger-chip-style.ts) does not.
  control.trigger.className = TRIGGER_CHIP_CLASS;
  applyRendererTriggerChipSqueezeTrigger(control.trigger);
  applyRendererTriggerChipSqueezeRoot(control.root, rendererModelTriggerMaxWidth());
}

function createCheck(): HTMLElement {
  const check = document.createElement("span");
  check.textContent = "\u2713";
  check.setAttribute("aria-hidden", "true");
  check.className = "w-4 shrink-0 text-token-text-secondary";
  check.style.width = "16px";
  check.style.flex = "none";
  return check;
}

function createHeading(text: string): HTMLElement {
  const heading = document.createElement("div");
  heading.textContent = text;
  heading.className = HEADING_CLASSES;
  heading.setAttribute("role", "presentation");
  return heading;
}

export function syncRendererLabelText(
  element: { textContent: string | null },
  text: string,
): boolean {
  if (element.textContent === text) return false;
  element.textContent = text;
  return true;
}

function applyModelSearchFilter(control: RendererModelPickerControl): void {
  const query = control.searchInput.value.trim().toLowerCase();
  let visibleCount = 0;
  for (const option of control.options.values()) {
    const matches = query.length === 0 || option.searchText.includes(query);
    option.row.hidden = !matches;
    option.row.style.display = matches ? "flex" : "none";
    if (matches) visibleCount += 1;
  }
  control.searchEmpty.hidden = query.length === 0 || visibleCount > 0;
}

function syncFavorite(option: ModelOptionControl, favorite: boolean): void {
  option.favorite.setAttribute("aria-pressed", String(favorite));
  const label = `${favorite ? "Unfavorite" : "Favorite"} ${option.label}`;
  option.favorite.setAttribute("aria-label", label);
  option.favorite.title = label;
}

function orderModelFavorites(control: RendererModelPickerControl): void {
  // Map iteration preserves the Harness catalog order within each partition.
  for (const favorite of [true, false]) {
    for (const [id, option] of control.options) {
      const isFavorite = control.favorites.has(id);
      syncFavorite(option, isFavorite);
      option.favorite.disabled = modelFavoritesPending(control.harnessId);
      if (isFavorite === favorite) control.modelMenu.append(option.row);
    }
  }
}

export function mountRendererModelPicker(
  composerId: string,
  onSelectModel: (modelId: string) => void,
  onSelectThinking: (thinkingOptionId: string) => void,
  onRefreshModels?: () => void,
  onSelectContextWindow?: (contextWindowOptionId: string) => void,
  onSelectAccount?: (accountId: string) => void,
  onOpenAccountMenu?: () => void,
): RendererModelPickerControl {
  ensureRendererTriggerChipStyle(document);
  ensureModelOptionStyle(document);

  const root = document.createElement("div");
  root.setAttribute("data-codexhost-model-control", composerId);
  root.className = "relative min-w-0";
  root.style.display = "none";
  applyRendererTriggerChipSqueezeRoot(root, rendererModelTriggerMaxWidth());

  const fast = mountRendererModelFastControl(document, onSelectModel);
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.setAttribute("aria-haspopup", "menu");
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("data-state", "closed");
  trigger.style.height = "28px";
  trigger.style.padding = "0 8px";
  trigger.style.gap = "4px";
  trigger.style.font = "400 13px/18px system-ui, sans-serif";
  trigger.style.letterSpacing = "0";
  trigger.className = TRIGGER_CHIP_CLASS;
  applyRendererTriggerChipSqueezeTrigger(trigger);

  const label = document.createElement("span");
  label.style.color = "inherit";
  label.style.flex = "1 1 auto";
  label.style.minWidth = "0";
  label.style.overflow = "hidden";
  label.style.textOverflow = "ellipsis";
  label.style.whiteSpace = "nowrap";

  const thinkingLabel = document.createElement("span");
  thinkingLabel.dataset.codexhostModelThinking = "";
  thinkingLabel.style.color = "var(--color-text-tertiary, #8f8f8f)";
  thinkingLabel.style.flex = "0 1 auto";
  thinkingLabel.style.maxWidth = "110px";
  thinkingLabel.style.overflow = "hidden";
  thinkingLabel.style.textOverflow = "ellipsis";
  thinkingLabel.style.whiteSpace = "nowrap";
  thinkingLabel.hidden = true;

  const errorMark = document.createElement("span");
  // Visibility is set in render together with `hidden`: an inline display would
  // otherwise override the hidden attribute.
  errorMark.style.display = "none";
  errorMark.style.flex = "none";
  errorMark.style.alignItems = "center";
  errorMark.style.color = "var(--color-text-danger, #c2413b)";
  errorMark.hidden = true;
  errorMark.append(
    createElement(CircleAlert, {
      width: 14,
      height: 14,
      "aria-hidden": "true",
      focusable: "false",
      "stroke-width": 1.8,
    }),
  );

  trigger.append(label, thinkingLabel, errorMark);
  const selectionNotice = mountRendererModelSelectionNotice(trigger);

  const menu = document.createElement("div");
  menu.id = `${composerId}-model-menu`;
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "Model and Thinking");
  // The Model submenu is a separate top-layer popover appended to the document,
  // so an `auto` popover here would light-dismiss whenever the search input or
  // a model option inside that submenu receives a pointer. Dismissal is handled
  // manually (onDocumentPointerDown / onDocumentKeyDown) instead.
  menu.setAttribute("popover", "manual");
  menu.className = MENU_CLASSES;
  menu.style.position = "fixed";
  menu.style.inset = "auto";
  menu.style.margin = "0";
  menu.style.padding = "4px";
  menu.style.border = "0";
  trigger.setAttribute("aria-controls", menu.id);

  const modelButton = document.createElement("button");
  modelButton.type = "button";
  modelButton.dataset.openModelMenu = "true";
  modelButton.setAttribute("role", "menuitem");
  modelButton.setAttribute("aria-haspopup", "menu");
  modelButton.setAttribute("aria-expanded", "false");
  modelButton.className = OPTION_CLASSES;

  const modelMenu = document.createElement("div");
  modelMenu.id = `${composerId}-model-submenu`;
  modelMenu.setAttribute("role", "menu");
  modelMenu.setAttribute("popover", "manual");
  modelMenu.className = MENU_CLASSES;
  modelMenu.dataset.codexhostModelScrollable = "true";
  ensureModelScrollbarStyle(document);
  modelMenu.style.position = "fixed";
  modelMenu.style.inset = "auto";
  modelMenu.style.margin = "0";
  modelMenu.style.padding = "4px";
  modelMenu.style.border = "0";
  modelMenu.style.maxHeight = `min(${RENDERER_MODEL_PICKER_MODEL_MENU_MAX_HEIGHT}px, 60vh)`;
  modelMenu.style.overflowY = "auto";
  modelButton.setAttribute("aria-controls", modelMenu.id);

  const options = new Map<string, ModelOptionControl>();
  const thinkingOptions = new Map<string, ThinkingOptionControl>();
  const contextWindowOptions = new Map<string, ThinkingOptionControl>();
  const searchInput = document.createElement("input");
  searchInput.type = "search";
  searchInput.placeholder = "Search models";
  searchInput.setAttribute("aria-label", "Search models");
  searchInput.autocomplete = "off";
  searchInput.spellcheck = false;
  searchInput.className = SEARCH_INPUT_CLASSES;
  const header = document.createElement("div");
  header.style.position = "sticky";
  header.style.top = "0";
  header.style.zIndex = "2";
  header.style.margin = "-4px";
  header.style.padding = "4px";
  header.style.backgroundColor = "Canvas";
  const headerRow = document.createElement("div");
  headerRow.style.display = "flex";
  headerRow.style.alignItems = "center";
  headerRow.style.justifyContent = "space-between";
  const modelHeading = createHeading("");
  headerRow.append(modelHeading);
  const refreshButton = onRefreshModels ? document.createElement("button") : undefined;
  if (refreshButton) {
    refreshButton.type = "button";
    refreshButton.dataset.codexhostRefreshModels = "";
    const icon = document.createElement("span");
    icon.style.display = "inline-flex";
    icon.append(createElement(RefreshCw, { width: 14, height: 14, "aria-hidden": "true" }));
    headerRow.append(refreshButton);
    refreshButton.append(icon);
  }
  header.append(headerRow, searchInput);
  const searchEmpty = document.createElement("div");
  searchEmpty.dataset.codexhostModelSearchEmpty = "true";
  searchEmpty.textContent = "No matching models";
  searchEmpty.className = "block px-2 py-2 text-sm text-token-text-tertiary";
  searchEmpty.hidden = true;
  const onSearchInput = (): void => applyModelSearchFilter(control);
  searchInput.addEventListener("input", onSearchInput);
  // The search box lives in an injected popover. The harness's global keydown
  // and focus handling must never see keystrokes typed here, or it refocuses
  // the composer and yanks the cursor out of the box. Silence these events at
  // the input so they do not bubble to the harness (React event delegation).
  const silencedEventTypes = [
    "keydown",
    "keypress",
    "keyup",
    "beforeinput",
    "input",
    "compositionstart",
    "compositionupdate",
    "compositionend",
    "change",
  ] as const;
  const silenceForHarness = (event: Event): void => {
    event.stopPropagation();
  };
  for (const type of silencedEventTypes) {
    searchInput.addEventListener(type, silenceForHarness);
  }
  // Safety net: if the harness still manages to steal focus to the composer
  // (e.g. via an earlier capture-phase listener), pull the cursor back into the
  // search box as long as the submenu remains open.
  let searchRefocusFrame: number | undefined;
  const onSearchBlur = (event: FocusEvent): void => {
    if (
      !popoverOpen(modelMenu) ||
      (event.relatedTarget instanceof Node && modelMenu.contains(event.relatedTarget))
    )
      return;
    const active = document.activeElement;
    const movedToComposer =
      active === document.body ||
      (active instanceof Element &&
        (active.matches('textarea, [contenteditable="true"], [role="textbox"]') ||
          active.closest('textarea, [contenteditable="true"], [role="textbox"]') !== null));
    if (!movedToComposer) return;
    if (searchRefocusFrame !== undefined) cancelAnimationFrame(searchRefocusFrame);
    searchRefocusFrame = requestAnimationFrame(() => {
      searchRefocusFrame = undefined;
      // A legitimate move to a model/favorite button may complete after blur.
      // Do not steal focus back from that control on the next animation frame.
      if (
        popoverOpen(modelMenu) &&
        searchInput.isConnected &&
        !searchInput.hidden &&
        !modelMenu.contains(document.activeElement)
      )
        searchInput.focus();
    });
  };
  searchInput.addEventListener("blur", onSearchBlur);
  const accountLayer = mountModelMenuAccountLayer(
    composerId,
    (accountId) => {
      close();
      trigger.focus();
      onSelectAccount?.(accountId);
    },
    onOpenAccountMenu,
  );
  const closeModelMenu = (): void => {
    if (popoverOpen(modelMenu)) modelMenu.hidePopover();
    modelButton.setAttribute("aria-expanded", "false");
    if (searchInput.value !== "") {
      searchInput.value = "";
      applyModelSearchFilter(control);
    }
  };
  const menusOpen = (): boolean =>
    popoverOpen(menu) || popoverOpen(modelMenu) || accountLayer.isOpen();
  const close = (): void => {
    accountLayer.close();
    closeModelMenu();
    if (popoverOpen(menu)) menu.hidePopover();
  };
  const openModelMenu = (standalone = false): void => {
    if ((!standalone && !popoverOpen(menu)) || popoverOpen(modelMenu)) return;
    accountLayer.close();
    control.favorites = readModelFavorites(control.harnessId);
    orderModelFavorites(control);
    modelMenu.scrollTop = 0;
    modelMenu.showPopover();
    positionModelMenu(control, standalone);
    modelButton.setAttribute("aria-expanded", "true");
  };
  const openAccountMenu = (): void => {
    if (!popoverOpen(menu) || accountLayer.button.disabled || accountLayer.button.hidden) return;
    if (accountLayer.isOpen()) return;
    closeModelMenu();
    accountLayer.open();
    positionAccountMenu(control);
  };
  const open = (): void => {
    if (trigger.disabled || menusOpen()) return;
    selectionNotice.hide();
    if (
      control.thinkingOptions.size === 0 &&
      control.contextWindowOptions.size === 0 &&
      !control.accountView.visible
    ) {
      openModelMenu(true);
      return;
    }
    menu.showPopover();
    positionAdvancedMenus(control);
  };
  const onTriggerClick = (): void => {
    if (trigger.hasAttribute("data-codexhost-retry-models")) {
      onRefreshModels?.();
      return;
    }
    if (menusOpen()) close();
    else open();
  };
  const onToggle = (): void => {
    const openState = popoverOpen(menu);
    trigger.setAttribute("aria-expanded", String(openState || popoverOpen(modelMenu)));
    trigger.setAttribute("data-state", openState ? "open" : "closed");
    if (!openState) {
      closeModelMenu();
      accountLayer.close();
    }
  };
  const onModelToggle = (): void => {
    const openState = popoverOpen(modelMenu);
    modelButton.setAttribute("aria-expanded", String(openState));
    trigger.setAttribute("aria-expanded", String(openState || popoverOpen(menu)));
    trigger.setAttribute("data-state", openState || popoverOpen(menu) ? "open" : "closed");
  };
  const onRootClick = (event: MouseEvent): void => {
    const target =
      event.target instanceof Element ? event.target.closest<HTMLButtonElement>("button") : null;
    if (target?.dataset.openAccountMenu) {
      openAccountMenu();
      return;
    }
    if (target?.dataset.openModelMenu) {
      openModelMenu();
      if (!searchInput.hidden) searchInput.focus();
      else (refreshButton ?? control.options.values().next().value?.button)?.focus();
      return;
    }
    if (target?.dataset.thinkingOptionId) {
      close();
      trigger.focus();
      onSelectThinking(target.dataset.thinkingOptionId);
      return;
    }
    if (target?.dataset.contextWindowOptionId) {
      close();
      trigger.focus();
      onSelectContextWindow?.(target.dataset.contextWindowOptionId);
    }
  };
  const onModelMenuClick = (event: MouseEvent): void => {
    if (searchRefocusFrame !== undefined) {
      cancelAnimationFrame(searchRefocusFrame);
      searchRefocusFrame = undefined;
    }
    if (refreshButton && event.target instanceof Node && refreshButton.contains(event.target)) {
      event.stopPropagation();
      if (refreshButton.getAttribute("aria-disabled") !== "true") onRefreshModels?.();
      return;
    }
    const favoriteButton =
      event.target instanceof Element
        ? event.target.closest<HTMLButtonElement>("button[data-favorite-model-id]")
        : null;
    const favoriteId = favoriteButton?.dataset.favoriteModelId;
    if (favoriteId) {
      if (modelFavoritesPending(control.harnessId)) return;
      event.stopPropagation();
      control.favorites = readModelFavorites(control.harnessId);
      if (control.favorites.has(favoriteId)) control.favorites.delete(favoriteId);
      else control.favorites.add(favoriteId);
      const focused = document.activeElement;
      const generation = rendererHarnessPreferenceGeneration();
      const restoreFocus = (): void => {
        if (generation !== rendererHarnessPreferenceGeneration() || !popoverOpen(modelMenu)) return;
        if (
          focused instanceof HTMLButtonElement &&
          focused.isConnected &&
          !focused.disabled &&
          modelMenu.contains(focused) &&
          (document.activeElement === document.body || document.activeElement === focused)
        )
          focused.focus({ preventScroll: true });
      };
      void writeModelFavorites(control.harnessId, control.favorites)
        .catch(() => {})
        .finally(restoreFocus);
      orderModelFavorites(control);
      // Confirmation reorders rows and re-enables the star; retain keyboard focus
      // only when the user has not moved to another control or connection.
      restoreFocus();
      modelMenu.scrollTop = 0;
      return;
    }
    const target =
      event.target instanceof Element
        ? event.target.closest<HTMLButtonElement>("button[data-model-id]")
        : null;
    if (!target?.dataset.modelId) return;
    close();
    trigger.focus();
    onSelectModel(target.dataset.modelId);
  };
  const onModelHover = (): void => openModelMenu();
  const onDocumentPointerDown = (event: PointerEvent): void => {
    if (!menusOpen()) return;
    const target = event.target instanceof Node ? event.target : null;
    if (
      target &&
      (root.contains(target) ||
        menu.contains(target) ||
        modelMenu.contains(target) ||
        accountLayer.menu.contains(target))
    ) {
      return;
    }
    close();
  };
  const onDocumentKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape") return;
    if (!menusOpen()) return;
    event.preventDefault();
    close();
    trigger.focus();
  };
  const onViewportChange = (): void => {
    if (popoverOpen(menu)) positionAdvancedMenus(control);
    else if (popoverOpen(modelMenu)) positionModelMenu(control, true);
    else if (accountLayer.isOpen()) positionAccountMenu(control);
  };
  trigger.addEventListener("click", onTriggerClick);
  menu.addEventListener("toggle", onToggle);
  modelMenu.addEventListener("toggle", onModelToggle);
  modelButton.addEventListener("mouseenter", onModelHover);
  accountLayer.button.addEventListener("mouseenter", openAccountMenu);
  menu.addEventListener("click", onRootClick);
  modelMenu.addEventListener("click", onModelMenuClick);
  document.addEventListener("pointerdown", onDocumentPointerDown, true);
  document.addEventListener("keydown", onDocumentKeyDown, true);
  window.addEventListener("resize", onViewportChange);
  window.addEventListener("scroll", onViewportChange, true);
  // Keep both popovers in the document viewport's coordinate space. The native
  // composer toolbar can be affected by browser zoom or a transformed ancestor;
  // portaling the menus prevents fixed-position coordinates from being resolved
  // in that local coordinate space.
  root.append(trigger);
  document.body.append(menu, modelMenu);
  modelMenu.append(header, searchEmpty);

  const control: RendererModelPickerControl = {
    root,
    fast,
    trigger,
    label,
    thinkingLabel,
    errorMark,
    selectionNotice,
    lastSelectionErrorId: latestPresentedSelectionErrorId,
    menu,
    modelMenu,
    accountLayer,
    accountView: HIDDEN_COMPOSER_ACCOUNT_PICKER,
    modelButton,
    modelHeading,
    ...(refreshButton ? { refreshButton } : {}),
    searchInput,
    searchEmpty,
    harnessId: "",
    favorites: new Set(),
    options,
    thinkingOptions,
    contextWindowOptions,
    close,
    dispose() {
      close();
      selectionNotice.dispose();
      fast.dispose();
      trigger.removeEventListener("click", onTriggerClick);
      menu.removeEventListener("toggle", onToggle);
      modelMenu.removeEventListener("toggle", onModelToggle);
      modelButton.removeEventListener("mouseenter", onModelHover);
      accountLayer.button.removeEventListener("mouseenter", openAccountMenu);
      accountLayer.dispose();
      menu.removeEventListener("click", onRootClick);
      modelMenu.removeEventListener("click", onModelMenuClick);
      searchInput.removeEventListener("input", onSearchInput);
      for (const type of silencedEventTypes) {
        searchInput.removeEventListener(type, silenceForHarness);
      }
      searchInput.removeEventListener("blur", onSearchBlur);
      document.removeEventListener("pointerdown", onDocumentPointerDown, true);
      document.removeEventListener("keydown", onDocumentKeyDown, true);
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("scroll", onViewportChange, true);
      if (searchRefocusFrame !== undefined) cancelAnimationFrame(searchRefocusFrame);
      window.removeEventListener(HARNESS_PREFERENCES_UPDATED_EVENT, onPreferencesChanged);
      menu.remove();
      modelMenu.remove();
      root.remove();
    },
  };
  const onPreferencesChanged = (): void => {
    control.favorites = readModelFavorites(control.harnessId);
    orderModelFavorites(control);
  };
  window.addEventListener(HARNESS_PREFERENCES_UPDATED_EVENT, onPreferencesChanged);
  syncRendererModelTriggerClass(control);
  return control;
}

function rebuildOptions(
  control: RendererModelPickerControl,
  view: RendererModelControlView,
  locale: RendererSettingsLocale,
): void {
  const presentation = rendererModelPickerPresentation(view);
  const messages = rendererHarnessMessages(locale);
  const focused = document.activeElement;
  const submenuHadFocus = control.modelMenu.contains(focused);
  for (const option of control.options.values()) option.row.remove();
  control.options.clear();
  control.thinkingOptions.clear();
  control.contextWindowOptions.clear();
  control.menu.replaceChildren();
  control.searchInput.hidden = (view.catalog?.models.length ?? 0) <= 4;
  if (control.searchInput.hidden) control.searchInput.value = "";

  if (presentation.showThinkingSection) {
    control.menu.append(createHeading("Thinking"));
    for (const option of presentation.thinkingOptions) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.thinkingOptionId = option.id;
      button.setAttribute("role", "menuitemradio");
      button.className = OPTION_CLASSES;

      const text = document.createElement("span");
      text.textContent = option.label;
      text.className = "min-w-0 flex-1 truncate";
      const check = createCheck();
      button.append(text, check);
      control.thinkingOptions.set(option.id, { button, check });
      control.menu.append(button);
    }
    const divider = document.createElement("div");
    divider.setAttribute("role", "separator");
    divider.className = "my-1 h-px bg-token-border";
    control.menu.append(divider);
  }

  if (presentation.showContextWindowSection) {
    control.menu.append(createHeading(messages.contextMenuTitle));
    for (const option of presentation.contextWindowOptions) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.contextWindowOptionId = option.id;
      button.setAttribute("role", "menuitemradio");
      button.className = OPTION_CLASSES;

      const text = document.createElement("span");
      text.textContent = option.label;
      text.className = "min-w-0 flex-1 truncate";
      const check = createCheck();
      button.append(text, check);
      control.contextWindowOptions.set(option.id, { button, check });
      control.menu.append(button);
    }
    const divider = document.createElement("div");
    divider.setAttribute("role", "separator");
    divider.className = "my-1 h-px bg-token-border";
    control.menu.append(divider);
  }

  const modelText = document.createElement("span");
  modelText.textContent = presentation.modelLabel;
  modelText.className = "min-w-0 flex-1 truncate";
  modelText.title = presentation.modelLabel;
  const modelChevron = document.createElement("span");
  modelChevron.textContent = "\u203a";
  modelChevron.setAttribute("aria-hidden", "true");
  modelChevron.className = "shrink-0 text-token-text-tertiary";
  control.modelButton.replaceChildren(modelText, modelChevron);
  control.menu.append(control.modelButton);

  for (const model of view.catalog?.models ?? []) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.modelId = harnessModelRefKey(model.ref);
    button.setAttribute("role", "menuitemradio");
    button.className = OPTION_CLASSES;

    const text = document.createElement("span");
    text.textContent = model.label;
    text.className = "min-w-0 flex-1 truncate";
    text.title = model.label;
    const check = createCheck();
    button.append(text, check);
    const row = document.createElement("div");
    row.setAttribute("role", "presentation");
    row.dataset.codexhostModelRow = "true";
    button.style.minWidth = "0";
    button.style.flex = "1";
    const favorite = document.createElement("button");
    favorite.type = "button";
    favorite.dataset.favoriteModelId = model.ref.id;
    favorite.append(createModelFavoriteIcon(document));
    row.append(button, favorite);
    control.options.set(harnessModelRefKey(model.ref), {
      row,
      favorite,
      label: model.label,
      button,
      check,
      searchText: `${model.label} ${model.ref.id}`.toLowerCase(),
    });
    control.modelMenu.append(row);
  }
  orderModelFavorites(control);
  applyModelSearchFilter(control);
  if (
    popoverOpen(control.modelMenu) &&
    submenuHadFocus &&
    (!focused?.isConnected || (focused === control.searchInput && control.searchInput.hidden))
  ) {
    (control.searchInput.hidden
      ? (control.refreshButton ?? control.options.values().next().value?.button)
      : control.searchInput
    )?.focus({ preventScroll: true });
  }
}

function syncModelSelectionNotice(
  control: RendererModelPickerControl,
  view: RendererModelControlView,
  locale: RendererSettingsLocale,
): void {
  if (!rendererModelSelectionFailed(view)) {
    control.selectionNotice.hide();
    return;
  }
  if (!shouldOpenRendererModelSelectionNotice(view, control.lastSelectionErrorId)) {
    // Same rejection as before: keep any open notice beside the trigger.
    control.selectionNotice.reposition();
    return;
  }
  control.lastSelectionErrorId = view.selectionErrorId;
  latestPresentedSelectionErrorId = Math.max(
    latestPresentedSelectionErrorId,
    view.selectionErrorId,
  );
  // An open menu covers the notice's place; the trigger mark and title remain.
  if (popoverOpen(control.menu) || popoverOpen(control.modelMenu)) return;
  const content = rendererModelSelectionNoticeContent(view, locale);
  control.selectionNotice.show(content.heading, content.message);
}

export function renderRendererModelPicker(
  control: RendererModelPickerControl,
  view: RendererModelControlView,
  visible: boolean,
  harnessId = "",
  locale: RendererSettingsLocale = "en",
  accountView: ComposerAccountPickerView = HIDDEN_COMPOSER_ACCOUNT_PICKER,
): void {
  if (control.harnessId !== harnessId) {
    control.close();
    control.selectionNotice.hide();
    control.harnessId = harnessId;
    control.favorites = readModelFavorites(harnessId);
    delete control.root.dataset.catalogSignature;
  }
  control.root.style.display = visible ? "inline-flex" : "none";
  control.root.style.alignItems = "center";
  control.root.style.alignSelf = "center";
  control.root.style.height = "28px";
  control.root.style.verticalAlign = "middle";
  applyRendererTriggerChipSqueezeRoot(control.root, rendererModelTriggerMaxWidth());
  control.accountView = accountView;
  control.accountLayer.sync(accountView);
  if (!visible) {
    placeAccountLayer(control);
    control.close();
    control.fast.close();
    control.selectionNotice.hide();
    return;
  }
  const messages = rendererHarnessMessages(locale);
  syncRendererLabelText(control.modelHeading, messages.modelMenuTitle);
  control.modelMenu.setAttribute("aria-label", messages.modelMenuTitle);
  if (control.refreshButton) {
    control.refreshButton.setAttribute("aria-label", messages.refreshModels);
    control.refreshButton.title = messages.refreshModels;
    control.refreshButton.setAttribute(
      "aria-disabled",
      String(view.refreshing === true || isRendererModelPickerDisabled(view)),
    );
    control.refreshButton.toggleAttribute("data-refreshing", view.refreshing === true);
  }
  const presentation = rendererModelPickerPresentation(view);
  const catalogSignature = JSON.stringify({
    models: view.catalog?.models,
    thinkingOptions: presentation.thinkingOptions,
    showThinkingSection: presentation.showThinkingSection,
    contextWindowOptions: presentation.contextWindowOptions,
    showContextWindowSection: presentation.showContextWindowSection,
    contextMenuTitle: messages.contextMenuTitle,
    modelLabel: presentation.modelLabel,
  });
  // While the popover is open and the picker passes through a transient state
  // (conversation target rebind or catalog reload during turn renders), keep the
  // already-rendered menu stable: do not rebuild it to an empty list or
  // force-close it under the pointer. It refreshes once a real catalog returns.
  const keepOpenMenu = popoverOpen(control.menu) && isTransientPickerState(view);
  if (control.root.dataset.catalogSignature !== catalogSignature && !keepOpenMenu) {
    rebuildOptions(control, view, locale);
    control.root.dataset.catalogSignature = catalogSignature;
  }
  placeAccountLayer(control);

  syncRendererLabelText(control.label, presentation.modelLabel);
  control.label.title = presentation.modelLabel;
  const secondaryParts = [presentation.thinkingLabel, presentation.contextWindowLabel].filter(
    Boolean,
  );
  const secondaryLabel =
    secondaryParts.length > 0 ? secondaryParts.join(" · ") : presentation.resolvedModelLabel;
  syncRendererLabelText(control.thinkingLabel, secondaryLabel ?? "");
  control.thinkingLabel.hidden = secondaryLabel === undefined;
  const accessibleLabel = secondaryLabel
    ? `${presentation.modelLabel}, ${secondaryLabel}`
    : presentation.modelLabel;
  const retryCatalog = control.refreshButton !== undefined && canRetryRendererModelCatalog(view);
  control.trigger.title = retryCatalog
    ? `${view.error ?? accessibleLabel}\n${messages.refreshModels}`
    : (view.error ?? accessibleLabel);
  const selectionFailed = rendererModelSelectionFailed(view);
  control.errorMark.hidden = !selectionFailed;
  control.errorMark.style.display = selectionFailed ? "inline-flex" : "none";
  control.trigger.setAttribute(
    "aria-label",
    selectionFailed ? `Model: ${accessibleLabel}: ${view.error}` : `Model: ${accessibleLabel}`,
  );
  control.trigger.setAttribute(
    "aria-busy",
    String(view.status === "loading" || view.status === "selecting"),
  );
  const pickerDisabled = isRendererModelPickerDisabled(view);
  control.trigger.disabled = pickerDisabled && !retryCatalog;
  control.trigger.toggleAttribute("data-codexhost-retry-models", retryCatalog);
  control.fast.render(view.catalog, view.selected, pickerDisabled, locale === "zh-CN");
  control.trigger.style.paddingLeft = control.fast.button.hidden ? "8px" : "2px";
  if (control.fast.button.hidden) control.fast.button.remove();
  else if (control.fast.button.parentElement !== control.root)
    control.root.prepend(control.fast.button);
  if (shouldCloseRendererModelPicker(view) && !keepOpenMenu) control.close();
  control.modelButton.disabled = pickerDisabled;
  // The search input must not mirror the trigger's disabled state: disabling a
  // focused element blurs it, which would drop the cursor out of the box during
  // transient states (e.g. "selecting"). Filtering is client-side and safe.

  for (const [modelId, option] of control.options) {
    const selected = sameHarnessModelRef(
      harnessModelRefFromKey(modelId),
      catalogModelForRef(view.catalog, view.selected)?.ref,
    );
    option.button.setAttribute("aria-checked", String(selected));
    option.button.classList.toggle("bg-token-list-hover-background", selected);
    option.button.disabled = pickerDisabled;
    option.check.style.visibility = selected ? "visible" : "hidden";
  }
  for (const [thinkingOptionId, option] of control.thinkingOptions) {
    const selected = thinkingOptionId === view.selectedThinkingOptionId;
    option.button.setAttribute("aria-checked", String(selected));
    option.button.classList.toggle("bg-token-list-hover-background", selected);
    option.button.disabled = pickerDisabled || !presentation.thinkingSelectionEnabled;
    option.check.style.visibility = selected ? "visible" : "hidden";
  }
  for (const [contextWindowOptionId, option] of control.contextWindowOptions) {
    const selected = contextWindowOptionId === view.selectedContextWindowOptionId;
    option.button.setAttribute("aria-checked", String(selected));
    option.button.classList.toggle("bg-token-list-hover-background", selected);
    option.button.disabled = pickerDisabled || !presentation.contextWindowSelectionEnabled;
    option.check.style.visibility = selected ? "visible" : "hidden";
  }
  // Last, so the notice anchors to the trigger's final layout for this render.
  syncModelSelectionNotice(control, view, locale);
}
