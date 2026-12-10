import { encodeHarnessPluginRoute } from "@codexhost/shared-contracts";
import { describe, expect, it } from "vitest";

import { hostModelCatalog } from "../src/host-model-catalog.js";

describe("Host Model catalog", () => {
  it("keeps one complete official entry per distinct Transport Model", () => {
    const pluginRoute = encodeHarnessPluginRoute({ harnessId: "pi", model: { id: "pi-fast" } });

    const catalog = hostModelCatalog([pluginRoute, "codexhost/pi-native", pluginRoute]);

    expect(catalog).toHaveLength(2);
    expect(catalog[0]).toMatchObject({
      id: pluginRoute,
      model: pluginRoute,
      displayName: "pi-fast",
      description: "External Harness Model provided by pi",
      hidden: false,
      inputModalities: ["text", "image"],
      defaultReasoningEffort: "medium",
      isDefault: true,
    });
    expect(catalog[0].supportedReasoningEfforts).toEqual(
      expect.arrayContaining([expect.objectContaining({ reasoningEffort: "medium" })]),
    );
    // Only one entry may claim the default, or Desktop cannot pick a Model at all.
    expect(catalog[0].isDefault).toBe(true);
    expect(catalog[1]).toMatchObject({
      id: "codexhost/pi-native",
      model: "codexhost/pi-native",
      displayName: "codexhost/pi-native",
      isDefault: false,
    });
  });

  it("reports no Models before any External Thread exists", () => {
    expect(hostModelCatalog([])).toEqual([]);
  });
});
