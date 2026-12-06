import settingsCss from "./shell.css";
import accountsCss from "./accounts.css";
import delegationCss from "./delegation.css";
import consoleComponentsCss from "../console/components.css";
import usageCss from "../console/usage/usage.css";
import tailwindCss from "./tailwind.css";
import {
  RendererSettingsNavigationState,
  RendererSettingsPageScope,
  createRendererSettingsPageRegistry,
  type RendererSettingsPageDefinition,
  type RendererSettingsPageRegistry,
} from "./core.js";
import type {
  RendererSettingsDynamicPageEntry,
  RendererSettingsPluginPagesSource,
} from "./desktop-extension-settings-pages.js";
import { parseSafeExtensionIconUrl } from "./desktop-extensions-shared.js";
import type { HostRestartResult } from "@codexhost/shared-contracts";
import { createRendererSettingsIcon } from "./icons.js";
import {
  DEFAULT_RENDERER_SETTINGS_MESSAGES,
  RENDERER_SETTINGS_BRAND_NAME,
  type RendererSettingsMessages,
} from "./localization.js";
import { productBuildStamp } from "../product-build.js";
import { createDefaultRendererSettingsRegistry } from "./pages.js";
import { attachRendererSettingsRailPage, type RendererSettingsRailPage } from "./rail-page.js";
import { RELEASE_ANNOUNCEMENT_DIALOG_ATTRIBUTE } from "./release-announcement-dialog.js";

export const SETTINGS_SHELL_ATTRIBUTE = "data-codexhost-settings-shell";
export const RENDERER_SETTINGS_COLOR_SCHEME = "inherit";

export interface RendererSettingsShell {
  readonly root: HTMLElement;
  readonly surface: HTMLElement;
  readonly registry: RendererSettingsPageRegistry;
  readonly supported: boolean;
  readonly activePageId: string;
  readonly open: boolean;
  openSettings(opener?: HTMLElement, pageId?: string): boolean;
  navigateToPage(pageId: string): boolean;
  close(): void;
  dispose(): void;
}

declare global {
  interface Window {
    __codexhostSettingsShellV1?: RendererSettingsShell;
  }
}

