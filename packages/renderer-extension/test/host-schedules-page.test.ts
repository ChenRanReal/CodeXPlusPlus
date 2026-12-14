// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import {
  harnessContextWindowOptionIdSchema,
  harnessIdSchema,
  harnessModelRefIdSchema,
  harnessThinkingOptionIdSchema,
  hostScheduleTaskSchema,
  type HarnessInspection,
  type HostScheduleDraft,
} from "@codexplus/shared-contracts";

import {
  createHostScheduleEditor,
  pickedWorkspaceDirectory,
} from "../src/settings/host-schedule-editor.js";

describe("pickedWorkspaceDirectory", () => {
  it("uses the folder that was chosen, not a file inside it", () => {
    expect(pickedWorkspaceDirectory("D:\\Project\\iLab_dev\\src\\a.ts", "iLab_dev/src/a.ts")).toBe(
      "D:\\Project\\iLab_dev",
    );
    expect(pickedWorkspaceDirectory("/home/me/proj/src/a.ts", "proj/src/a.ts")).toBe(
      "/home/me/proj",
    );
    expect(pickedWorkspaceDirectory("D:\\Project\\iLab_dev\\readme.md", "iLab_dev/readme.md")).toBe(
      "D:\\Project\\iLab_dev",
    );
  });

  it("rejects a path that does not contain the picked file", () => {
    expect(pickedWorkspaceDirectory("D:\\Project\\other\\a.ts", "iLab_dev/src/a.ts")).toBeNull();
  });
});

