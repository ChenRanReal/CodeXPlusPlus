/**
 * Delegation default Model layer for the Composer `#` menu.
 *
 * The layer edits the same `delegation.byHarness` preference as
 * Settings → Multi-Agent Collaboration, but opens next to the Agent row the
 * user is about to mention. It never changes the mention chip or the prompt.
 */
import {
  catalogModelForRef,
  harnessModelRefKey,
  sameHarnessModelRef,
  type HarnessDelegationDefault,
  type HarnessModelCatalog,
  type HarnessModelRef,
  type HarnessThinkingOption,
  type HarnessThinkingOptionId,
} from "@codexplus/shared-contracts";

import type { RendererAgent } from "./agent-selection-state.js";
import { rendererModelPickerModelMenuPlacement } from "./renderer-model-picker-positioning.js";
import { rendererSettingsMessages, type RendererSettingsLocale } from "./settings/localization.js";

export const DELEGATION_DEFAULT_LAYER_ATTRIBUTE = "data-codexplus-delegation-default-layer";

const LAYER_CLASSES =
  "fixed overflow-y-auto rounded-xl border border-token-border bg-token-dropdown-background/90 " +
  "text-token-foreground shadow-lg backdrop-blur-xl";
const HEADING_CLASSES = "px-2 pb-1 pt-1.5 text-sm text-token-text-tertiary";
const OPTION_CLASSES =
  "flex w-full cursor-interaction items-center gap-2 rounded-lg px-2 py-2 text-left text-sm " +
  "text-token-foreground outline-none enabled:hover:bg-token-list-hover-background " +
  "enabled:active:bg-token-foreground/15 disabled:cursor-not-allowed disabled:opacity-40";
const ERROR_CLASSES = "px-2 py-1.5 text-sm text-red-600";

export interface RendererDelegationDefaultView {
  readonly model?: HarnessModelRef | undefined;
  readonly thinkingOptionId?: HarnessThinkingOptionId | undefined;
  readonly modelLabel?: string | undefined;
  readonly thinkingLabel?: string | undefined;
}

export interface RendererDelegationDefaultPickerInput {
  agent: RendererAgent;
  label: string;
  saved: RendererDelegationDefaultView | undefined;
  editor: HTMLElement;
  /** The `#` menu, so the layer stays beside it instead of covering it. */
  anchor: HTMLElement;
}

export interface RendererDelegationDefaultPickerOptions {
  ownerDocument: Document;
  readLocale(): RendererSettingsLocale;
  loadCatalog(agent: RendererAgent, editor: HTMLElement): Promise<HarnessModelCatalog | null>;
  save(
    agent: RendererAgent,
    configuration: HarnessDelegationDefault | null,
    editor: HTMLElement,
  ): Promise<void>;
}

export interface RendererDelegationDefaultPicker {
  open(input: RendererDelegationDefaultPickerInput): void;
  close(): void;
  isOpen(): boolean;
  contains(node: Node): boolean;
  handleKeyDown(event: KeyboardEvent): boolean;
  refresh(): void;
  reposition(): void;
  dispose(): void;
}

export interface DelegationModelChoice {
  readonly ref: HarnessModelRef;
  readonly key: string;
  readonly label: string;
}

/** Agent-row control that opens the layer; the row itself keeps inserting the chip. */
export function createDelegationDefaultPill(
  ownerDocument: Document,
  agent: RendererAgent,
  locale: RendererSettingsLocale,
  saved: RendererDelegationDefaultView,
  onOpen: () => void,
): HTMLButtonElement {
  const pill = ownerDocument.createElement("button");
  pill.type = "button";
  pill.className =
    "ml-auto flex shrink-0 items-center rounded-full border border-token-border " +
    "px-2 py-0.5 text-xs text-codex-description outline-none " +
    "enabled:hover:bg-token-list-hover-background";
  pill.style.maxWidth = "160px";
  pill.style.overflow = "hidden";
  pill.style.textOverflow = "ellipsis";
  pill.style.whiteSpace = "nowrap";
  pill.textContent = delegationDefaultPillLabel(locale, saved);
  pill.title = saved.model
    ? [saved.modelLabel ?? saved.model.id, saved.thinkingLabel]
        .filter((part): part is string => Boolean(part))
        .join(" · ")
    : rendererSettingsMessages(locale).delegation.modelsTitle;
  pill.setAttribute("aria-haspopup", "menu");
  pill.setAttribute("aria-label", pill.title);
  pill.dataset.delegationDefaultAgent = agent;
  // Keep the editor selection and stop the row's own insert click.
  pill.addEventListener("mousedown", (event) => event.preventDefault());
  pill.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    onOpen();
  });
  return pill;
}

