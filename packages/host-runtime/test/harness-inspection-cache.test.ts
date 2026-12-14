import { harnessModelCatalogSchema, harnessModelRefSchema } from "@codexplus/shared-contracts";
import { describe, expect, it } from "vitest";

import { HarnessInspectionCache } from "../src/harness-inspection-cache.js";

const model = harnessModelRefSchema.parse({ id: "pi-model-v1.primary" });
const catalog = harnessModelCatalogSchema.parse({
  models: [{ ref: model, label: "Primary" }],
  defaultModel: model,
  thinkingOptions: [],
});
const ready = {
  status: "ready" as const,
  catalog,
  capabilities: {
    configuration: {
      selectModel: true,
      selectThinkingOption: false,
      selectPermissionMode: false,
      permissionModeScope: "live" as const,
    },
    history: { fork: false, forkAcrossCwd: false, rollbackLastTurn: false },
  },
};

describe("Harness inspection cache", () => {
  it("reuses a full catalog for the same directory and drops it when that Harness changes", () => {
    const cache = new HarnessInspectionCache();
    cache.remember("pi", "/work", ready);
    cache.remember("pi", "/other", {
      ...ready,
      catalog: { ...catalog, models: [{ ref: model, label: "Other" }] },
    });
    cache.remember("pi", "/work", {
      status: "unavailable",
      error: { code: "unavailable", message: "down", retryable: true },
    });
    cache.remember("pi", "/empty", { ...ready, catalog: { ...catalog, models: [] } });
    cache.remember("pi", "/probe", ready, "availability");

    expect(cache.get("pi", "/work")).toMatchObject({ catalog: { models: [{ label: "Primary" }] } });
    expect(cache.get("pi", "/empty")).toBeUndefined();
    expect(cache.get("pi", "/probe")).toBeUndefined();
    expect(cache.get("pi", "/other")).toMatchObject({ catalog: { models: [{ label: "Other" }] } });
    expect(cache.get("pi", undefined)).toBeUndefined();
    expect(cache.get("claude-code", "/work")).toBeUndefined();

    cache.invalidate("pi");
    expect(cache.get("pi", "/work")).toBeUndefined();
    expect(cache.get("pi", "/other")).toBeUndefined();
  });
});
