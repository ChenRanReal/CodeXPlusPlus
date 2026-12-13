// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import type {
  HarnessModelCatalog,
  HarnessModelRef,
  HarnessThinkingOptionId,
} from "@codexhost/shared-contracts";

import {
  createDelegationDefaultPill,
  delegationDefaultPillLabel,
  delegationModelChoices,
  delegationThinkingChoices,
  mountRendererDelegationDefaultPicker,
  retainDelegationThinking,
} from "../src/renderer-delegation-default-picker.js";

const ref = (id: string): HarnessModelRef => ({ id }) as HarnessModelRef;
const thinking = (id: string): HarnessThinkingOptionId => id as HarnessThinkingOptionId;

const catalog = {
  models: [
    {
      ref: { id: "model-a" },
      label: "Model A",
      supportedThinkingOptionIds: ["low", "high"],
    },
    {
      ref: { id: "model-b" },
      label: "Model B",
      supportedThinkingOptionIds: ["low"],
    },
  ],
  thinkingOptions: [
    { id: "low", label: "Low" },
    { id: "high", label: "High" },
  ],
  defaultModel: { id: "model-a" },
  defaultThinkingOptionId: "low",
} as unknown as HarnessModelCatalog;

describe("delegation default pill", () => {
  it("falls back to the localized follow-default label", () => {
    expect(delegationDefaultPillLabel("zh-CN", undefined)).toBe("跟随默认");
    expect(delegationDefaultPillLabel("en", {})).toBe("Default");
  });

  it("shows the resolved Model label, then the raw ref", () => {
    expect(delegationDefaultPillLabel("en", { model: ref("model-a"), modelLabel: "Model A" })).toBe(
      "Model A",
    );
    expect(delegationDefaultPillLabel("en", { model: ref("model-a") })).toBe("model-a");
  });
});

describe("delegation default choices", () => {
  it("lists catalog Models and keeps a saved Model the catalog dropped", () => {
    const choices = delegationModelChoices(catalog, {
      model: ref("retired-model"),
      modelLabel: "Retired Model",
    });
    expect(choices.map(({ key, label }) => `${key}:${label}`)).toEqual([
      "model-a:Model A",
      "model-b:Model B",
      "retired-model:Retired Model",
    ]);
  });

  it("does not duplicate a saved Model still in the catalog", () => {
    const choices = delegationModelChoices(catalog, { model: ref("model-a") });
    expect(choices).toHaveLength(2);
  });

  it("returns only Thinking options supported by the chosen Model", () => {
    expect(delegationThinkingChoices(catalog, ref("model-b")).map(({ id }) => id)).toEqual(["low"]);
    expect(delegationThinkingChoices(catalog, ref("unknown"))).toEqual([]);
  });

  it("drops a Thinking selection the new Model does not support", () => {
    expect(retainDelegationThinking(catalog, ref("model-b"), thinking("high"))).toBeUndefined();
    expect(retainDelegationThinking(catalog, ref("model-b"), thinking("low"))).toBe("low");
  });
});

function option(document: Document, text: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll("button")].find((button) =>
    button.textContent?.includes(text),
  );
}

describe("delegation default pill", () => {
  it("opens the layer without triggering the Agent row", () => {
    document.body.replaceChildren();
    const row = document.createElement("div");
    const rowClick = vi.fn();
    row.addEventListener("click", rowClick);
    const open = vi.fn();
    const pill = createDelegationDefaultPill(document, "codex", "en", {}, open);
    row.append(pill);
    document.body.append(row);

    pill.click();
    expect(open).toHaveBeenCalledTimes(1);
    expect(rowClick).not.toHaveBeenCalled();
    expect(pill.textContent).toBe("Default");
  });
});

describe("delegation default layer", () => {
  it("saves the picked Model with only the Thinking options it supports", async () => {
    document.body.replaceChildren();
    const anchor = document.createElement("div");
    document.body.append(anchor);
    const editor = document.createElement("div");
    const save = vi.fn(async () => undefined);
    const picker = mountRendererDelegationDefaultPicker({
      ownerDocument: document,
      readLocale: () => "en",
      loadCatalog: async () => catalog,
      save,
    });

    picker.open({
      agent: "claude-code",
      label: "Claude Code",
      saved: {
        model: ref("model-a"),
        thinkingOptionId: thinking("high"),
      },
      editor,
      anchor,
    });
    await vi.waitFor(() => expect(option(document, "Model B")).toBeDefined());

    option(document, "Low")?.click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]).toEqual([
      "claude-code",
      { model: { id: "model-a" }, thinkingOptionId: "low" },
      editor,
    ]);

    option(document, "Model B")?.click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save.mock.calls[1]).toEqual([
      "claude-code",
      { model: { id: "model-b" }, thinkingOptionId: "low" },
      editor,
    ]);

    picker.dispose();
  });

  it("restores the Agent default with a null configuration", async () => {
    document.body.replaceChildren();
    const anchor = document.createElement("div");
    document.body.append(anchor);
    const editor = document.createElement("div");
    const save = vi.fn(async () => undefined);
    const picker = mountRendererDelegationDefaultPicker({
      ownerDocument: document,
      readLocale: () => "en",
      loadCatalog: async () => catalog,
      save,
    });

    picker.open({ agent: "codex", label: "Codex", saved: undefined, editor, anchor });
    await vi.waitFor(() => expect(option(document, "Model A")).toBeDefined());

    option(document, "Model A")?.click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    option(document, "Follow Agent default")?.click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save.mock.calls[1]).toEqual(["codex", null, editor]);

    picker.dispose();
  });
});
