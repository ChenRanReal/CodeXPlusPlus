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

/** Opens the local codexhost console in the default browser. Local Host only. */
export const CONSOLE_OPEN_METHOD = "codexhost/console/open";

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
export const HOST_RESTART_METHOD = "codexhost/restart";

export const hostRestartParamsSchema = z.strictObject({});

export const hostRestartResultSchema = z.strictObject({
  restarting: z.literal(true),
});

export type HostRestartResult = z.infer<typeof hostRestartResultSchema>;

/**
 * Host methods the local console may call through the Host Runtime's console
 * channel: the settings Codex exposes, never Thread or Turn operations.
 */
export const CONSOLE_HOST_METHODS = Object.freeze([
  "codexhost/console/remote-connections",
  "codexhost/runtime/status",
  "codexhost/remote/ssh-setup",
  "codexhost/harness/plugins/list",
  "codexhost/harness/display-settings/capabilities",
  "codexhost/harness/display-settings/get",
  "codexhost/harness/display-settings/set",
  "codexhost/harness/inspect",
  "codexhost/harness/installation",
  "codexhost/harness/installation/start",
  "codexhost/harness/installation/status",
  "codexhost/harness/launch-settings/get",
  "codexhost/harness/launch-settings/set",
  "codexhost/harness/web-ui/open",
  "codexhost/harness/accounts/sources",
  "codexhost/harness/accounts/list",
  "codexhost/harness/accounts/inspect",
  "codexhost/harness/account-directory/list",
  "codexhost/harness/account-directory/add",
  "codexhost/harness/account-directory/select",
  "codexhost/harness/account-directory/remove",
  "codexhost/harness/credential-imports",
  "codexhost/harness/session-import/sources",
  "codexhost/harness/session-import/list",
  "codexhost/harness/session-import/import",
  "codexhost/account/list",
  "codexhost/account/refresh",
  "codexhost/account/usage/inspect",
  "codexhost/usage/model-prices/get",
  "codexhost/usage/model-prices/set",
  "codexhost/usage/model-prices/default",
  "codexhost/usage/statistics/get",
  "codexhost/model-sources/get",
  "codexhost/model-sources/login/start",
  "codexhost/model-sources/login/cancel",
  "codexhost/model-sources/logout",
  "codexhost/model-sources/models/refresh",
  "codexhost/model-sources/harness/get",
  "codexhost/model-sources/harness/set",
  "codexhost/host-schedules/list",
  "codexhost/host-schedules/save",
  "codexhost/host-schedules/delete",
  "codexhost/host-schedules/run",
  "codexhost/workflows/list",
  "codexhost/workflows/template/save",
  "codexhost/workflows/template/delete",
  "codexhost/workflows/run/start",
  "codexhost/workflows/run/action",
  "codexhost/update/check",
  "codexhost/update/start",
  "codexhost/update/status",
  HOST_RESTART_METHOD,
] as const);

export type ConsoleHostMethod = (typeof CONSOLE_HOST_METHODS)[number];

export function isConsoleHostMethod(method: string): method is ConsoleHostMethod {
  return (CONSOLE_HOST_METHODS as readonly string[]).includes(method);
}
