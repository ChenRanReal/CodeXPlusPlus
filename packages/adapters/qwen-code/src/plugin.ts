import type { HarnessPluginContext } from "@codexplus/harness-adapter/plugin";
import { createHarnessInstaller, resolveNpmUninstaller } from "@codexplus/harness-discovery";
import { resolveQwenCodeExecutable } from "./command.js";

import { QwenCodeAdapter } from "./qwen-code-adapter.js";

export const QWEN_CODE_COMMAND_ENV = "CODEXPLUS_QWEN_COMMAND";

export function createHarnessAdapter(context: HarnessPluginContext): QwenCodeAdapter {
  const environment = { ...context.environment };
  const name = "@qwen-code/qwen-code";
  return Object.assign(
    new QwenCodeAdapter({
      ...(environment[QWEN_CODE_COMMAND_ENV]
        ? { command: environment[QWEN_CODE_COMMAND_ENV] }
        : {}),
      environment,
    }),
    {
      install: createHarnessInstaller(environment, { npm: name }),
      resolveUninstaller: () =>
        resolveNpmUninstaller(resolveQwenCodeExecutable({ environment }), name, environment),
    },
  );
}
