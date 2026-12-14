import { describe, expect, it, vi } from "vitest";
import { isolateRendererPrewarmConsumption } from "../src/renderer-prewarm-consumption.js";
import {
  createScopedDraftModelWriter,
  findScopedDraftModelBinding,
} from "../src/renderer-scoped-draft-model.js";

const mode = (model: string) => ({ collaborationMode: { settings: { model } } });
const warmed = (id: string, model: string) => ({ response: { thread: { id }, model } });
function fixture() {
  const consume = vi.fn<(...args: unknown[]) => Promise<unknown>>();
  const deleted = vi.fn();
  const discarded = vi.fn();
  const pool = {
    hasPrewarmedThread: vi.fn(() => true),
    consumePrewarmedThread: consume,
    deletePrewarmedThread: deleted,
  };
  const creation = {
    params: { prewarmedThreadManager: pool },
    async createConversation(_input: unknown, ready: Promise<void> = Promise.resolve()) {
      await ready;
      if (!this.params.prewarmedThreadManager.hasPrewarmedThread()) return null;
      return this.params.prewarmedThreadManager.consumePrewarmedThread("/same-cwd");
    },
  };
  const restore = isolateRendererPrewarmConsumption(
    { threadCreation: creation, startConversation: vi.fn() },
    discarded,
  );
  return { creation, pool, consume, discarded, deleted, restore };
}

describe("native prewarm consumption isolation", () => {
  it("keeps native pool ownership and allows matching external prewarms", async () => {
    const f = fixture();
    f.consume.mockResolvedValue(warmed("pi-draft", "codexplus/pi-native"));
    await expect(f.creation.createConversation(mode("codexplus/pi-native"))).resolves.toEqual(
      warmed("pi-draft", "codexplus/pi-native"),
    );
    expect(f.pool.hasPrewarmedThread).toHaveBeenCalledOnce();
    expect(f.pool.hasPrewarmedThread.mock.contexts[0]).toBe(f.pool);
    expect(f.consume.mock.contexts[0]).toBe(f.pool);
    expect(f.discarded).not.toHaveBeenCalled();
    expect(f.deleted).not.toHaveBeenCalled();
  });
  it("does not let the official entry consume an external draft at the same cwd", async () => {
    const f = fixture();
    f.consume.mockResolvedValue(warmed("pi-draft", "codexplus/pi-native"));
    await expect(f.creation.createConversation(mode("gpt-5"))).resolves.toBeNull();
    expect(f.discarded).toHaveBeenCalledExactlyOnceWith("pi-draft");
    expect(f.deleted).not.toHaveBeenCalled();
  });
  it("keeps concurrent invocation ownership across asynchronous native preparation", async () => {
    const f = fixture();
    const first = Promise.withResolvers<undefined>();
    const official = f.creation.createConversation(mode("gpt-5"), first.promise);
    f.consume.mockResolvedValueOnce(warmed("pi", "codexplus/pi-native"));
    await expect(f.creation.createConversation(mode("codexplus/pi-native"))).resolves.toEqual(
      warmed("pi", "codexplus/pi-native"),
    );
    f.consume.mockResolvedValueOnce(warmed("other-pi", "codexplus/pi-native"));
    first.resolve(undefined);
    await expect(official).resolves.toBeNull();
    expect(f.discarded).toHaveBeenCalledExactlyOnceWith("other-pi");
  });
  it("rejects wrong external configuration and official prewarm for an external creation", async () => {
    const f = fixture();
    f.consume
      .mockResolvedValueOnce(warmed("native", "gpt-5"))
      .mockResolvedValueOnce(warmed("pi", "codexplus/pi-native"));
    await expect(
      f.creation.createConversation(mode("codexplus/claude-code-native")),
    ).resolves.toBeNull();
    await expect(
      f.creation.createConversation(mode("codexplus/claude-code-native")),
    ).resolves.toBeNull();
    expect(f.deleted).toHaveBeenCalledWith("native");
    expect(f.discarded).toHaveBeenCalledWith("pi");
  });
  it("preserves official consumption and restores only its own hook", async () => {
    const f = fixture();
    f.consume.mockResolvedValue(warmed("official", "gpt-5"));
    await expect(f.creation.createConversation(mode("gpt-5"))).resolves.toEqual(
      warmed("official", "gpt-5"),
    );
    f.restore?.dispose();
    expect(f.creation.params.prewarmedThreadManager.consumePrewarmedThread).toBe(f.consume);
    expect(isolateRendererPrewarmConsumption({}, vi.fn())).toBeNull();
  });
  it.each(["throw", "reject"])(
    "rejects an incompatible prewarm even when its cleanup fails by %s",
    async (failure) => {
      const f = fixture();
      f.consume.mockResolvedValue(warmed("official", "gpt-5"));
      f.deleted.mockImplementation(() => {
        if (failure === "throw") throw new Error("Cleanup unavailable");
        return Promise.reject(new Error("Cleanup unavailable"));
      });
      await expect(f.creation.createConversation(mode("codexplus/pi-native"))).resolves.toBeNull();
      expect(f.deleted).toHaveBeenCalledExactlyOnceWith("official");
    },
  );
});

