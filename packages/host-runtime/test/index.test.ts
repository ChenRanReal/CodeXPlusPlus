import { describe, expect, it } from "vitest";
import type { JsonRpcRequest } from "@codexplus/protocol-core";

import { classifyCreateRequestRoute, packageMetadata } from "../src/index.js";

describe("host-runtime package", () => {
  it("declares the composition-root dependencies", () => {
    expect(packageMetadata.dependencies).toHaveLength(7);
    expect(
      packageMetadata.dependencies.some((name) => name.startsWith("@codexplus/adapter-")),
    ).toBe(false);
    expect(packageMetadata.dependencies).toContain("@codexplus/protocol-core");
    expect(packageMetadata.dependencies).toContain("@codexplus/harness-adapter");
    expect(packageMetadata.dependencies).toContain("@codexplus/harness-broker");
    expect(packageMetadata.dependencies).toContain("@codexplus/shared-contracts");
    expect(packageMetadata.dependencies).toContain("@codexplus/update-manager");
  });

  it("classifies create routes without exposing Model values or request IDs", () => {
    const request = (model: string): JsonRpcRequest => ({
      id: 42,
      method: "thread/start",
      params: { model },
    });

    expect(classifyCreateRequestRoute(request("official/model"))).toEqual({
      requestMethod: "thread/start",
      modelCarrier: "official-model",
      selectedHarness: "codex",
      selectionSource: "official-model",
    });
    expect(classifyCreateRequestRoute(request("codexplus/pi-native"))).toEqual({
      requestMethod: "thread/start",
      modelCarrier: "pi-transport",
      selectedHarness: "pi",
      selectionSource: "transport-model",
    });
    expect(classifyCreateRequestRoute(request("codexplus/claude-code-native"))).toEqual({
      requestMethod: "thread/start",
      modelCarrier: "claude-code-transport",
      selectedHarness: "claude-code",
      selectionSource: "transport-model",
    });
    expect(classifyCreateRequestRoute(request("codexplus/grok-native"))).toEqual({
      requestMethod: "thread/start",
      modelCarrier: "grok-transport",
      selectedHarness: "grok",
      selectionSource: "transport-model",
    });
    expect(classifyCreateRequestRoute(request("codexplus/opencode-native"))).toEqual({
      requestMethod: "thread/start",
      modelCarrier: "opencode-transport",
      selectedHarness: "opencode",
      selectionSource: "transport-model",
    });
    expect(classifyCreateRequestRoute(request("codexplus/deepseek-harness-native"))).toEqual({
      requestMethod: "thread/start",
      modelCarrier: "deepseek-harness-transport",
      selectedHarness: "deepseek-harness",
      selectionSource: "transport-model",
    });
    expect(classifyCreateRequestRoute({ id: 43, method: "thread/read", params: {} })).toBeNull();
  });
});
