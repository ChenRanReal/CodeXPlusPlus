import { stripVTControlCharacters } from "node:util";

import { grokPermissionModeSessionMeta, type GrokPermissionMode } from "./permission-modes.js";

export const GROK_PERMISSION_MODE_METHOD = "_x.ai/yolo_mode_changed";
const permissionManagerLog = "xai_grok_workspace::permission::manager=info";
const unifiedPermissionLog = "xai_grok_pager_agent_host=debug";
const unifiedPermissionModes = { ask: "Ask", auto: "Auto", "always-approve": "AlwaysApprove" };

export function grokPermissionLogFilter(existing: string | undefined): string {
  return [existing, permissionManagerLog, unifiedPermissionLog].filter(Boolean).join(",");
}

/**
 * Confirms the effective permission mode through the native process's diagnostics.
 * Legacy Grok reports two applied flags. Unified Grok reports the outcome for a Session.
 */
export class GrokPermissionConfirmation {
  readonly #expected: { yoloMode: boolean; autoMode: boolean };
  readonly #completion = Promise.withResolvers<undefined>();
  #yolo: boolean | undefined;
  #auto: boolean | undefined;
  #buffer = "";

  constructor(
    private readonly mode: GrokPermissionMode,
    private readonly sessionId?: string,
  ) {
    this.#expected = grokPermissionModeSessionMeta(mode);
  }

  get completed(): Promise<void> {
    return this.#completion.promise;
  }

  accept(chunk: string): void {
    this.#buffer += chunk;
    let newline: number;
    while ((newline = this.#buffer.indexOf("\n")) !== -1) {
      const line = stripVTControlCharacters(this.#buffer.slice(0, newline)).trimEnd();
      this.#buffer = this.#buffer.slice(newline + 1);
      const unified =
        /^\d{4}-\d{2}-\d{2}T\S+\s+DEBUG\s+(?:.*?: )?permission mode change from grok TUI session_id=(\S+) reach=(\S+) outcome=(.+)$/.exec(
          line,
        );
      if (unified) {
        if (unified[1] !== this.sessionId) continue;
        if (
          unified[2] === "AsRequested" &&
          (unified[3] === "Unchanged" ||
            unified[3]?.startsWith(`Set { mode: ${unifiedPermissionModes[this.mode]},`))
        ) {
          this.#completion.resolve(undefined);
        } else {
          this.reject(new Error("Grok did not apply the requested Permission Mode"));
        }
        continue;
      }
      const match =
        /^\d{4}-\d{2}-\d{2}T\S+\s+INFO\s+(?:.*?: )?(always-approve|auto permission mode) set to: (true|false)$/.exec(
          line,
        );
      if (!match) continue;
      const value = match[2] === "true";
      if (match[1] === "always-approve") this.#yolo = value;
      else this.#auto = value;
      if (
        (this.#yolo !== undefined && this.#yolo !== this.#expected.yoloMode) ||
        (this.#auto !== undefined && this.#auto !== this.#expected.autoMode)
      ) {
        this.reject(new Error("Grok did not apply the requested Permission Mode"));
      } else if (this.#yolo !== undefined && this.#auto !== undefined) {
        this.#completion.resolve(undefined);
      }
    }
    // A partial diagnostic line must not retain unbounded process output.
    if (this.#buffer.length > 16_384) this.#buffer = "";
  }

  reject(error: Error): void {
    this.#completion.reject(error);
  }
}
