import type { AppLoginState } from "@codexplus/shared-contracts";

import type { RendererModelClient } from "../renderer-model-client.js";
import type { RendererSettingsPageDefinition, RendererSettingsPageMountContext } from "./core.js";
import type { RendererSettingsMessages } from "./localization.js";
import {
  createPreferenceGroup,
  createPreferenceItem,
  createPreferenceSwitch,
  preferenceId,
} from "./preference-ui.js";

/** The Host owns the Launcher login entry; the page only reads and updates that state. */
export type RendererAppLoginClient = Pick<
  RendererModelClient,
  "readAppLogin" | "setAppLoginEnabled"
>;

/** Login startup for the current user, shown beside the other CodeX++ settings. */
export function createStartupSettingsPage(
  messages: RendererSettingsMessages,
  getClient: () => RendererAppLoginClient | null = () => null,
): RendererSettingsPageDefinition {
  return Object.freeze({
    id: "startup",
    label: messages.pageLabels.startup,
    icon: "zap",
    mount(context: RendererSettingsPageMountContext) {
      const document = context.content.ownerDocument;
      const heading = document.createElement("div");
      heading.className = "settings-section-label";
      heading.textContent = messages.pageLabels.startup;

      const description = document.createElement("p");
      description.className = "settings-page-description";
      description.textContent = messages.startupDescription;

      const { group, card } = createPreferenceGroup(document, messages.startupGroup);
      const controlId = preferenceId("app-login");
      const row = createPreferenceItem(document, {
        title: messages.startupTitle,
        description: messages.startupDetail,
        controlId,
      });
      const toggle = createPreferenceSwitch(document, controlId, row.description.id);
      row.item.append(toggle);
      card.append(row.item);

      const note = document.createElement("p");
      note.className = "settings-page-description";
      note.setAttribute("role", "status");
      const error = document.createElement("p");
      error.className = "settings-page-description";
      error.setAttribute("role", "alert");
      context.content.append(heading, description, group, note, error);

      let state: AppLoginState | null = null;
      let loading = false;
      let saving = false;
      let generation = 0;

      const client = (): {
        read(): Promise<AppLoginState>;
        set(enabled: boolean): Promise<AppLoginState>;
      } | null => {
        const candidate = getClient();
        const read = candidate?.readAppLogin;
        const set = candidate?.setAppLoginEnabled;
        return read && set ? { read, set } : null;
      };

      /** Reflect the settled Host state; never assume a write succeeded. */
      const render = () => {
        const unavailable = client() === null || state?.status === "unavailable";
        const conflict = state?.status !== "on" && state?.officialCodexLogin === true;
        // While a write is in flight keep the value the user chose; the Host answer
        // replaces it as soon as the Launcher settles.
        if (!saving) toggle.checked = state?.status === "on";
        toggle.disabled = loading || saving || unavailable || conflict;
        note.textContent = unavailable
          ? messages.startupUnavailable
          : conflict
            ? messages.startupConflict
            : state?.status === "invalid"
              ? messages.startupInvalid.replace("{reason}", state.reason ?? "")
              : "";
        note.hidden = note.textContent.length === 0;
        error.hidden = error.textContent.length === 0;
      };

      const refresh = async (clearError = true) => {
        const current = ++generation;
        const active = client();
        if (!active) {
          state = null;
          loading = false;
          render();
          return;
        }
        loading = true;
        render();
        try {
          const value = await active.read();
          if (current !== generation || context.signal.aborted) return;
          state = value;
          if (clearError) error.textContent = "";
        } catch {
          if (current !== generation || context.signal.aborted) return;
          state = null;
          error.textContent = messages.startupFailed;
        } finally {
          if (current === generation && !context.signal.aborted) {
            loading = false;
            render();
          }
        }
      };

      const apply = async (enabled: boolean) => {
        const active = client();
        if (!active || saving) return;
        const current = ++generation;
        saving = true;
        error.textContent = "";
        render();
        try {
          const value = await active.set(enabled);
          if (current !== generation || context.signal.aborted) return;
          state = value;
        } catch {
          if (current === generation && !context.signal.aborted) {
            error.textContent = messages.startupFailed;
          }
        } finally {
          if (current === generation && !context.signal.aborted) {
            saving = false;
            render();
          }
        }
        // A conflict or an invalid entry changes what the switch may offer; read
        // the Launcher's settled state instead of trusting the requested value.
        if (!context.signal.aborted) await refresh(false);
      };

      toggle.addEventListener("change", () => {
        void apply(toggle.checked);
      });
      void refresh();
      return () => {
        generation += 1;
      };
    },
  });
}