function setActiveNavigation(
  buttons: ReadonlyMap<string, HTMLButtonElement>,
  activePageId: string,
): void {
  for (const [pageId, button] of buttons) {
    if (pageId === activePageId) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
}

export interface RendererHostRestartClient {
  restartHost?(): Promise<HostRestartResult>;
}

export interface RendererSettingsShellOptions {
  /** Reports page visibility so the rail trigger can mirror native selection. */
  onOpenChange?(open: boolean): void;
  /** Optional dynamic settings pages contributed by enabled Desktop extensions. */
  pluginPages?: RendererSettingsPluginPagesSource;
  /** Optional local Host client that triggers a one-click restart of Desktop + Host. */
  getRestartClient?(): RendererHostRestartClient | null;
}

export function mountRendererSettingsShell(
  registry?: RendererSettingsPageRegistry,
  ownerDocument: Document = document,
  messages: RendererSettingsMessages = DEFAULT_RENDERER_SETTINGS_MESSAGES,
  { onOpenChange, pluginPages, getRestartClient }: RendererSettingsShellOptions = {},
): RendererSettingsShell {
  const resolvedRegistry = registry ?? createDefaultRendererSettingsRegistry(messages);
  if (!ownerDocument.body) throw new Error("Renderer document body is unavailable");
  if (ownerDocument.querySelector(`[${SETTINGS_SHELL_ATTRIBUTE}]`)) {
    throw new Error("A codexhost settings shell is already mounted");
  }

  const root = ownerDocument.createElement("div");
  root.setAttribute(SETTINGS_SHELL_ATTRIBUTE, "v1");
  root.lang = messages.locale;
  root.style.colorScheme = RENDERER_SETTINGS_COLOR_SCHEME;
  const shadow = root.attachShadow({ mode: "open" });
  const style = ownerDocument.createElement("style");
  // Tailwind declares the cascade layer order, so it must precede the unlayered settings CSS.
  style.textContent = `${tailwindCss}\n${settingsCss}\n${accountsCss}\n${delegationCss}\n${consoleComponentsCss}\n${usageCss}`;

  // A page beside the native navigation rail, not a modal: the rail stays
  // usable and native navigation replaces the page.
  const surface = ownerDocument.createElement("section");
  surface.className = "codexhost-settings-page";
  surface.hidden = true;
  const frame = ownerDocument.createElement("div");
  frame.className = "settings-frame";

  const header = ownerDocument.createElement("header");
  header.className = "settings-header";
  const brand = ownerDocument.createElement("div");
  brand.className = "settings-brand";
  const brandCopy = ownerDocument.createElement("span");
  brandCopy.className = "settings-brand__copy";
  const brandName = ownerDocument.createElement("span");
  brandName.className = "settings-brand__name";
  brandName.textContent = RENDERER_SETTINGS_BRAND_NAME;
  const brandTitle = ownerDocument.createElement("span");
  brandTitle.className = "settings-brand__title";
  brandTitle.id = "codexhost-settings-page-title";
  brandTitle.textContent = messages.title;
  brandCopy.append(brandName, brandTitle);
  brand.append(brandCopy);
  const buildStamp = productBuildStamp();
  if (buildStamp) {
    const build = ownerDocument.createElement("span");
    build.className = "settings-brand__build";
    build.textContent = buildStamp;
    build.title = buildStamp;
    brand.append(build);
  }

  const headerActions = ownerDocument.createElement("div");
  headerActions.className = "settings-header-actions";
  let restartButton: HTMLButtonElement | null = null;
  let restartButtonLabel: HTMLSpanElement | null = null;
  let restartDialog: HTMLDialogElement | null = null;
  let restarting = false;
  if (getRestartClient) {
    restartButton = ownerDocument.createElement("button");
    restartButton.type = "button";
    restartButton.className = "settings-header-restart-button";
    restartButton.dataset.codexhostRestartButton = "";
    restartButton.setAttribute("aria-label", messages.restartActionTitle);
    restartButton.title = messages.restartActionTitle;
    restartButtonLabel = ownerDocument.createElement("span");
    restartButtonLabel.textContent = messages.restartAction;
    restartButton.append(createRendererSettingsIcon("refresh", 14), restartButtonLabel);
    headerActions.append(restartButton);
  }
  const closeButton = ownerDocument.createElement("button");
  closeButton.type = "button";
  closeButton.className = "settings-icon-button";
  closeButton.setAttribute("aria-label", messages.close);
  closeButton.title = messages.close;
  closeButton.append(createRendererSettingsIcon("close", 18));
  headerActions.append(closeButton);
  header.append(brand, headerActions);

  const layout = ownerDocument.createElement("div");
  layout.className = "settings-layout";
  const sidebar = ownerDocument.createElement("aside");
  sidebar.className = "settings-sidebar";

  const navigation = ownerDocument.createElement("nav");
  navigation.className = "settings-nav";
  navigation.setAttribute("aria-label", messages.sectionsLabel);
  const page = ownerDocument.createElement("main");
  page.className = "settings-page";
  const pageContent = ownerDocument.createElement("div");
  pageContent.className = "settings-page__content";
  page.append(pageContent);
  sidebar.append(navigation);
  layout.append(sidebar, page);
  frame.append(header, layout);
  surface.append(frame);
  surface.setAttribute("aria-labelledby", brandTitle.id);
  shadow.append(style, surface);
  ownerDocument.body.append(root);

  const navigationState = new RendererSettingsNavigationState(resolvedRegistry);
  const navigationButtons = new Map<string, HTMLButtonElement>();
  const dynamicPagesById = new Map<string, RendererSettingsDynamicPageEntry>();
  let activePageId = navigationState.activePageId;
  let activePageDefinition: RendererSettingsPageDefinition | null = null;
  let activePageRevision: string | undefined;
  let activeScope: RendererSettingsPageScope | null = null;
  let activeCleanup: (() => void) | null = null;
  let opener: HTMLElement | null = null;
  let railPage: RendererSettingsRailPage | null = null;
  let lifecycleGeneration = 0;
  let disposed = false;

  const resolvePage = (pageId: string): RendererSettingsPageDefinition | undefined =>
    resolvedRegistry.getPage(pageId) ?? dynamicPagesById.get(pageId)?.definition;

  const disposeActivePage = (): void => {
    activeScope?.dispose();
    activeScope = null;
    activePageDefinition = null;
    activePageRevision = undefined;
    const cleanup = activeCleanup;
    activeCleanup = null;
    try {
      cleanup?.();
    } catch {
      // A contributed page cannot block shell navigation or disposal.
    }
  };

  const renderMountFailure = (): void => {
    pageContent.replaceChildren();
    const error = ownerDocument.createElement("div");
    error.className = "settings-page-error";
    error.textContent = messages.pageUnavailable;
    pageContent.append(error);
  };

  const navigateToPage = (pageId: string): boolean => {
    if (disposed || !resolvePage(pageId)) return false;
    activatePage(pageId);
    if (!surface.hidden) focusActiveNavigation();
    return true;
  };

  const activatePage = (pageId: string): void => {
    const definition = resolvePage(pageId);
    if (!definition) throw new Error(`Unknown settings page: ${pageId}`);
    if (resolvedRegistry.getPage(pageId)) {
      navigationState.select(pageId);
    }
    activePageId = pageId;
    disposeActivePage();
    activePageDefinition = definition;
    activePageRevision = dynamicPagesById.get(pageId)?.revision;
    setActiveNavigation(navigationButtons, pageId);
    pageContent.replaceChildren();
    const scope = new RendererSettingsPageScope();
    activeScope = scope;
    try {
      activeCleanup =
        definition.mount({
          content: pageContent,
          signal: scope.signal,
          runLatest: (operation, handlers) => scope.runLatest(operation, handlers),
          navigateToPage,
        }) ?? null;
    } catch {
      scope.dispose();
      activeScope = null;
      renderMountFailure();
    }
  };

  const createNavigationSection = (label: string, sectionId: string): HTMLElement => {
    const section = ownerDocument.createElement("div");
    section.className = "settings-nav-section-label";
    section.dataset.navSection = sectionId;
    section.textContent = label;
    return section;
  };

  const createNavigationButton = (
    definition: RendererSettingsPageDefinition,
    entry?: RendererSettingsDynamicPageEntry,
  ): HTMLButtonElement => {
    const button = ownerDocument.createElement("button");
    button.type = "button";
    button.className = "settings-nav-button";
    button.dataset.pageId = definition.id;
    if (entry) button.dataset.extensionId = entry.extensionId;
    const iconUrl = parseSafeExtensionIconUrl(entry?.iconDataUrl);
    if (iconUrl) {
      const image = ownerDocument.createElement("img");
      image.className = "settings-nav-button__plugin-icon";
      image.alt = "";
      image.width = 16;
      image.height = 16;
      image.decoding = "async";
      image.addEventListener(
        "error",
        () => {
          image.replaceWith(createRendererSettingsIcon(definition.icon, 17));
        },
        { once: true },
      );
      image.src = iconUrl;
      button.append(image);
    } else {
      button.append(createRendererSettingsIcon(definition.icon, 17));
    }
    const label = ownerDocument.createElement("span");
    label.textContent = definition.label;
    button.append(label);
    return button;
  };

  const starLink = ownerDocument.createElement("a");
  starLink.className = "settings-nav-button settings-nav-star-link";
  starLink.href = "https://github.com/ChenRanReal/CodeXPlusPlus";
  starLink.target = "_blank";
  starLink.rel = "noopener noreferrer";
  starLink.setAttribute("aria-label", messages.starOnGitHub);
  starLink.title = messages.starOnGitHub;
  starLink.append(createRendererSettingsIcon("github", 17));
  const starLabel = ownerDocument.createElement("span");
  starLabel.textContent = messages.starOnGitHub;
  starLink.append(starLabel);

  const renderNavigation = (): void => {
    dynamicPagesById.clear();
    navigationButtons.clear();
    const pluginEntries = pluginPages?.getPages() ?? [];
    for (const entry of pluginEntries) {
      if (!resolvedRegistry.getPage(entry.definition.id)) {
        dynamicPagesById.set(entry.definition.id, entry);
      }
    }

    const agentPageIds = new Set(["connections", "accounts", "model-sources"]);
    const agentPages = resolvedRegistry.pages.filter((definition) =>
      agentPageIds.has(definition.id),
    );
    const otherPages = resolvedRegistry.pages.filter(
      (definition) => !agentPageIds.has(definition.id),
    );
    const nodes: HTMLElement[] = [];
    if (agentPages.length > 0) {
      nodes.push(createNavigationSection(messages.agentsSection, "agents"));
      for (const definition of agentPages) {
        const button = createNavigationButton(definition);
        navigationButtons.set(definition.id, button);
        nodes.push(button);
      }
    }
    if (otherPages.some((definition) => definition.id !== "about")) {
      nodes.push(createNavigationSection(messages.generalSection, "general"));
    }
    let pluginsAndOtherRendered = false;

    const appendPluginsSection = (): void => {
      if (pluginEntries.length === 0) return;
      nodes.push(createNavigationSection(messages.pluginsSection, "plugins"));
      for (const entry of pluginEntries) {
        if (!dynamicPagesById.has(entry.definition.id)) continue;
        const button = createNavigationButton(entry.definition, entry);
        navigationButtons.set(entry.definition.id, button);
        nodes.push(button);
      }
    };

    for (const definition of otherPages) {
      if (definition.id === "about" && !pluginsAndOtherRendered) {
        appendPluginsSection();
        nodes.push(createNavigationSection(messages.otherSection, "other"));
        pluginsAndOtherRendered = true;
      }
      const button = createNavigationButton(definition);
      navigationButtons.set(definition.id, button);
      nodes.push(button);
    }

    if (!pluginsAndOtherRendered) {
      appendPluginsSection();
    }

    nodes.push(starLink);
    navigation.replaceChildren(...nodes);
    setActiveNavigation(navigationButtons, activePageId);
  };

  renderNavigation();

  const unsubscribePluginPages =
    pluginPages?.subscribe(() => {
      if (disposed) return;
      renderNavigation();
      if (!surface.hidden) {
        const resolved = resolvePage(activePageId);
        if (!resolved) {
          const fallbackPageId = resolvedRegistry.getPage("desktop-extensions")
            ? "desktop-extensions"
            : resolvedRegistry.defaultPageId;
          activatePage(fallbackPageId);
        } else {
          const nextDynamic = dynamicPagesById.get(activePageId);
          const changed =
            resolved !== activePageDefinition ||
            (nextDynamic !== undefined && nextDynamic.revision !== activePageRevision);
          if (changed) {
            activatePage(activePageId);
          }
        }
      }
    }) ?? null;

  const supported = true;
  const focusActiveNavigation = (): void => {
    navigationButtons.get(activePageId)?.focus({ preventScroll: true, focusVisible: false });
  };
  const finishClose = (focusOpener: boolean): void => {
    disposeActivePage();
    navigationState.reset();
    activePageId = navigationState.activePageId;
    const focusTarget = focusOpener ? opener : null;
    opener = null;
    const closeGeneration = ++lifecycleGeneration;
    const restoreFocus = (): void => {
      if (
        !disposed &&
        closeGeneration === lifecycleGeneration &&
        surface.hidden &&
        focusTarget?.isConnected
      ) {
        focusTarget.focus();
      }
    };
    ownerDocument.defaultView?.setTimeout(restoreFocus, 0);
  };
  const onNavigationClick = (event: MouseEvent): void => {
    const target =
      event.target instanceof Element
        ? event.target.closest<HTMLButtonElement>("button[data-page-id]")
        : null;
    const pageId = target?.dataset.pageId;
    if (!pageId || pageId === activePageId || !resolvePage(pageId)) return;
    activatePage(pageId);
    target.focus();
  };
  const hide = (restoreFocus: boolean): void => {
    if (disposed || surface.hidden) return;
    closeRestartDialog();
    surface.hidden = true;
    railPage?.dispose();
    railPage = null;
    ownerDocument.removeEventListener("keydown", onKeyDown, true);
    finishClose(restoreFocus);
    onOpenChange?.(false);
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    // A page-owned modal (for example a credential import or release announcement) closes first.
    if (
      shadow.querySelector("dialog[open]") ||
      ownerDocument.querySelector(`[${RELEASE_ANNOUNCEMENT_DIALOG_ATTRIBUTE}]`)
    ) {
      return;
    }
    event.preventDefault();
    hide(true);
  };
  const closeRestartDialog = (): void => {
    const dialog = restartDialog;
    restartDialog = null;
    if (!dialog) return;
    if (dialog.open) dialog.close();
    dialog.remove();
  };

  const setRestarting = (next: boolean): void => {
    restarting = next;
    if (restartButton) {
      restartButton.disabled = next;
      restartButton.toggleAttribute("data-restarting", next);
    }
    if (restartButtonLabel) {
      restartButtonLabel.textContent = next ? messages.restartInProgress : messages.restartAction;
    }
  };

  const openRestartDialog = (): void => {
    if (disposed || !getRestartClient || restarting || restartDialog) return;
    const dialog = ownerDocument.createElement("dialog");
    dialog.className = "settings-account-dialog settings-credential-dialog settings-restart-dialog";
    dialog.dataset.codexhostRestartDialog = "";
    const heading = ownerDocument.createElement("h2");
    heading.id = "codexhost-restart-dialog-title";
    heading.textContent = messages.restartConfirmTitle;
    dialog.setAttribute("aria-labelledby", heading.id);
    const detail = ownerDocument.createElement("p");
    detail.id = "codexhost-restart-dialog-detail";
    detail.textContent = messages.restartConfirmDetail;
    dialog.setAttribute("aria-describedby", detail.id);
    const statusText = ownerDocument.createElement("p");
    statusText.className = "settings-restart-dialog__status";
    statusText.setAttribute("role", "status");
    statusText.hidden = true;
    const errorText = ownerDocument.createElement("p");
    errorText.className = "settings-restart-dialog__error";
    errorText.setAttribute("role", "alert");
    errorText.hidden = true;
    const actions = ownerDocument.createElement("div");
    actions.className = "settings-credential-dialog__actions";
    const cancelButton = ownerDocument.createElement("button");
    cancelButton.type = "button";
    cancelButton.className = "settings-command-button settings-command-button--secondary";
    cancelButton.textContent = messages.restartConfirmCancel;
    cancelButton.setAttribute("autofocus", "");
    const confirmButton = ownerDocument.createElement("button");
    confirmButton.type = "button";
    confirmButton.className = "settings-command-button";
    confirmButton.dataset.codexhostRestartConfirm = "";
    confirmButton.textContent = messages.restartConfirmButton;
    actions.append(cancelButton, confirmButton);
    dialog.append(heading, detail, statusText, errorText, actions);

    const onCancelClick = (): void => {
      if (restarting) return;
      dialog.close();
    };
    const onConfirmClick = (): void => {
      if (disposed || restarting) return;
      const client = getRestartClient();
      if (!client?.restartHost) {
        errorText.textContent = messages.restartUnavailable;
        errorText.hidden = false;
        return;
      }
      errorText.textContent = "";
      errorText.hidden = true;
      statusText.textContent = messages.restartInProgressDetail;
      statusText.hidden = false;
      setRestarting(true);
      cancelButton.disabled = true;
      confirmButton.disabled = true;
      confirmButton.textContent = messages.restartInProgress;
      dialog.setAttribute("aria-busy", "true");
      void client.restartHost().catch((cause: unknown) => {
        if (disposed || restartDialog !== dialog) return;
        setRestarting(false);
        cancelButton.disabled = false;
        confirmButton.disabled = false;
        confirmButton.textContent = messages.restartConfirmButton;
        dialog.setAttribute("aria-busy", "false");
        statusText.hidden = true;
        errorText.textContent =
          cause instanceof Error && cause.message.trim() ? cause.message : messages.restartFailed;
        errorText.hidden = false;
      });
    };
    const onDialogKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation?.();
      if (!restarting) dialog.close();
    };
    const onDialogCancel = (event: Event): void => {
      if (restarting) event.preventDefault();
    };
    const onDialogClose = (): void => {
      if (restartDialog === dialog) restartDialog = null;
      dialog.remove();
    };
    cancelButton.addEventListener("click", onCancelClick);
    confirmButton.addEventListener("click", onConfirmClick);
    dialog.addEventListener("keydown", onDialogKeyDown);
    dialog.addEventListener("cancel", onDialogCancel);
    dialog.addEventListener("close", onDialogClose, { once: true });
    restartDialog = dialog;
    surface.append(dialog);
    dialog.showModal();
  };

  const onCloseClick = (): void => api.close();
  navigation.addEventListener("click", onNavigationClick);
  restartButton?.addEventListener("click", openRestartDialog);
  closeButton.addEventListener("click", onCloseClick);

  const api: RendererSettingsShell = {
    root,
    surface,
    registry: resolvedRegistry,
    supported,
    get activePageId() {
      return activePageId;
    },
    get open() {
      return !surface.hidden;
    },
    openSettings(nextOpener, pageId = resolvedRegistry.defaultPageId) {
      if (disposed || !supported) return false;
      renderNavigation();
      if (!resolvePage(pageId)) return false;
      lifecycleGeneration += 1;
      opener = nextOpener?.isConnected ? nextOpener : null;
      activatePage(pageId);
      if (surface.hidden) {
        railPage = attachRendererSettingsRailPage({
          ownerDocument,
          surface,
          onNavigateAway: () => hide(false),
        });
        surface.hidden = false;
        ownerDocument.addEventListener("keydown", onKeyDown, true);
        onOpenChange?.(true);
      }
      queueMicrotask(focusActiveNavigation);
      return true;
    },
    navigateToPage,
    close() {
      hide(true);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      opener = null;
      unsubscribePluginPages?.();
      closeRestartDialog();
      navigation.removeEventListener("click", onNavigationClick);
      restartButton?.removeEventListener("click", openRestartDialog);
      closeButton.removeEventListener("click", onCloseClick);
      ownerDocument.removeEventListener("keydown", onKeyDown, true);
      railPage?.dispose();
      railPage = null;
      disposeActivePage();
      root.remove();
    },
  };
  return api;
}

export function installRendererSettingsShell(
  definitions?: readonly RendererSettingsPageDefinition[],
  messages: RendererSettingsMessages = DEFAULT_RENDERER_SETTINGS_MESSAGES,
  ownerDocument: Document = document,
  options: RendererSettingsShellOptions = {},
): RendererSettingsShell {
  const registry = definitions
    ? createRendererSettingsPageRegistry(definitions)
    : createDefaultRendererSettingsRegistry(messages);
  const ownerWindow = ownerDocument.defaultView ?? window;
  ownerWindow.__codexhostSettingsShellV1?.dispose();
  const shell = mountRendererSettingsShell(registry, ownerDocument, messages, options);
  ownerWindow.__codexhostSettingsShellV1 = shell;
  const dispose = shell.dispose.bind(shell);
  shell.dispose = () => {
    dispose();
    if (ownerWindow.__codexhostSettingsShellV1 === shell) {
      delete ownerWindow.__codexhostSettingsShellV1;
    }
  };
  return shell;
}
