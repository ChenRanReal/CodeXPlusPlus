import { packageMetadata as harnessAdapter } from "@codexplus/harness-adapter";
import { WORKSPACE_CONTRACT_VERSION } from "@codexplus/shared-contracts";

export { PiAdapter } from "./pi-adapter.js";
export type { PiAdapterOptions } from "./pi-adapter.js";

export const packageMetadata = {
  name: "@codexplus/adapter-pi",
  contractVersion: WORKSPACE_CONTRACT_VERSION,
  adapterContract: harnessAdapter.name,
} as const;
