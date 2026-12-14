import { RENDERER_SETTINGS_BRAND_NAME, type RendererSettingsMessages } from "./localization.js";

/** Use the current product name when displaying upstream release prose. */
export function releaseProse(text: string): string {
  // Upstream notes may predate the rename and still say CodexHost; the internal
  // package name codexplus is not user-facing prose either.
  return text.replace(/\b(?:codexhost|codexplus)\b/giu, RENDERER_SETTINGS_BRAND_NAME);
}

/** Render a snippet, keeping legacy command and package names intact when copied. */
export function releaseSnippet(
  document: Pick<Document, "createElement">,
  snippet: string,
  messages: RendererSettingsMessages,
): HTMLElement {
  if (!/codexplus/iu.test(snippet)) {
    const code = document.createElement("code");
    code.textContent = snippet;
    return code;
  }
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "settings-update-command__copy";
  copy.textContent = messages.updateCopyCommand;
  copy.onclick = async () => {
    try {
      const clipboard = copy.ownerDocument.defaultView?.navigator.clipboard;
      if (!clipboard) {
        copy.textContent = messages.updateCopyFailed;
        return;
      }
      await clipboard.writeText(snippet);
      copy.textContent = messages.updateCommandCopied;
    } catch {
      copy.textContent = messages.updateCopyFailed;
    }
  };
  return copy;
}
