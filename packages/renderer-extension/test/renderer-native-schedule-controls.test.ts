import { afterEach, describe, expect, it, vi } from "vitest";

const bindings = vi.hoisted(() => ({ read: vi.fn(), workspaces: vi.fn() }));
const pickers = vi.hoisted(
  () =>
    [] as Array<{
      label: string;
      value: string;
      items: Array<{ value: string; label: string }>;
      change(): void;
    }>,
);
vi.mock("@codexhost/desktop-control/renderer-bindings", () => ({
  readNativeScheduleForm: bindings.read,
  readNativeScheduleWorkspaces: bindings.workspaces,
  nativeScheduleModelRows: () => [],
}));
vi.mock("../src/renderer-agent-icon.js", () => ({ createRendererAgentIcon: () => null }));
vi.mock("../src/renderer-native-schedule-picker.js", () => ({
  schedulePickerStyles: "",
  createSchedulePicker: (document: Document, options: { label: string; onChange(): void }) => {
    const picker = {
      root: document.createElement("div"),
      label: options.label,
      value: "",
      items: [] as Array<{ value: string; label: string }>,
      change: options.onChange,
      setItems(items: Array<{ value: string; label: string }>) {
        this.items = items;
      },
      setPlaceholder() {},
      setDisabledValues() {},
      close() {},
    };
    pickers.push(picker);
    return picker;
  },
}));
import { decodeHarnessPluginRoute } from "@codexhost/shared-contracts";
import { installRendererNativeScheduleControls } from "../src/renderer-native-schedule-controls.js";

