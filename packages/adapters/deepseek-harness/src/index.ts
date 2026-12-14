import { packageMetadata as harnessAdapter } from "@codexplus/harness-adapter";
import { WORKSPACE_CONTRACT_VERSION } from "@codexplus/shared-contracts";

export { DeepSeekHarnessAdapter } from "./deepseek-harness-adapter.js";
export type {
  DeepSeekHarnessAdapterDependencies,
  DeepSeekHarnessAdapterOptions,
} from "./deepseek-harness-adapter.js";

export const packageMetadata = {
  name: "@codexplus/adapter-deepseek-harness",
  contractVersion: WORKSPACE_CONTRACT_VERSION,
  adapterContract: harnessAdapter.name,
} as const;
