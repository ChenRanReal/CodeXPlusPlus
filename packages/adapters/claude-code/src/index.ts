import { packageMetadata as harnessAdapter } from "@codexplus/harness-adapter";
import { WORKSPACE_CONTRACT_VERSION } from "@codexplus/shared-contracts";

export { ClaudeCodeAdapter } from "./claude-code-adapter.js";
export type { ClaudeCodeAdapterOptions } from "./claude-code-adapter.js";

export const packageMetadata = {
  name: "@codexplus/adapter-claude-code",
  contractVersion: WORKSPACE_CONTRACT_VERSION,
  adapterContract: harnessAdapter.name,
} as const;