class Node extends EventTarget {
  dataset: Record<string, string> = {};
  style = { setProperty() {} };
  hidden = false;
  disabled = false;
  title = "";
  textContent = "";
  scrollIntoView() {}
  isConnected = true;
  attributes = new Map<string, string>();
  children: Node[] = [];
  append(...nodes: Node[]) {
    this.children.push(...nodes);
  }
  prepend(node: Node) {
    this.children.unshift(node);
  }
  attachShadow() {
    const shadow = new Node();
    this.append(shadow);
    return shadow;
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }
  querySelector: (selector: string) => Node | null = () => null;
  remove() {
    this.isConnected = false;
  }
  matches() {
    return false;
  }
}
function fixture({ ignoreTarget = false } = {}) {
  vi.useFakeTimers();
  pickers.length = 0;
  vi.stubGlobal(
    "MutationObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const workspace = { id: "project-a", cwd: "/work/项目 A", label: "项目 A" };
  bindings.workspaces.mockReturnValue([workspace]);
  const form = new Node();
  const submitButton = new Node();
  form.querySelector = (selector) => (selector === 'button[type="submit"]' ? submitButton : null);
  const saved = vi.fn();
  const submit = vi.fn(() => {
    if (form.dispatchEvent(new Event("submit", { cancelable: true }))) saved();
  });
  Object.assign(form, { requestSubmit: submit });
  const binding = {
    title: "Task",
    supportsExternal: true,
    externalBlock: null as string | null,
    isSaving: false,
    selection: { model: "gpt-native" as string | null, reasoningEffort: null },
    targetThreadId: null as string | null,
    get hasTarget() {
      return this.targetThreadId !== null;
    },
    setModel(selection: { model: string | null; reasoningEffort: null }) {
      this.selection = selection;
    },
    setTargetThread: vi.fn((threadId: string) => {
      if (!ignoreTarget) binding.targetThreadId = threadId;
    }),
  };
  bindings.read.mockImplementation(() => binding);
  const view = Object.assign(new EventTarget(), {
    requestAnimationFrame: vi.fn(() => 1),
    cancelAnimationFrame() {},
    setTimeout,
    clearTimeout,
  });
  const nodes: Node[] = [];
  const document = Object.assign(new EventTarget(), {
    defaultView: view,
    documentElement: {},
    createElement() {
      const node = new Node();
      nodes.push(node);
      return node;
    },
    querySelectorAll: () => [form],
  });
  const client = {
    inspectHarness: vi.fn(async () => ({
      status: "ready",
      catalog: {
        models: [{ ref: { id: "selected" }, label: "Selected" }],
        defaultModel: { id: "selected" },
      },
    })),
  };
  const ready = Promise.withResolvers<{
    threadId: string;
    retain(): void;
    discard(): Promise<void>;
  }>();
  const createWorkspaceThread = vi.fn(() => ready.promise);
  const control = installRendererNativeScheduleControls(document as unknown as Document, {
    getClient: () => client as never,
    getAvailablePlugins: () => [{ id: "pi", name: "Pi" }] as never,
    subscribeAvailability: () => () => {},
    canRouteExternal: () => true,
    locale: () => "en",
    createWorkspaceThread,
  });
  const thread = { threadId: "new-empty", retain: vi.fn(), discard: vi.fn(async () => {}) };
  const choose = async () => {
    const harness = pickers[0],
      workspacePicker = pickers[2];
    if (!harness || !workspacePicker) throw Error("Schedule pickers are missing");
    harness.value = "pi";
    harness.change();
    await vi.advanceTimersByTimeAsync(1);
    workspacePicker.value = workspace.id;
    workspacePicker.change();
    await vi.advanceTimersByTimeAsync(1);
  };
  const message = () => {
    const status = nodes.find((node) => node.attributes.get("role") === "status");
    if (!status) throw Error("Schedule status is missing");
    return status.textContent;
  };
  return {
    choose,
    submit,
    saved,
    ready,
    thread,
    binding,
    client,
    createWorkspaceThread,
    control,
    message,
    submitButton,
    harness: () => pickers[0],
    model: () => pickers[1],
    workspace: () => pickers[2],
    thinking: () => pickers[3],
    contextWindow: () => pickers[4],
  };
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("external harness mode guard", () => {
  it("disables creation when a new chat each run is combined with an external Harness", async () => {
    const f = fixture();
    f.binding.supportsExternal = false;
    f.binding.externalBlock = "new-chat";
    const harness = f.harness();
    if (!harness) throw Error("Schedule harness picker is missing");
    harness.value = "codex";
    harness.change();
    expect(f.submitButton.disabled).toBe(false);
    await f.choose();
    expect(f.message()).toContain("cannot start a new chat on every run");
    expect(f.submitButton.disabled).toBe(true);
    expect(f.submitButton.title).toContain("switch the Harness back to Codex");
    f.submit();
    expect(f.saved).not.toHaveBeenCalled();
    expect(f.createWorkspaceThread).not.toHaveBeenCalled();
    f.binding.supportsExternal = true;
    f.binding.externalBlock = null;
    harness.change();
    expect(f.submitButton.disabled).toBe(false);
    expect(f.submitButton.title).toBe("");
    f.control.dispose();
  });
});

describe("workspace preparation submit guard", () => {
  it("blocks overlapping submissions and submits the confirmed target exactly once", async () => {
    const f = fixture();
    await f.choose();
    f.submit();
    f.submit();
    expect(f.createWorkspaceThread).toHaveBeenCalledTimes(1);
    expect(f.saved).not.toHaveBeenCalled();
    f.ready.resolve(f.thread);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.saved).toHaveBeenCalledTimes(1);
    expect(f.binding.targetThreadId).toBe(f.thread.threadId);
    expect(f.thread.retain).toHaveBeenCalledTimes(1);
    expect(f.thread.discard).not.toHaveBeenCalled();
    f.control.dispose();
  });

  it("awaits cleanup after target confirmation failure and never recreates on resubmission", async () => {
    const f = fixture({ ignoreTarget: true });
    await f.choose();
    const cleanup = Promise.withResolvers<undefined>();
    f.thread.discard.mockReturnValue(cleanup.promise);
    f.submit();
    f.ready.resolve(f.thread);
    await vi.advanceTimersByTimeAsync(5100);
    expect(f.thread.discard).toHaveBeenCalledTimes(1);
    expect(f.saved).not.toHaveBeenCalled();
    f.submit();
    expect(f.createWorkspaceThread).toHaveBeenCalledTimes(1);
    cleanup.resolve(undefined);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.message()).toContain("target chat was not confirmed");
    f.submit();
    expect(f.createWorkspaceThread).toHaveBeenCalledTimes(1);
    f.control.dispose();
  });

  it("reports RPC cleanup failure rather than saving or silently enabling creation again", async () => {
    const f = fixture({ ignoreTarget: true });
    await f.choose();
    f.thread.discard.mockRejectedValue(Error("archive unavailable"));
    f.submit();
    f.ready.resolve(f.thread);
    await vi.advanceTimersByTimeAsync(5100);
    expect(f.message()).toContain("Chat cleanup failed: archive unavailable");
    f.submit();
    expect(f.createWorkspaceThread).toHaveBeenCalledTimes(1);
    expect(f.saved).not.toHaveBeenCalled();
    f.control.dispose();
  });

  it("keeps an unknown native outcome locked without submitting a target", async () => {
    const f = fixture();
    await f.choose();
    f.submit();
    f.ready.reject(Error("Creation outcome unknown"));
    await vi.advanceTimersByTimeAsync(1);
    expect(f.message()).toContain("Check the chat list before creating another task");
    f.submit();
    expect(f.createWorkspaceThread).toHaveBeenCalledTimes(1);
    expect(f.binding.setTargetThread).not.toHaveBeenCalled();
    expect(f.saved).not.toHaveBeenCalled();
    f.control.dispose();
  });
});