/** Short Model label shown in the Agent row; the full value lives in its title. */
export function delegationDefaultPillLabel(
  locale: RendererSettingsLocale,
  saved: RendererDelegationDefaultView | undefined,
): string {
  if (!saved?.model) {
    return (
      saved?.thinkingLabel ??
      saved?.thinkingOptionId ??
      rendererSettingsMessages(locale).delegation.laneDefaultModel
    );
  }
  return saved.modelLabel ?? saved.model.id;
}

/**
 * Catalog Models plus the saved ref when it is no longer advertised, so the
 * layer never silently rewrites a preference the user set elsewhere.
 */
export function delegationModelChoices(
  catalog: HarnessModelCatalog | null,
  saved: RendererDelegationDefaultView | undefined,
): DelegationModelChoice[] {
  const choices = (catalog?.models ?? []).map((model) => ({
    ref: model.ref,
    key: harnessModelRefKey(model.ref),
    label: model.label,
  }));
  if (saved?.model && !choices.some(({ ref }) => sameHarnessModelRef(ref, saved.model))) {
    choices.push({
      ref: saved.model,
      key: harnessModelRefKey(saved.model),
      label: saved.modelLabel ?? saved.model.id,
    });
  }
  return choices;
}

/** Thinking options the chosen Model actually advertises. */
export function delegationThinkingChoices(
  catalog: HarnessModelCatalog | null,
  model: HarnessModelRef | undefined,
): readonly HarnessThinkingOption[] {
  const catalogModel = catalogModelForRef(catalog ?? undefined, model);
  const supported = new Set(catalogModel?.supportedThinkingOptionIds ?? []);
  if (!catalog || supported.size === 0) return [];
  return catalog.thinkingOptions.filter((option) => supported.has(option.id));
}

/** Drops a Thinking selection the newly picked Model no longer supports. */
export function retainDelegationThinking(
  catalog: HarnessModelCatalog | null,
  model: HarnessModelRef,
  thinkingOptionId: HarnessThinkingOptionId | undefined,
): HarnessThinkingOptionId | undefined {
  if (!thinkingOptionId) return undefined;
  return delegationThinkingChoices(catalog, model).some(({ id }) => id === thinkingOptionId)
    ? thinkingOptionId
    : undefined;
}

interface OpenState {
  readonly generation: number;
  readonly agent: RendererAgent;
  readonly label: string;
  readonly editor: HTMLElement;
  readonly anchor: HTMLElement;
  saved: RendererDelegationDefaultView | undefined;
  catalog: HarnessModelCatalog | null;
  status: "loading" | "ready" | "error";
  saving: boolean;
  saveError: string | null;
  loadGeneration: number;
}

function viewOf(
  configuration: HarnessDelegationDefault | null,
  catalog: HarnessModelCatalog | null,
): RendererDelegationDefaultView | undefined {
  if (!configuration) return undefined;
  const modelLabel = configuration.model
    ? catalogModelForRef(catalog ?? undefined, configuration.model)?.label
    : undefined;
  const thinkingLabel = configuration.thinkingOptionId
    ? catalog?.thinkingOptions.find(({ id }) => id === configuration.thinkingOptionId)?.label
    : undefined;
  return {
    ...configuration,
    ...(modelLabel ? { modelLabel } : {}),
    ...(thinkingLabel ? { thinkingLabel } : {}),
  };
}