it("binds the reviewed draft setter tuple to its exact client identity", () => {
  const update = vi.fn();
  const draft = { modelSettings: null, isManuallyChanged: false };
  const row = Array<unknown>(14).fill(null);
  Object.assign(row, {
    6: "client-new-thread:a",
    7: "client-new-thread:a",
    9: update,
    10: draft,
    11: true,
    12: update,
    13: { draftSettings: draft, isNewThreadDraft: true, updateDraftSettings: update },
  });
  const setModel = vi.fn();
  const modelRow = Array<unknown>(24).fill(null);
  Object.assign(modelRow, {
    7: null,
    10: true,
    13: update,
    14: setModel,
    20: setModel,
    23: { setModelAndReasoningEffort: setModel },
  });
  const data = [row, modelRow];
  const element = {
    parentElement: null,
    __reactFiber$test: { updateQueue: { memoCache: { data } } },
  };
  expect(findScopedDraftModelBinding(element, "client-new-thread:a")).toEqual({ update });
  data.push([...row], [...modelRow]);
  expect(findScopedDraftModelBinding(element, "client-new-thread:a")?.update).toBe(update);
  data.pop();
  data.pop();
  const otherUpdate = vi.fn();
  const otherDraftRow = Object.assign([...row], {
    9: otherUpdate,
    12: otherUpdate,
    13: { draftSettings: draft, isNewThreadDraft: true, updateDraftSettings: otherUpdate },
  });
  data.push(otherDraftRow, Object.assign([...modelRow], { 13: otherUpdate }));
  expect(findScopedDraftModelBinding(element, "client-new-thread:a")).toBeNull();
  data.pop();
  data.pop();
  const root = { parentElement: null, querySelector: () => element, __reactFiber$root: {} };
  expect(findScopedDraftModelBinding(root, "client-new-thread:a")).toMatchObject({ update });
  modelRow[13] = vi.fn();
  expect(findScopedDraftModelBinding(element, "client-new-thread:a")).toBeNull();
  modelRow[13] = update;
  expect(findScopedDraftModelBinding(element, "client-new-thread:b")).toBeNull();
  row[12] = vi.fn();
  expect(findScopedDraftModelBinding(element, "client-new-thread:a")).toBeNull();
});
it("binds the Desktop 26.1209 Model tuple without changing another draft or native defaults", () => {
  // Live 26.1209 layout: the draft identity keeps its short memo row while the
  // Model context moved to a longer row that no longer carries the draft id and
  // no longer exposes `usesAccountPreferences`; only the shared setter links them.
  const original = { modelSettings: null, isManuallyChanged: false, serviceTier: null };
  let draft: Record<string, unknown> = original;
  const update = vi.fn((apply: (value: typeof draft) => typeof draft) => {
    draft = apply(draft);
  });
  const draftId = "client-new-thread:mac";
  const identity = Array<unknown>(14).fill(null);
  Object.assign(identity, {
    6: draftId,
    7: draftId,
    8: draftId,
    9: update,
    10: original,
    11: true,
    12: update,
    13: { draftSettings: original, isNewThreadDraft: true, updateDraftSettings: update },
  });
  const setModel = vi.fn();
  const modelSettings = {
    model: "gpt-6.3-astra",
    reasoningEffort: "low",
    profile: null,
    isLoading: false,
  };
  const model = Array<unknown>(135).fill(null);
  Object.assign(model, {
    24: update,
    31: setModel,
    32: modelSettings,
    33: setModel,
    134: { modelSettings, setModelAndReasoningEffort: setModel },
  });
  const element = {
    parentElement: null,
    __reactFiber$test: {
      updateQueue: { memoCache: { data: [identity, model] } },
      return: null,
    },
  };
  const binding = findScopedDraftModelBinding(element, draftId);
  expect(binding).toMatchObject({ update });
  if (!binding) throw new Error("Missing current Desktop draft binding");
  const writer = createScopedDraftModelWriter();
  writer.apply(draftId, binding, "codexplus/claude-code-native");
  expect(draft.modelSettings).toEqual({
    model: "codexplus/claude-code-native",
    reasoningEffort: null,
    profile: null,
  });
  expect(draft.isManuallyChanged).toBe(true);
  expect(draft).not.toHaveProperty("modelSettingsPersistAsDefault");
  expect(setModel).not.toHaveBeenCalled();
  writer.apply(draftId, binding, null);
  expect(draft).toEqual(original);
  expect(findScopedDraftModelBinding(element, "client-new-thread:other")).toBeNull();
  model[24] = vi.fn();
  expect(findScopedDraftModelBinding(element, draftId)).toBeNull();
  model[24] = update;
  model[33] = vi.fn();
  expect(findScopedDraftModelBinding(element, draftId)).toBeNull();
});

