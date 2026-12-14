import type { HarnessPluginContext } from "@codexplus/harness-adapter/plugin";
import {
  createHarnessAdapter as createQoderAdapter,
  type QoderAdapter,
} from "@codexplus/adapter-qoder";

export function createHarnessAdapter(context: HarnessPluginContext): QoderAdapter {
  return createQoderAdapter(context, "cn");
}
