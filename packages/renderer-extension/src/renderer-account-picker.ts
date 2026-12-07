import createElement from "lucide/dist/esm/createElement.mjs";
import Check from "lucide/dist/esm/icons/check.mjs";

import type { RendererSettingsLocale } from "./settings/localization.js";

const MENU_CLASSES =
  "fixed z-50 overflow-hidden rounded-xl bg-token-dropdown-background/90 text-token-foreground shadow-lg backdrop-blur-xl";
const OPTION_CLASSES =
  "flex w-full cursor-interaction items-center gap-2 rounded-lg px-2 py-2 text-left text-sm text-token-foreground outline-none enabled:hover:bg-token-list-hover-background enabled:active:bg-token-foreground/15 disabled:cursor-not-allowed disabled:opacity-40";
const HEADING_CLASSES = "px-2 pb-1 pt-1.5 text-sm text-token-text-tertiary";

export const ACCOUNT_CONTROL_ATTRIBUTE = "data-codexhost-account-control";

export interface ComposerAccountChoice {
  readonly id: string;
  readonly label: string;
  readonly current: boolean;
}

export interface ComposerAccountPickerView {
  readonly visible: boolean;
  readonly disabled: boolean;
  readonly label: string;
  readonly title: string;
  readonly hint: string;
  readonly menuLabel: string;
  readonly choices: readonly ComposerAccountChoice[];
}

export const HIDDEN_COMPOSER_ACCOUNT_PICKER: ComposerAccountPickerView = {
  visible: false,
  disabled: false,
  label: "",
  title: "",
  hint: "",
  menuLabel: "Account",
  choices: [],
};

interface DirectoryAccountLike {
  readonly id: string;
  readonly label: string;
  readonly signedIn: boolean;
  readonly current: boolean;
}

interface DirectoryGroupLike {
  readonly harnessId: string;
  readonly accounts: readonly DirectoryAccountLike[];
}

function copy(locale: RendererSettingsLocale): {
  menuLabel: string;
  draftTitle: (label: string) => string;
  lockedTitle: (label: string) => string;
  hint: string;
} {
  if (locale === "zh-CN") {
    return {
      menuLabel: "账号",
      draftTitle: (label) => `账号：${label}`,
      lockedTitle: (label) => `新对话将使用：${label}`,
      hint: "切换后开始新对话",
    };
  }
  return {
    menuLabel: "Account",
    draftTitle: (label) => `Account: ${label}`,
    lockedTitle: (label) => `New chat uses: ${label}`,
    hint: "Switching starts a new chat",
  };
}

export function composerAccountSwitchNotice(locale: RendererSettingsLocale, label: string): string {
  return locale === "zh-CN"
    ? `已切换到 ${label}。当前对话仍使用启动时的账号，新对话会使用这个账号。`
    : `Switched to ${label}. This chat keeps the account it started with; the new chat uses the selected account.`;
}

export function composerAccountSwitchFailed(locale: RendererSettingsLocale): string {
  return locale === "zh-CN" ? "账号切换失败，请重试。" : "Couldn't switch accounts. Try again.";
}

function signedInChoices(accounts: readonly DirectoryAccountLike[]): ComposerAccountChoice[] {
  return accounts
    .filter((account) => account.signedIn)
    .map((account) => ({ id: account.id, label: account.label, current: account.current }));
}

/** Account row for the model menu. Hidden unless the Harness has two signed-in accounts. */
export function composerAccountPickerView(input: {
  agent: string;
  phase: "draft" | "locked";
  locale: RendererSettingsLocale;
  disabled: boolean;
  accounts: readonly DirectoryAccountLike[] | undefined;
}): ComposerAccountPickerView {
  const text = copy(input.locale);
  const choices = signedInChoices(input.accounts ?? []);
  if (input.agent === "codex" || choices.length < 2) {
    return { ...HIDDEN_COMPOSER_ACCOUNT_PICKER, menuLabel: text.menuLabel };
  }
  const current = choices.find((account) => account.current) ?? choices[0];
  if (!current) return { ...HIDDEN_COMPOSER_ACCOUNT_PICKER, menuLabel: text.menuLabel };
  const locked = input.phase === "locked";
  return {
    visible: true,
    disabled: input.disabled,
    label: current.label,
    title: locked ? text.lockedTitle(current.label) : text.draftTitle(current.label),
    hint: locked ? text.hint : "",
    menuLabel: text.menuLabel,
    choices,
  };
}

/** Harnesses whose signed-in current account changed between two directory snapshots. */
export function changedCurrentAccountHarnesses(
  previous: readonly DirectoryGroupLike[],
  next: readonly DirectoryGroupLike[],
): readonly string[] {
  const currentId = (
    groups: readonly DirectoryGroupLike[],
    harnessId: string,
  ): string | undefined =>
    groups
      .find((group) => group.harnessId === harnessId)
      ?.accounts.find((account) => account.current && account.signedIn)?.id;
  const harnessIds = new Set([
    ...previous.map((group) => group.harnessId),
    ...next.map((group) => group.harnessId),
  ]);
  return [...harnessIds].filter((harnessId) => {
    const before = currentId(previous, harnessId);
    const after = currentId(next, harnessId);
    return before !== undefined && after !== undefined && before !== after;
  });
}

export function planComposerAccountSwitch(input: {
  agent: string;
  phase: "draft" | "locked";
  switching: boolean;
  currentAccountId?: string;
  accountId: string;
}): "ignore" | "draft" | "new-thread" {
  if (input.switching || input.agent === "codex" || input.accountId.trim() === "") return "ignore";
  if (input.currentAccountId === input.accountId) return "ignore";
  return input.phase === "locked" ? "new-thread" : "draft";
}