describe("host schedule editor thinking selection", () => {
  function mountEditor(inspection: HarnessInspection) {
    const onSave = vi.fn(async (_input: HostScheduleDraft) => ({ tasks: [] }));
    const onSaved = vi.fn();
    const inspectHarness = vi.fn(async () => inspection);
    const editor = createHostScheduleEditor({
      document,
      text: (_zh, en) => en,
      zh: false,
      client: { inspectHarness },
      onSave,
      onSaved,
    });
    // jsdom lacks showModal/close on HTMLDialogElement.
    Object.defineProperty(editor.dialog, "open", {
      configurable: true,
      writable: true,
      value: false,
    });
    editor.dialog.showModal = () => {
      Object.defineProperty(editor.dialog, "open", {
        configurable: true,
        writable: true,
        value: true,
      });
    };
    editor.dialog.close = () => {
      Object.defineProperty(editor.dialog, "open", {
        configurable: true,
        writable: true,
        value: false,
      });
    };
    document.body.append(editor.dialog);
    editor.setAgents([{ agent: "qoder", availability: "ready" }] as never, false);
    const selects = [...editor.dialog.querySelectorAll("select")];
    const workspace = selects[0]!;
    const model = selects[1]!;
    const thinking = selects[2]!;
    const contextWindow = selects[3]!;
    const form = editor.dialog.querySelector("form")!;
    return { editor, onSave, inspectHarness, workspace, model, thinking, contextWindow, form };
  }

  it("populates thinking and context window options per model, resets unsupported choices on model switch, and saves them", async () => {
    const deepseek = harnessModelRefIdSchema.parse("deepseek-flash");
    const plain = harnessModelRefIdSchema.parse("plain-model");
    const off = harnessThinkingOptionIdSchema.parse("off");
    const high = harnessThinkingOptionIdSchema.parse("high");
    const ctx200k = harnessContextWindowOptionIdSchema.parse("200000");
    const ctx1m = harnessContextWindowOptionIdSchema.parse("1000000");
    const inspection: HarnessInspection = {
      status: "ready",
      catalog: {
        models: [
          {
            ref: { id: deepseek },
            label: "DeepSeek-Flash",
            supportedThinkingOptionIds: [off, high],
            supportedContextWindowOptionIds: [ctx200k, ctx1m],
          },
          { ref: { id: plain }, label: "Plain Model" },
        ],
        defaultModel: { id: deepseek },
        thinkingOptions: [
          { id: off, label: "Off" },
          { id: high, label: "High" },
        ],
        defaultThinkingOptionId: off,
        contextWindowOptions: [
          { id: ctx200k, label: "200K" },
          { id: ctx1m, label: "1M" },
        ],
        defaultContextWindowOptionId: ctx200k,
      },
      capabilities: {
        configuration: {
          selectModel: true,
          selectThinkingOption: true,
          selectContextWindow: true,
          selectPermissionMode: false,
          permissionModeScope: "live",
        },
        history: { fork: false, forkAcrossCwd: false, rollbackLastTurn: false },
      },
    };
    const task = hostScheduleTaskSchema.parse({
      id: "00000000-0000-4000-8000-000000000001",
      name: "Weekly scan",
      prompt: "Run scan",
      harnessId: harnessIdSchema.parse("qoder"),
      modelId: deepseek,
      cwd: "/work",
      hour: 9,
      minute: 0,
      enabled: true,
    });
    const ctx = mountEditor(inspection);
    ctx.editor.open(task);
    await vi.waitFor(() => expect(ctx.thinking.options.length).toBe(3));
    expect(ctx.thinking.options[0]?.textContent).toBe("Use Harness default (Off)");
    expect([...ctx.thinking.options].map((option) => option.value)).toEqual(["", "off", "high"]);
    expect(ctx.contextWindow.options[0]?.textContent).toBe("Use Harness default (200K)");
    expect([...ctx.contextWindow.options].map((option) => option.value)).toEqual([
      "",
      "200000",
      "1000000",
    ]);

    ctx.thinking.value = "high";
    ctx.thinking.dispatchEvent(new Event("change"));
    ctx.contextWindow.value = "1000000";
    ctx.contextWindow.dispatchEvent(new Event("change"));
    ctx.form.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(ctx.onSave).toHaveBeenCalledTimes(1));
    expect(ctx.onSave.mock.calls[0]?.[0]).toMatchObject({
      modelId: "deepseek-flash",
      thinkingOptionId: "high",
      contextWindowOptionId: "1000000",
    });

    // Reopen and switch to a model without thinking/context support: clears both cleanly.
    ctx.editor.open({ ...task, thinkingOptionId: high, contextWindowOptionId: ctx1m });
    await vi.waitFor(() => expect(ctx.contextWindow.value).toBe("1000000"));
    ctx.model.value = "plain-model";
    ctx.model.dispatchEvent(new Event("change"));
    expect(ctx.thinking.disabled).toBe(true);
    expect(ctx.thinking.value).toBe("");
    expect(ctx.contextWindow.disabled).toBe(true);
    expect(ctx.contextWindow.value).toBe("");
    ctx.form.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(ctx.onSave).toHaveBeenCalledTimes(2));
    expect(ctx.onSave.mock.calls[1]?.[0]?.thinkingOptionId).toBeUndefined();
    expect(ctx.onSave.mock.calls[1]?.[0]?.contextWindowOptionId).toBeUndefined();
    ctx.editor.dispose();
  });

  it("blocks saving when a saved thinking option is unavailable for the loaded model", async () => {
    const deepseek = harnessModelRefIdSchema.parse("deepseek-flash");
    const high = harnessThinkingOptionIdSchema.parse("high");
    const removed = harnessThinkingOptionIdSchema.parse("max");
    const inspection: HarnessInspection = {
      status: "ready",
      catalog: {
        models: [
          { ref: { id: deepseek }, label: "DeepSeek-Flash", supportedThinkingOptionIds: [high] },
        ],
        defaultModel: { id: deepseek },
        thinkingOptions: [{ id: high, label: "High" }],
      },
      capabilities: {
        configuration: {
          selectModel: true,
          selectThinkingOption: true,
          selectPermissionMode: false,
          permissionModeScope: "live",
        },
        history: { fork: false, forkAcrossCwd: false, rollbackLastTurn: false },
      },
    };
    const task = hostScheduleTaskSchema.parse({
      id: "00000000-0000-4000-8000-000000000002",
      name: "Weekly scan",
      prompt: "Run scan",
      harnessId: harnessIdSchema.parse("qoder"),
      modelId: deepseek,
      thinkingOptionId: removed,
      cwd: "/work",
      hour: 9,
      minute: 0,
      enabled: true,
    });
    const ctx = mountEditor(inspection);
    ctx.editor.open(task);
    await vi.waitFor(() => expect(ctx.thinking.options.length).toBe(3));
    expect(ctx.thinking.value).toBe("max");
    expect(ctx.thinking.selectedOptions[0]?.disabled).toBe(true);

    ctx.form.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(ctx.onSave).not.toHaveBeenCalled();
    expect(ctx.editor.dialog.querySelector('[role="status"]')?.textContent).toContain(
      "available thinking level",
    );
    ctx.editor.dispose();
  });
});