it.each(["52-slot", "26.1103 (53-slot)", "55-slot", "reshuffled"] as const)(
  "binds the unique submit owner with a %s layout",
  (layout) => {
    const current = layout === "55-slot" || layout === "reshuffled";
    const draftId = "client-new-thread:current";
    const store = { get() {}, set() {} };
    const original = { modelSettings: { model: "native", reasoningEffort: "high" } };
    let draft = original as Record<string, unknown>;
    const update = (apply: (value: typeof draft) => typeof draft) => {
      draft = apply(draft);
    };
    const otherUpdate = () => {
      throw new Error("not the creation writer");
    };
    const modelCallback = () => {
      throw new Error("not a draft-only setter");
    };
    const settings = { model: "native", reasoning_effort: "high" };
    const activeMode = { mode: "default", settings };
    const tuple = (length: number, slots: Record<number, unknown>) => {
      const row = Object.assign(
        Array<unknown>(length).fill(Symbol.for("react.memo_cache_sentinel")),
        slots,
      );
      return layout === "reshuffled" ? [null, ...row.toReversed(), "unrelated"] : row;
    };
    const projected = { ...original.modelSettings, profile: null, isLoading: false };
    const identity = (setter: typeof update, storeView = store, draftSettings = original) =>
      tuple(14, {
        6: draftId,
        7: draftId,
        8: storeView,
        9: setter,
        10: draftSettings,
        11: true,
        12: setter,
        13: { draftSettings, isNewThreadDraft: true, updateDraftSettings: setter },
      });
    const model = (setter: typeof update) => {
      const result = {
        modelSettings: projected,
        setModelAndReasoningEffort: modelCallback,
      };
      return current
        ? tuple(37, {
            16: null,
            21: true,
            24: setter,
            27: modelCallback,
            32: projected,
            33: modelCallback,
            36: result,
          })
        : tuple(24, {
            7: null,
            10: true,
            13: setter,
            14: modelCallback,
            20: modelCallback,
            23: result,
          });
    };
    const creation = (mode = activeMode) =>
      current
        ? tuple(55, {
            42: "native",
            43: "high",
            44: settings,
            46: settings,
            47: mode,
            52: mode,
            54: { activeMode: mode },
          })
        : layout === "26.1103 (53-slot)"
          ? tuple(53, {
              40: "native",
              41: "high",
              42: settings,
              45: mode,
              50: mode,
              52: { activeMode: mode },
            })
          : tuple(52, {
              39: "native",
              40: "high",
              41: settings,
              44: mode,
              49: mode,
              51: { activeMode: mode },
            });
    const unrelated = { ...activeMode };
    const onPendingThreadCreated = current ? vi.fn() : undefined;
    const submitters = { handleSubmitLocal: vi.fn(), handleNewWorktreeConversation: vi.fn() };
    const submit = current
      ? tuple(263, { 82: activeMode, 85: draftId, 100: onPendingThreadCreated, 115: submitters })
      : tuple(264, { 80: activeMode, 83: draftId, 98: onPendingThreadCreated, 113: submitters });
    const owningCreation = creation();
    const sameFiberBypass = () => {
      throw new Error("not the submit writer");
    };
    const data = [
      owningCreation,
      ...(layout === "reshuffled" ? [["unrelated memo row"]] : []),
      model(update),
      identity(update),
      creation(unrelated),
      model(sameFiberBypass),
      identity(sameFiberBypass, { ...store }),
      model(update),
      identity(update, { ...store }),
    ];
    if (layout === "reshuffled") data.push(submit);
    else data.unshift(submit);
    const creationOwner = {
      memoizedProps: {
        onLocalSubmitStart: undefined,
        submitDisabled: false,
        onPendingThreadCreated,
      },
      updateQueue: { memoCache: { data } },
    };
    const bypassStore = current ? { ...store } : store;
    const bypass = [creation(), model(otherUpdate), identity(otherUpdate, bypassStore)];
    const element = {
      parentElement: null,
      __reactFiber$fixture: {
        updateQueue: { memoCache: { data: bypass } },
        return: creationOwner,
      },
    };
    const binding = findScopedDraftModelBinding(element, draftId);
    expect(binding?.update).toBe(update);
    expect(binding?.creationModes?.[0]).toBe(activeMode);
    if (!binding) throw new Error("Missing verified creation writer");
    const writer = createScopedDraftModelWriter();
    writer.apply(draftId, binding, "codexplus/pi-native");
    expect(draft.modelSettings).toMatchObject({ model: "codexplus/pi-native" });
    expect(draft.isManuallyChanged).toBe(true);
    writer.apply(draftId, binding, null);
    expect(draft.modelSettings).toBe(original.modelSettings);
    const size = data.length;
    data.push(creation(), model(otherUpdate), identity(otherUpdate, { ...store }));
    expect(findScopedDraftModelBinding(element, draftId)).toBeNull();
    data.splice(size);

    bypass[2] = identity(otherUpdate, bypassStore, { ...original });
    expect(findScopedDraftModelBinding(element, draftId)).toBeNull();
    bypass[2] = identity(otherUpdate, bypassStore);
    bypass[1] = model(otherUpdate);

    const ownerIndex = data.indexOf(owningCreation);
    data[ownerIndex] = creation(unrelated);
    expect(findScopedDraftModelBinding(element, draftId)).toBeNull();
    data[ownerIndex] = owningCreation;

    submit.push(unrelated);
    expect(findScopedDraftModelBinding(element, draftId)).toBeNull();
    submit.pop();
    Object.freeze(activeMode);
    expect(findScopedDraftModelBinding(element, draftId)).toBeNull();
  },
);

