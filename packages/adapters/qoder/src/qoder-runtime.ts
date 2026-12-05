import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import * as globalSdk from "@qoder-ai/qoder-agent-sdk";
import * as cnSdk from "@qodercn-ai/qodercn-agent-sdk";

export type QoderVariant = "global" | "cn";

// Both distributions expose the same SDK API, but own different CLI/auth/history defaults.
// Select the entire SDK, not just query(), so history and forks stay in the same distribution.
export const QODER_RUNTIMES = {
  global: {
    harnessId: "qoder",
    sdk: globalSdk,
    commandEnvironmentVariable: "CODEXHOST_QODER_COMMAND",
    accessTokenEnvironmentVariable: "QODER_PERSONAL_ACCESS_TOKEN",
  },
  cn: {
    harnessId: "qoder-cn",
    sdk: cnSdk,
    commandEnvironmentVariable: "CODEXHOST_QODERCN_COMMAND",
    accessTokenEnvironmentVariable: "QODERCN_PERSONAL_ACCESS_TOKEN",
  },
} as const;

/** The prebuilt SDK Worker is separate from the SDK code bundled into the plugin. */
export function resolveQoderCnAccountWorker(): string | undefined {
  try {
    const entry = createRequire(import.meta.url).resolve("@qodercn-ai/qodercn-agent-sdk");
    const worker = path.join(path.dirname(entry), "_worker", "qoder-worker-runtime.obf.mjs");
    return existsSync(worker) ? worker : undefined;
  } catch {
    return undefined;
  }
}

export function qoderAuthForEnvironment(
  variant: QoderVariant,
  environment: Record<string, string | undefined>,
) {
  const runtime = QODER_RUNTIMES[variant];
  return environment[runtime.accessTokenEnvironmentVariable]
    ? runtime.sdk.accessTokenFromEnv()
    : runtime.sdk.qodercliAuth();
}
