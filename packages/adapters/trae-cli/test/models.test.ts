import { describe, expect, it } from "vitest";

import { traeCatalog } from "../src/models.js";
import type { TraeSessionInfo } from "../src/transport.js";

function info(overrides: Partial<TraeSessionInfo> = {}): TraeSessionInfo {
  return {
    sessionId: "session-1",
    modes: {
      currentModeId: "default",
      availableModes: [{ id: "default", name: "Workspace Edit" }],
    },
    configOptions: [
      {
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue: "doubao",
        options: [
          { value: "doubao", name: "Doubao" },
          { value: "seed-code", name: "Seed Code" },
        ],
      },
    ],
    ...overrides,
  } as TraeSessionInfo;
}

describe("TRAE catalog default Model", () => {
  it("reports the Model TRAE currently serves as the draft default", () => {
    const catalog = traeCatalog(info());
    expect(catalog.models.map((model) => model.ref.id)).toEqual(["doubao", "seed-code"]);
    expect(catalog.defaultModel?.id).toBe("doubao");
  });

  it("falls back to the reported current Model id when the select is unavailable", () => {
    const catalog = traeCatalog(
      info({
        configOptions: [],
        models: { currentModelId: "kuka-t", availableModels: [{ id: "kuka-t", name: "Kuka T" }] },
      } as Partial<TraeSessionInfo>),
    );
    expect(catalog.defaultModel?.id).toBe("kuka-t");
  });

  it("omits the default when TRAE reports no current Model", () => {
    const catalog = traeCatalog(
      info({
        configOptions: [
          {
            id: "mode",
            name: "Mode",
            category: "mode",
            type: "select",
            currentValue: "default",
            options: [],
          },
        ],
      } as Partial<TraeSessionInfo>),
    );
    expect(catalog.models).toEqual([]);
    expect(catalog).not.toHaveProperty("defaultModel");
  });
});