it("keeps drafts independent and restores native settings without default persistence", () => {
  const writer = createScopedDraftModelWriter();
  const original = {
    modelSettings: { model: "gpt-5", profile: "work", reasoningEffort: "high" },
    isManuallyChanged: false,
  };
  let a: Record<string, unknown> = original;
  let b: Record<string, unknown> = original;
  const setA = (f: (value: typeof a) => typeof a) => {
    a = f(a);
  };
  const setB = (f: (value: typeof b) => typeof b) => {
    b = f(b);
  };
  writer.apply("a", { update: setA }, "codexplus/pi-native");
  expect(a.isManuallyChanged).toBe(true);
  expect(b).toBe(original);
  writer.apply("b", { update: setB }, "codexplus/claude-code-native");
  writer.apply("a", { update: setA }, null);
  expect(a.modelSettings).toBe(original.modelSettings);
  expect((b.modelSettings as { model: string }).model).toBe("codexplus/claude-code-native");
  writer.dispose();
  expect(b.modelSettings).toBe(original.modelSettings);
});

it.each(["restore", "dispose"])(
  "restores native settings when %s precedes queued draft updaters",
  (operation) => {
    const writer = createScopedDraftModelWriter();
    const original = { modelSettings: { model: "native-model" }, isManuallyChanged: false };
    let draft: Record<string, unknown> = original;
    const queued: ((current: typeof draft) => typeof draft)[] = [];
    const binding = {
      update: (updater: (current: typeof draft) => typeof draft) => {
        queued.push(updater);
      },
    };
    writer.apply("draft", binding, "codexplus/pi-native");
    writer.apply("draft", binding, "codexplus/claude-code-native");
    if (operation === "restore") writer.apply("draft", binding, null);
    else writer.dispose();
    for (const updater of queued) draft = updater(draft);
    expect(draft).toEqual(original);
    expect(writer.has("draft")).toBe(false);
    expect(writer.model("draft")).toBeNull();
  },
);