export function mountRendererDelegationDefaultPicker(
  options: RendererDelegationDefaultPickerOptions,
): RendererDelegationDefaultPicker {
  const doc = options.ownerDocument;
  const view = doc.defaultView;
  if (!view) {
    return {
      open: () => undefined,
      close: () => undefined,
      isOpen: () => false,
      contains: () => false,
      handleKeyDown: () => false,
      refresh: () => undefined,
      reposition: () => undefined,
      dispose: () => undefined,
    };
  }

  const menu = doc.createElement("div");
  menu.setAttribute(DELEGATION_DEFAULT_LAYER_ATTRIBUTE, "true");
  menu.setAttribute("role", "menu");
  menu.className = LAYER_CLASSES;
  Object.assign(menu.style, {
    display: "none",
    position: "fixed",
    zIndex: "2147483647",
    padding: "4px",
    minWidth: "220px",
    flexDirection: "column",
  } satisfies Partial<CSSStyleDeclaration>);
  doc.body.append(menu);

  let state: OpenState | null = null;
  let actions: Array<() => void> = [];
  let activeIndex = 0;

  const copy = () => rendererSettingsMessages(options.readLocale()).delegation;

  const highlight = (): void => {
    [...menu.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"]')].forEach(
      (item, index) => {
        item.classList.toggle("bg-token-list-hover-background", index === activeIndex);
      },
    );
  };

  const heading = (text: string): HTMLElement => {
    const element = doc.createElement("div");
    element.className = HEADING_CLASSES;
    element.textContent = text;
    return element;
  };

  const addOption = (
    label: string,
    appearance: { checked?: boolean; disabled?: boolean },
    run: () => void,
  ): void => {
    const index = actions.length;
    const button = doc.createElement("button");
    button.type = "button";
    button.className = OPTION_CLASSES;
    button.setAttribute("role", appearance.checked === undefined ? "menuitem" : "menuitemradio");
    if (appearance.checked !== undefined) {
      button.setAttribute("aria-checked", String(appearance.checked));
    }
    if (appearance.disabled) button.disabled = true;
    const text = doc.createElement("span");
    text.textContent = label;
    text.style.flex = "1 1 auto";
    text.style.minWidth = "0";
    text.style.overflow = "hidden";
    text.style.textOverflow = "ellipsis";
    text.style.whiteSpace = "nowrap";
    text.title = label;
    const check = doc.createElement("span");
    check.textContent = "\u2713";
    check.setAttribute("aria-hidden", "true");
    check.style.width = "16px";
    check.style.flex = "none";
    check.style.visibility = appearance.checked ? "visible" : "hidden";
    button.append(text, check);
    button.addEventListener("mousedown", (event) => event.preventDefault());
    button.addEventListener("pointermove", () => {
      if (activeIndex === index) return;
      activeIndex = index;
      highlight();
    });
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!button.disabled) run();
    });
    actions.push(run);
    menu.append(button);
  };

  const position = (): void => {
    if (!state) return;
    const placement = rendererModelPickerModelMenuPlacement(state.anchor.getBoundingClientRect(), {
      width: view.innerWidth,
      height: view.innerHeight,
    });
    menu.style.left = `${placement.left}px`;
    menu.style.top = `${placement.top ?? 0}px`;
    menu.style.width = `${placement.width}px`;
    menu.style.maxHeight = `${placement.maxHeight ?? 360}px`;
    menu.style.bottom = "auto";
    menu.style.right = "auto";
  };

  const persist = async (configuration: HarnessDelegationDefault | null): Promise<void> => {
    const current = state;
    if (!current || current.saving) return;
    current.saving = true;
    current.saveError = null;
    render();
    try {
      await options.save(current.agent, configuration, current.editor);
      if (state !== current) return;
      current.saved = viewOf(configuration, current.catalog);
      current.saving = false;
    } catch (error) {
      if (state !== current) return;
      current.saving = false;
      current.saveError =
        error instanceof Error && error.message ? error.message : copy().saveFailed;
    }
    render();
    position();
  };

  const chooseModel = (model: HarnessModelRef): void => {
    const current = state;
    if (!current) return;
    const thinkingOptionId = retainDelegationThinking(
      current.catalog,
      model,
      current.saved?.thinkingOptionId,
    );
    void persist({ model, ...(thinkingOptionId ? { thinkingOptionId } : {}) });
  };

  const chooseThinking = (thinkingOptionId: HarnessThinkingOptionId): void => {
    const current = state;
    if (!current?.saved?.model) return;
    void persist({ model: current.saved.model, thinkingOptionId });
  };

  function render(): void {
    const current = state;
    if (!current) return;
    const messages = copy();
    const previousIndex = activeIndex;
    actions = [];
    menu.replaceChildren();
    menu.setAttribute("aria-label", messages.modelsTitle);
    menu.append(heading(`${current.label} · ${messages.modelsTitle}`));

    if (current.status === "loading") {
      const loading = doc.createElement("div");
      loading.className = HEADING_CLASSES;
      loading.textContent = messages.loadingModels;
      menu.append(loading);
    } else if (current.status === "error") {
      const failed = doc.createElement("div");
      failed.className = ERROR_CLASSES;
      failed.textContent = messages.loadFailed;
      menu.append(failed);
      addOption(messages.retry, { disabled: current.saving }, () => {
        if (state) void load(state.generation);
      });
    }

    const saved = current.saved;
    const followingDefault = !saved?.model && !saved?.thinkingOptionId;
    addOption(
      messages.followAgentDefault,
      { checked: followingDefault, disabled: current.saving },
      () => {
        void persist(null);
      },
    );

    if (current.status === "ready") {
      for (const choice of delegationModelChoices(current.catalog, saved)) {
        const checked = saved?.model !== undefined && sameHarnessModelRef(saved.model, choice.ref);
        addOption(choice.label, { checked, disabled: current.saving }, () =>
          chooseModel(choice.ref),
        );
      }
    }

    const model = saved?.model;
    if (current.status === "ready" && model) {
      const thinking = delegationThinkingChoices(current.catalog, model);
      if (thinking.length > 0) {
        menu.append(heading(messages.thinkingTitle));
        addOption(
          messages.defaultThinking,
          { checked: !saved?.thinkingOptionId, disabled: current.saving },
          () => void persist({ model }),
        );
        for (const option of thinking) {
          addOption(
            option.label,
            { checked: saved?.thinkingOptionId === option.id, disabled: current.saving },
            () => chooseThinking(option.id),
          );
        }
      }
    }

    if (current.saveError) {
      const failed = doc.createElement("div");
      failed.className = ERROR_CLASSES;
      failed.textContent = current.saveError;
      menu.append(failed);
    }

    activeIndex = Math.min(previousIndex, Math.max(0, actions.length - 1));
    highlight();
  }

  async function load(generation: number): Promise<void> {
    const current = state;
    if (!current || current.generation !== generation) return;
    const loadGeneration = ++current.loadGeneration;
    current.status = "loading";
    current.catalog = null;
    render();
    position();
    try {
      const catalog = await options.loadCatalog(current.agent, current.editor);
      if (!state || state.generation !== generation || state.loadGeneration !== loadGeneration) {
        return;
      }
      state.catalog = catalog;
      state.status = catalog ? "ready" : "error";
    } catch {
      if (!state || state.generation !== generation || state.loadGeneration !== loadGeneration) {
        return;
      }
      state.status = "error";
    }
    render();
    position();
  }

  const close = (): void => {
    state = null;
    actions = [];
    activeIndex = 0;
    menu.style.display = "none";
    menu.replaceChildren();
  };

  const open = (input: RendererDelegationDefaultPickerInput): void => {
    const generation = (state?.generation ?? 0) + 1;
    state = {
      generation,
      loadGeneration: 0,
      agent: input.agent,
      label: input.label,
      editor: input.editor,
      anchor: input.anchor,
      saved: input.saved,
      catalog: null,
      status: "loading",
      saving: false,
      saveError: null,
    };
    activeIndex = 0;
    menu.style.display = "flex";
    void load(generation);
    position();
  };

  return {
    open,
    close,
    isOpen: () => state !== null && menu.style.display !== "none",
    contains: (node) => menu.contains(node),
    handleKeyDown(event) {
      if (!state || menu.style.display === "none") return false;
      if (event.key === "Escape" || event.key === "ArrowLeft") {
        close();
        return true;
      }
      if (event.key === "ArrowDown") {
        if (actions.length > 0) activeIndex = (activeIndex + 1) % actions.length;
        highlight();
        return true;
      }
      if (event.key === "ArrowUp") {
        if (actions.length > 0) activeIndex = (activeIndex - 1 + actions.length) % actions.length;
        highlight();
        return true;
      }
      if (event.key === "Enter") {
        actions[activeIndex]?.();
        return true;
      }
      return false;
    },
    refresh() {
      render();
      position();
    },
    reposition: position,
    dispose() {
      close();
      menu.remove();
    },
  };
}