describe("external harness thinking selection", () => {
  it("encodes selected thinkingOptionId and contextWindowOptionId into the task route and resets them on unsupported model switch", async () => {
    const f = fixture();
    f.client.inspectHarness.mockResolvedValue({
      status: "ready",
      catalog: {
        models: [
          {
            ref: { id: "deepseek-flash" },
            label: "DeepSeek-Flash",
            supportedThinkingOptionIds: ["off", "high"],
            supportedContextWindowOptionIds: ["200000", "1000000"],
          },
          { ref: { id: "plain" }, label: "Plain" },
        ],
        defaultModel: { id: "deepseek-flash" },
        thinkingOptions: [
          { id: "off", label: "Off" },
          { id: "high", label: "High" },
        ],
        defaultThinkingOptionId: "off",
        contextWindowOptions: [
          { id: "200000", label: "200K" },
          { id: "1000000", label: "1M" },
        ],
        defaultContextWindowOptionId: "200000",
      },
      capabilities: {
        configuration: {
          selectModel: true,
          selectThinkingOption: true,
          selectContextWindow: true,
          selectPermissionMode: false,
        },
      },
    } as never);
    const harness = f.harness()!;
    const model = f.model()!;
    const thinking = f.thinking()!;
    const contextWindow = f.contextWindow()!;
    harness.value = "pi";
    harness.change();
    await vi.advanceTimersByTimeAsync(1);
    expect(thinking.items).toEqual([
      { value: "", label: "Default (Off)" },
      { value: "off", label: "Off" },
      { value: "high", label: "High" },
    ]);
    expect(contextWindow.items).toEqual([
      { value: "", label: "Default (200K)" },
      { value: "200000", label: "200K" },
      { value: "1000000", label: "1M" },
    ]);
    expect(decodeHarnessPluginRoute(f.binding.selection.model)).toEqual({
      harnessId: "pi",
      model: { id: "deepseek-flash" },
    });

    thinking.value = "high";
    thinking.change();
    await vi.advanceTimersByTimeAsync(1);
    contextWindow.value = "1000000";
    contextWindow.change();
    await vi.advanceTimersByTimeAsync(1);
    expect(decodeHarnessPluginRoute(f.binding.selection.model)).toEqual({
      harnessId: "pi",
      model: { id: "deepseek-flash" },
      thinkingOptionId: "high",
      contextWindowOptionId: "1000000",
    });

    model.value = "plain";
    model.change();
    await vi.advanceTimersByTimeAsync(1);
    expect(thinking.value).toBe("");
    expect(contextWindow.value).toBe("");
    expect(decodeHarnessPluginRoute(f.binding.selection.model)).toEqual({
      harnessId: "pi",
      model: { id: "plain" },
    });
    f.control.dispose();
  });

  it("blocks submit if the chosen thinking option is unavailable in the switched workspace", async () => {
    const f = fixture();
    f.client.inspectHarness
      .mockResolvedValueOnce({
        status: "ready",
        catalog: {
          models: [
            {
              ref: { id: "selected" },
              label: "Selected",
              supportedThinkingOptionIds: ["off", "high"],
            },
          ],
          defaultModel: { id: "selected" },
          thinkingOptions: [
            { id: "off", label: "Off" },
            { id: "high", label: "High" },
          ],
        },
        capabilities: {
          configuration: {
            selectModel: true,
            selectThinkingOption: true,
            selectPermissionMode: false,
          },
        },
      } as never)
      .mockResolvedValueOnce({
        status: "ready",
        catalog: {
          models: [
            {
              ref: { id: "selected" },
              label: "Selected",
              supportedThinkingOptionIds: ["off"],
            },
          ],
          defaultModel: { id: "selected" },
          thinkingOptions: [{ id: "off", label: "Off" }],
        },
        capabilities: {
          configuration: {
            selectModel: true,
            selectThinkingOption: true,
            selectPermissionMode: false,
          },
        },
      } as never);
    const harness = f.harness()!;
    const thinking = f.thinking()!;
    const workspace = f.workspace()!;
    harness.value = "pi";
    harness.change();
    await vi.advanceTimersByTimeAsync(1);
    thinking.value = "high";
    thinking.change();
    await vi.advanceTimersByTimeAsync(1);
    workspace.value = "project-a";
    workspace.change();
    await vi.advanceTimersByTimeAsync(1);

    expect(f.message()).toContain("thinking level is unavailable");
    f.submit();
    expect(f.createWorkspaceThread).not.toHaveBeenCalled();
    expect(f.saved).not.toHaveBeenCalled();
    f.control.dispose();
  });
});
