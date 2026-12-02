import { execFile } from "node:child_process";
import {
  harnessThinkingOptionIdSchema,
  type HarnessModelCatalog,
} from "@codexhost/shared-contracts";
import type { CodeBuddyInvocationFactory } from "./acp-client.js";
import { record } from "./common.js";

/** Model inventory request for CodeBuddy's non-persistent stream-json mode. */
const MODEL_REQUEST = {
  type: "control_request",
  request_id: "codebuddy-model-catalog",
  request: { subtype: "get_available_models" },
};

/** Native ACP controls for turning Thinking off or using the model default. */
const THINKING_OFF = { id: harnessThinkingOptionIdSchema.parse("disabled"), label: "Off" };
const THINKING_DEFAULT = {
  id: harnessThinkingOptionIdSchema.parse("enabled"),
  label: "On (default)",
};

/** ACP labels and order for the native effort IDs. */
const NATIVE_EFFORT_OPTIONS = (
  [
    ["minimal", "Minimal"],
    ["low", "Low"],
    ["medium", "Medium"],
    ["high", "High"],
    ["xhigh", "X-High"],
    ["max", "Max"],
  ] as const
).map(([id, label]) => ({ id: harnessThinkingOptionIdSchema.parse(id), label }));

const NATIVE_OPTION_ORDER = new Map(
  [THINKING_OFF, ...NATIVE_EFFORT_OPTIONS, THINKING_DEFAULT].map(({ id }, index) => [id, index]),
);

/** Extract only the response to the model catalog request from mixed process output. */
function parseModelReply(output: string): readonly unknown[] {
  for (const line of output.split(/\r?\n/u)) {
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    const frame = record(value);
    const reply = record(frame.response);
    if (
      frame.type !== "control_response" ||
      reply.request_id !== MODEL_REQUEST.request_id ||
      reply.subtype !== "success"
    )
      continue;
    const models = record(reply.response).rawModels;
    if (Array.isArray(models)) return models;
  }
  return [];
}

/** Read the resolved native model metadata without a Turn or a settings change. */
export async function readCodeBuddyNativeModels(
  cwd: string,
  environment: NodeJS.ProcessEnv,
  signal: AbortSignal,
  invoke: CodeBuddyInvocationFactory,
): Promise<readonly unknown[]> {
  signal.throwIfAborted();
  const invocation = invoke(environment, true, [
    "--print",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--no-session-persistence",
  ]);
  return new Promise((resolve, reject) => {
    const child = execFile(
      invocation.command,
      invocation.arguments,
      {
        cwd,
        env: invocation.environment,
        signal,
        timeout: 8_000,
        maxBuffer: 4 * 1024 * 1024,
        killSignal: "SIGKILL",
        windowsHide: true,
        windowsVerbatimArguments: invocation.windowsVerbatimArguments,
      },
      (error, stdout) => {
        if (error) reject(new Error("Native model metadata could not be read"));
        else resolve(parseModelReply(stdout));
      },
    );
    child.stdin?.on("error", () => {
      // The process callback owns launch failures and closed pipes.
    });
    child.stdin?.end(JSON.stringify(MODEL_REQUEST) + "\n");
  });
}

/** Add declared per-model choices while retaining the current ACP model's confirmed choices. */
export function addCodeBuddyThinkingOptions(
  catalog: HarnessModelCatalog,
  nativeModels: readonly unknown[],
): HarnessModelCatalog {
  const metadata = new Map<string, Record<string, unknown>>();
  for (const value of nativeModels) {
    const model = record(value);
    if (typeof model.id === "string") metadata.set(model.id, model);
  }
  const options = new Map(catalog.thinkingOptions.map((option) => [option.id, option]));
  const models = catalog.models.map((model) => {
    if (model.supportedThinkingOptionIds !== undefined) return model;
    const nativeModel = metadata.get(model.ref.id);
    const reasoning = record(nativeModel?.reasoning);
    const efforts = reasoning.supportedEfforts;
    const supported: HarnessModelCatalog["thinkingOptions"] = Array.isArray(efforts)
      ? NATIVE_EFFORT_OPTIONS.filter(({ id }) => efforts.includes(id))
      : [];
    if (supported.length > 0) {
      if (nativeModel?.onlyReasoning !== true && reasoning.canDisableThinking !== false)
        supported.unshift(THINKING_OFF);
      supported.push(THINKING_DEFAULT);
      for (const option of supported) {
        if (!options.has(option.id)) options.set(option.id, option);
      }
    }
    return { ...model, supportedThinkingOptionIds: supported.map(({ id }) => id) };
  });
  const thinkingOptions =
    options.size === catalog.thinkingOptions.length
      ? catalog.thinkingOptions
      : [...options.values()].sort(
          (left, right) =>
            (NATIVE_OPTION_ORDER.get(left.id) ?? NATIVE_OPTION_ORDER.size) -
            (NATIVE_OPTION_ORDER.get(right.id) ?? NATIVE_OPTION_ORDER.size),
        );
  return { ...catalog, models, thinkingOptions };
}
