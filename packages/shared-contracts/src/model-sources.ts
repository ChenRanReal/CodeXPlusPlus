import { z } from "zod";

import { harnessPluginIdSchema } from "./harness-plugins.js";

export const MODEL_SOURCES_GET_METHOD = "codexhost/model-sources/get";
export const MODEL_SOURCES_LOGIN_START_METHOD = "codexhost/model-sources/login/start";
export const MODEL_SOURCES_LOGIN_CANCEL_METHOD = "codexhost/model-sources/login/cancel";
export const MODEL_SOURCES_LOGOUT_METHOD = "codexhost/model-sources/logout";
export const MODEL_SOURCES_REFRESH_METHOD = "codexhost/model-sources/models/refresh";
export const MODEL_SOURCES_HARNESS_GET_METHOD = "codexhost/model-sources/harness/get";
export const MODEL_SOURCES_HARNESS_SET_METHOD = "codexhost/model-sources/harness/set";

export const MODEL_SOURCE_METHODS = Object.freeze([
  MODEL_SOURCES_GET_METHOD,
  MODEL_SOURCES_LOGIN_START_METHOD,
  MODEL_SOURCES_LOGIN_CANCEL_METHOD,
  MODEL_SOURCES_LOGOUT_METHOD,
  MODEL_SOURCES_REFRESH_METHOD,
  MODEL_SOURCES_HARNESS_GET_METHOD,
  MODEL_SOURCES_HARNESS_SET_METHOD,
] as const);

export function isModelSourceMethod(method: string): boolean {
  return (MODEL_SOURCE_METHODS as readonly string[]).includes(method);
}

const modelSourceModelSchema = z.strictObject({
  id: z.string().min(1).max(200),
  name: z.string().min(1).max(200),
});

export const modelSourceProviderSchema = z.strictObject({
  id: z.literal("trae-cn"),
  label: z.string().min(1).max(80),
  signedIn: z.boolean(),
  accountLabel: z.string().max(200).optional(),
  /** Claude Code `ANTHROPIC_BASE_URL`. The CLI appends `/v1/messages`. */
  baseUrl: z.string().max(200).optional(),
  /** OpenAI-compatible base, including `/v1`. */
  openAiBaseUrl: z.string().max(200).optional(),
  apiKey: z.string().max(200).optional(),
  models: z.array(modelSourceModelSchema).max(200),
  login: z.enum(["idle", "pending", "failed"]),
  error: z.string().max(2000).optional(),
});

export const modelSourceStatusSchema = z.strictObject({
  providers: z.array(modelSourceProviderSchema).max(8),
});

export const modelSourceLoginResultSchema = z.strictObject({
  authorizationUrl: z.string().url().max(4000),
});

export const modelSourceAckSchema = z.strictObject({
  ok: z.literal(true),
});

export const harnessModelSourceIdSchema = z.enum(["official", "trae-cn"]);

export const harnessModelSourceGetSchema = z.strictObject({
  harnessId: harnessPluginIdSchema,
});

export const harnessModelSourceSetSchema = harnessModelSourceGetSchema.extend({
  sourceId: harnessModelSourceIdSchema,
});

export const harnessModelSourceSchema = z.strictObject({
  sourceId: harnessModelSourceIdSchema,
  options: z.array(z.strictObject({ id: harnessModelSourceIdSchema })).max(8),
});

export type HarnessModelSourceId = z.infer<typeof harnessModelSourceIdSchema>;
export type HarnessModelSource = z.infer<typeof harnessModelSourceSchema>;

export type ModelSourceStatus = z.infer<typeof modelSourceStatusSchema>;
export type ModelSourceLoginResult = z.infer<typeof modelSourceLoginResultSchema>;
