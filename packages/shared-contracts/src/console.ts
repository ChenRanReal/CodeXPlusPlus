import { z } from "zod";

/** A validated, visible project announcement; disabled documents become null. */
export const consoleAnnouncementSchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
  type: z.enum(["info", "warning", "danger"]),
  body: z
    .string()
    .trim()
    .min(1)
    .max(16 * 1024),
});

export type ConsoleAnnouncement = z.infer<typeof consoleAnnouncementSchema>;

/** Opens the local codexplus console in the default browser. Local Host only. */
export const CONSOLE_OPEN_METHOD = "codexplus/console/open";

export const consoleOpenParamsSchema = z.strictObject({});

export const consoleOpenResultSchema = z.strictObject({
  /** The console address. */
  url: z
    .string()
    .max(2048)
    .regex(/^http:\/\/(?:127\.0\.0\.1|localhost):\d{1,5}\/(?:\?.*)?$/u),
});

export type ConsoleOpenResult = z.infer<typeof consoleOpenResultSchema>;

/** Restarts the local CodeX++ Desktop and background Host service. Local Host only. */
export const HOST_RESTART_METHOD = "codexplus/restart";

export const hostRestartParamsSchema = z.strictObject({});

export const hostRestartResultSchema = z.strictObject({
  restarting: z.literal(true),
});

export type HostRestartResult = z.infer<typeof hostRestartResultSchema>;

/** Reads or changes whether CodeX++ opens at login. Local Launcher-managed Host only. */
export const APP_LOGIN_METHOD = "codexplus/app-login";

export const appLoginRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("status") }),
  z.strictObject({ action: z.literal("set"), enabled: z.boolean() }),
]);

export const appLoginStateSchema = z.strictObject({
  /** `unavailable`: this Host cannot manage the login item (no Launcher or remote SSH). */
  status: z.enum(["on", "off", "invalid", "unavailable"]),
  /** Explains `invalid` or `unavailable`, or why the Launcher refused a change. */
  reason: z.string().max(2048).optional(),
  /** Official Codex Desktop also starts at login, so both would start separately. */
  officialCodexLogin: z.boolean(),
});

export type AppLoginRequest = z.infer<typeof appLoginRequestSchema>;
export type AppLoginState = z.infer<typeof appLoginStateSchema>;

/**
 * Host methods the local console may call through the Host Runtime's console
 * channel: the settings Codex exposes, never Thread or Turn operations.
 */
export const CONSOLE_HOST_METHODS = Object.freeze([
  "codexplus/console/remote-connections",
  "codexplus/runtime/status",
  "codexplus/remote/ssh-setup",
  "codexplus/harness/plugins/list",
  "codexplus/harness/display-settings/capabilities",
  "codexplus/harness/display-settings/get",
  "codexplus/harness/display-settings/set",
  "codexplus/harness/inspect",
  "codexplus/harness/installation",
  "codexplus/harness/installation/start",
  "codexplus/harness/installation/status",
  "codexplus/harness/launch-settings/get",
  "codexplus/harness/launch-settings/set",
  "codexplus/harness/web-ui/open",
  "codexplus/harness/accounts/sources",
  "codexplus/harness/accounts/list",
  "codexplus/harness/accounts/inspect",
  "codexplus/harness/account-directory/list",
  "codexplus/harness/account-directory/add",
  "codexplus/harness/account-directory/select",
  "codexplus/harness/account-directory/remove",
  "codexplus/harness/credential-imports",
  "codexplus/harness/session-import/sources",
  "codexplus/harness/session-import/list",
  "codexplus/harness/session-import/import",
  "codexplus/account/list",
  "codexplus/account/refresh",
  "codexplus/account/usage/inspect",
  "codexplus/usage/model-prices/get",
  "codexplus/usage/model-prices/set",
  "codexplus/usage/model-prices/default",
  "codexplus/usage/statistics/get",
  "codexplus/host-schedules/list",
  "codexplus/host-schedules/save",
  "codexplus/host-schedules/delete",
  "codexplus/host-schedules/run",
  "codexplus/workflows/list",
  "codexplus/workflows/template/save",
  "codexplus/workflows/template/delete",
  "codexplus/workflows/run/start",
  "codexplus/workflows/run/action",
  "codexplus/update/check",
  "codexplus/update/start",
  "codexplus/update/status",
  HOST_RESTART_METHOD,
] as const);

export type ConsoleHostMethod = (typeof CONSOLE_HOST_METHODS)[number];

export function isConsoleHostMethod(method: string): method is ConsoleHostMethod {
  return (CONSOLE_HOST_METHODS as readonly string[]).includes(method);
}