export interface ModelMenuAccountLayer {
  heading: HTMLElement;
  button: HTMLButtonElement;
  divider: HTMLElement;
  menu: HTMLElement;
  sync(view: ComposerAccountPickerView): void;
  open(): void;
  close(): void;
  isOpen(): boolean;
  dispose(): void;
}

function popoverOpen(menu: HTMLElement): boolean {
  try {
    return menu.matches(":popover-open");
  } catch {
    return !menu.hidden;
  }
}

function icon(node: typeof Check, size: number): SVGElement {
  return createElement(node, {
    width: size,
    height: size,
    "aria-hidden": "true",
    focusable: "false",
    strokeWidth: 1.8,
  });
}

function choiceSignature(view: ComposerAccountPickerView): string {
  return [
    view.menuLabel,
    view.hint,
    ...view.choices.map((choice) => `${choice.id}\u0000${choice.label}\u0000${choice.current}`),
  ].join("\n");
}

function fillAccountMenu(menu: HTMLElement, view: ComposerAccountPickerView): void {
  menu.replaceChildren();
  if (view.hint) {
    const hint = document.createElement("div");
    hint.className = HEADING_CLASSES;
    hint.textContent = view.hint;
    menu.append(hint);
  }
  for (const choice of view.choices) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = OPTION_CLASSES;
    button.dataset.accountId = choice.id;
    button.setAttribute("role", "menuitemradio");
    button.setAttribute("aria-checked", String(choice.current));
    const text = document.createElement("span");
    text.textContent = choice.label;
    text.style.flex = "1 1 auto";
    text.style.minWidth = "0";
    text.style.overflow = "hidden";
    text.style.textOverflow = "ellipsis";
    text.style.whiteSpace = "nowrap";
    text.title = choice.label;
    const mark = icon(Check, 14);
    mark.style.flex = "none";
    mark.style.visibility = choice.current ? "visible" : "hidden";
    button.append(text, mark);
    menu.append(button);
  }
}

/** Account row and side menu that the model menu places immediately before the model row. */
export function mountModelMenuAccountLayer(
  composerId: string,
  onSelect: (accountId: string) => void,
  onOpen?: () => void,
): ModelMenuAccountLayer {
  const heading = document.createElement("div");
  heading.className = HEADING_CLASSES;
  heading.hidden = true;

  const button = document.createElement("button");
  button.type = "button";
  button.className = OPTION_CLASSES;
  button.hidden = true;
  button.dataset.openAccountMenu = "true";
  button.setAttribute(ACCOUNT_CONTROL_ATTRIBUTE, composerId);
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-expanded", "false");
  const label = document.createElement("span");
  label.style.flex = "1 1 auto";
  label.style.minWidth = "0";
  label.style.overflow = "hidden";
  label.style.textOverflow = "ellipsis";
  label.style.whiteSpace = "nowrap";
  const chevron = document.createElement("span");
  chevron.textContent = "›";
  chevron.setAttribute("aria-hidden", "true");
  button.append(label, chevron);

  const divider = document.createElement("div");
  divider.className = "my-1 h-px bg-token-border";
  divider.hidden = true;

  const menu = document.createElement("div");
  menu.id = `${composerId}-account-menu`;
  menu.setAttribute("role", "menu");
  menu.setAttribute("popover", "manual");
  menu.className = MENU_CLASSES;
  menu.style.setProperty("position", "fixed", "important");
  menu.style.setProperty("inset", "auto", "important");
  menu.style.setProperty("margin", "0", "important");
  menu.style.setProperty("padding", "4px", "important");
  menu.style.setProperty("border", "0", "important");
  menu.style.setProperty("z-index", "2147483646", "important");
  button.setAttribute("aria-controls", menu.id);
  document.body.append(menu);

  const setExpanded = (open: boolean): void => {
    button.setAttribute("aria-expanded", String(open));
  };
  const close = (): void => {
    if (typeof menu.hidePopover === "function") {
      if (popoverOpen(menu)) menu.hidePopover();
    } else menu.hidden = true;
    setExpanded(false);
  };
  const open = (): void => {
    if (button.disabled || button.hidden || popoverOpen(menu)) return;
    if (typeof menu.showPopover === "function") menu.showPopover();
    else menu.hidden = false;
    setExpanded(true);
    onOpen?.();
  };
  const onToggle = (): void => {
    setExpanded(popoverOpen(menu));
  };
  menu.addEventListener("toggle", onToggle);
  menu.addEventListener("click", (event) => {
    const option = event.target instanceof Element ? event.target.closest("button") : null;
    const accountId = option?.dataset.accountId;
    if (!option || !accountId || option.disabled) return;
    event.preventDefault();
    event.stopPropagation();
    close();
    onSelect(accountId);
  });

  return {
    heading,
    button,
    divider,
    menu,
    sync(view) {
      const signature = choiceSignature(view);
      heading.hidden = !view.visible;
      button.hidden = !view.visible;
      divider.hidden = !view.visible;
      heading.textContent = view.menuLabel;
      label.textContent = view.label;
      label.title = view.label;
      button.title = view.title;
      button.setAttribute("aria-label", view.title || view.menuLabel);
      button.disabled = view.disabled || !view.visible;
      if (!view.visible) close();
      if (menu.dataset.signature === signature) return;
      menu.dataset.signature = signature;
      fillAccountMenu(menu, view);
    },
    open,
    close,
    isOpen: () => popoverOpen(menu),
    dispose() {
      close();
      menu.removeEventListener("toggle", onToggle);
      menu.remove();
      heading.remove();
      button.remove();
      divider.remove();
    },
  };
}