it("keeps the original native settings across queued external selections", () => {
  const writer = createScopedDraftModelWriter();
  const original = { modelSettings: { model: "native-model" }, isManuallyChanged: false };
  let draft: Record<string, unknown> = original;
  const queued: ((current: typeof draft) => typeof draft)[] = [];
  const binding = {
    update: (updater: (current: typeof draft) => typeof draft) => {
      queued.push(updater);
    },
  };
  writer.apply("draft", binding, "codexplus/pi-native");
  writer.apply("draft", binding, "codexplus/claude-code-native");
  for (const updater of queued.splice(0)) draft = updater(draft);
  expect(draft.modelSettings).toMatchObject({ model: "codexplus/claude-code-native" });
  writer.apply("draft", binding, null);
  for (const updater of queued) draft = updater(draft);
  expect(draft).toEqual(original);
  expect(writer.has("draft")).toBe(false);
});

it("marks the draft as manually changed even when the transport Model is already set", () => {
  const writer = createScopedDraftModelWriter();
  const original = {
    modelSettings: { model: "codexplus/pi-native", reasoningEffort: null, profile: null },
    isManuallyChanged: false,
  };
  let draft: Record<string, unknown> = original;
  const update = (f: (current: typeof draft) => typeof draft) => {
    draft = f(draft);
  };
  writer.apply("draft", { update }, "codexplus/pi-native");
  expect(draft.isManuallyChanged).toBe(true);
  expect(draft.modelSettings).toMatchObject({ model: "codexplus/pi-native" });
  writer.dispose();
  expect(draft).toEqual(original);
});

it("keeps a later native Model choice instead of restoring its own carrier", () => {
  const writer = createScopedDraftModelWriter();
  const original = { modelSettings: { model: "native-model" }, isManuallyChanged: false };
  let draft: Record<string, unknown> = original;
  const update = (f: (current: typeof draft) => typeof draft) => {
    draft = f(draft);
  };
  writer.apply("draft", { update }, "codexplus/claude-code-native");
  draft = {
    ...draft,
    modelSettings: { ...(draft.modelSettings as Record<string, unknown>), model: "gpt-6.3-astra" },
  };
  writer.apply("draft", { update }, null);
  expect(draft.modelSettings).toMatchObject({ model: "gpt-6.3-astra" });
  expect(writer.has("draft")).toBe(false);
});
