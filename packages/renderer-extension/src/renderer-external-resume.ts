import { committedReactAncestors } from "@codexhost/desktop-control/renderer-bindings";

import { CODEX_COMPOSER_SELECTOR } from "./renderer-composer-dom.js";
import { rendererHarnessMessages } from "./renderer-harness-localization.js";
import {
  findNativeComposerController,
  focusNativeComposerWithDraft,
} from "./renderer-native-composer-controller.js";
import type { RendererSettingsLocale } from "./settings/localization.js";

const PRIMARY_BUTTON = "button.size-token-button-composer[aria-label]";
const NATIVE_EDITOR = '[contenteditable="true"][role="textbox"]';

/** Identify the Resume button by its committed handler, independently of Desktop's language. */
function isNativeResumeButton(button: HTMLButtonElement): boolean {
  if (!button.matches(PRIMARY_BUTTON)) return false;
  const key = Object.getOwnPropertyNames(button).find((name) => name.startsWith("__reactFiber$"));
  if (!key) return false;

  let primaryAction: unknown;
  for (const { memoizedProps } of committedReactAncestors(Reflect.get(button, key))) {
    const props = memoizedProps as Record<string, unknown> | null | undefined;
    if (typeof props?.onResume === "function" && "isResumePending" in props) {
      return primaryAction === props.onResume;
    }
    if (typeof props?.onClick === "function" && props.supportsMorphing === true) {
      primaryAction = props.onClick;
    }
  }
  return false;
}

/** Find the single native editor that belongs to this Composer. */
function nativeEditor(composer: Element): HTMLElement | undefined {
  const editors = [...composer.querySelectorAll<HTMLElement>(NATIVE_EDITOR)].filter(
    (editor) => editor.closest(CODEX_COMPOSER_SELECTOR) === composer,
  );
  return editors.length === 1 ? editors[0] : undefined;
}

/** Label and handle the native Resume action for one External Thread Composer. */
export function createRendererExternalResumeControl(composer: Element) {
  let labeled: {
    button: HTMLButtonElement;
    nativeLabel: string | null;
    nativeTitle: string | null;
    applied: string;
  } | null = null;

  /** Restore label attributes still owned by this control. */
  const restore = () => {
    if (!labeled) return;
    const { button, nativeLabel, nativeTitle, applied } = labeled;
    if (button.getAttribute("aria-label") === applied) {
      if (nativeLabel === null) button.removeAttribute("aria-label");
      else button.setAttribute("aria-label", nativeLabel);
    }
    if (button.getAttribute("title") === applied) {
      if (nativeTitle === null) button.removeAttribute("title");
      else button.setAttribute("title", nativeTitle);
    }
    labeled = null;
  };

  return {
    /** Show message-based continuation only when the native button and editor can be bound. */
    update(locale: RendererSettingsLocale | null): void {
      const editor = locale === null ? undefined : nativeEditor(composer);
      const buttons =
        editor && findNativeComposerController(editor)
          ? [...composer.querySelectorAll<HTMLButtonElement>(PRIMARY_BUTTON)].filter(
              (button) =>
                button.closest(CODEX_COMPOSER_SELECTOR) === composer &&
                isNativeResumeButton(button),
            )
          : [];
      const button = buttons.length === 1 ? buttons[0] : undefined;
      const label =
        locale === null ? undefined : rendererHarnessMessages(locale).continueWithMessage;
      if (
        labeled &&
        button === labeled.button &&
        label === labeled.applied &&
        button.getAttribute("aria-label") === label
      )
        return;
      restore();
      if (!button || !label) return;
      labeled = {
        button,
        nativeLabel: button.getAttribute("aria-label"),
        nativeTitle: button.getAttribute("title"),
        applied: label,
      };
      button.setAttribute("aria-label", label);
      button.title = label;
    },

    /** Prefill the draft only when the clicked button still belongs to the current External Thread. */
    prepareDraft(
      button: HTMLButtonElement,
      locale: RendererSettingsLocale,
      isCurrentThread: () => boolean,
    ): boolean {
      if (
        button.disabled ||
        button.getAttribute("aria-disabled") === "true" ||
        button.closest(CODEX_COMPOSER_SELECTOR) !== composer ||
        !isNativeResumeButton(button) ||
        !isCurrentThread()
      )
        return false;
      const editor = nativeEditor(composer);
      return (
        editor?.isConnected === true &&
        focusNativeComposerWithDraft(editor, rendererHarnessMessages(locale).continuationDraft)
      );
    },
    dispose: restore,
  };
}
