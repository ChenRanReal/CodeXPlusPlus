import {
  nativeScheduleModelRows,
  readNativeScheduleForm,
  readNativeScheduleWorkspaces,
  type NativeScheduleExternalBlock,
  type NativeScheduleWorkspace,
  type NativeScheduleWorkspaceThread,
  type NativeScheduleModel,
} from "@codexhost/desktop-control/renderer-bindings";
import {
  encodeHarnessPluginRoute,
  harnessContextWindowOptionIdSchema,
  harnessModelRefFromKey,
  harnessModelRefKey,
  harnessThinkingOptionIdSchema,
  sameHarnessModelRef,
  type HarnessContextWindowOption,
  type HarnessId,
  type HarnessModel,
  type HarnessModelCatalog,
  type HarnessPluginDescriptor,
  type HarnessThinkingOption,
} from "@codexhost/shared-contracts";
import { createRendererAgentIcon } from "./renderer-agent-icon.js";
import type { RendererModelClient } from "./renderer-model-client.js";
import { contextWindowOptionsForModel, thinkingOptionsForModel } from "./renderer-model-picker.js";
import {
  createSchedulePicker,
  schedulePickerStyles,
  type SchedulePickerItem,
} from "./renderer-native-schedule-picker.js";

type ModelClient = Pick<RendererModelClient, "inspectHarness">;
type ModelRow = ReturnType<typeof nativeScheduleModelRows>[number];
type RowAppearance = { hidden: boolean; display: string; priority: string };
function restoreRow(row: ModelRow, appearance: RowAppearance) {
  row.hidden = appearance.hidden;
  row.style.setProperty("display", appearance.display, appearance.priority);
}
export interface NativeScheduleControlsOptions {
  getClient(): ModelClient | null;
  /** Already confirmed ready in the current local connection's cache. Never probes. */
  getAvailablePlugins(): readonly HarnessPluginDescriptor[];
  subscribeAvailability(listener: () => void): () => void;
  canRouteExternal(): boolean;
  createWorkspaceThread(
    input: { workspace: NativeScheduleWorkspace; model: string; title: string },
    signal: AbortSignal,
  ): Promise<NativeScheduleWorkspaceThread>;
  locale(): string;
}

/** Desktop owns task storage and navigation. Only an explicitly chosen external
 * workspace prepares a native chat before submitting the official target form.
 */
export function installRendererNativeScheduleControls(
  document: Document,
  options: NativeScheduleControlsOptions,
) {
  const view = document.defaultView ?? window;
  const mounted = new Map<HTMLFormElement, ReturnType<typeof mount>>();
  let disposed = false;
  let frame: number | null = null;
  const text = (zh: string, en: string) => (options.locale() === "zh-CN" ? zh : en);
  const schedule = () => {
    if (!disposed && frame === null) frame = view.requestAnimationFrame(scan);
  };
  function mount(form: HTMLFormElement) {
    const root = document.createElement("div");
    root.dataset.codexhostScheduleControls = "true";
    // Shadow controls are not native form fields; React retains the task form.
    const shadow = root.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = `
      :host { display:block; contain:inline-size; margin:0 0 16px; color:inherit; font:inherit; --text:var(--color-text-primary,CanvasText); --muted:var(--color-text-secondary,light-dark(#6b6b6b,#b5b5b5)); --border:var(--color-border-default,light-dark(#e1e1e1,#454545)); --hover:var(--color-token-list-hover-background,light-dark(rgba(0,0,0,.05),rgba(255,255,255,.08))); --surface:var(--color-token-dropdown-background,var(--color-background-surface,Canvas)); --focus:var(--color-text-info,#387aff); }
      * { box-sizing:border-box; }
      fieldset { border:1px solid var(--border); border-radius:16px; padding:0 12px; margin:0; min-width:0; }
      .row { display:flex; align-items:center; justify-content:space-between; gap:16px; min-width:0; min-height:52px; padding:8px 0 8px 4px; font:inherit; }
      .row + .row { border-top:1px solid var(--border); }
      .name { flex:none; }
      .value { display:flex; justify-content:flex-end; min-width:0; max-width:72%; }
      fieldset:disabled { opacity:.6; }
      ${schedulePickerStyles}
      .message { display:flex; align-items:baseline; gap:8px; margin:8px 4px 0; color:var(--muted); font-size:12px; line-height:1.5; }
      .message[data-tone="warning"] { color:var(--color-text-warning, light-dark(#8a5a00, #f0c36a)); font-size:13px; }
      p { margin:0; min-width:0; overflow-wrap:anywhere; }
      button.retry { border:0; border-radius:4px; padding:2px 4px; color:inherit; background:transparent; font:inherit; text-decoration:underline; cursor:pointer; flex-shrink:0; }
      button.retry:focus-visible { outline:2px solid var(--focus); outline-offset:2px; }
      [hidden] { display:none!important; }
    `;
    const fields = document.createElement("fieldset");
    const harness = createSchedulePicker(document, {
      label: "Harness",
      listLabel: text("选择 Harness", "Choose a Harness"),
      retainMissing: true,
      onChange: () => onHarness(),
    });
    const model = createSchedulePicker(document, {
      label: text("模型", "Model"),
      listLabel: text("选择模型", "Choose a Model"),
      retainMissing: true,
      onChange: () => {
        syncThinking(false);
        syncContextWindow(false);
        applyModel();
      },
    });
    const workspace = createSchedulePicker(document, {
      label: text("工作区", "Workspace"),
      listLabel: text("选择工作区", "Choose a workspace"),
      retainMissing: true,
      onOpen: () => refreshWorkspaces(),
      onChange: () => {
        const next = workspaces.find(({ id }) => id === workspace.value) ?? null;
        if (next?.id === selectedWorkspace?.id && next?.cwd === selectedWorkspace?.cwd) return;
        selectedWorkspace = next;
        void loadModels({ preserveSelection: models.length > 0 });
      },
    });
    const thinking = createSchedulePicker(document, {
      label: text("思考强度", "Thinking"),
      listLabel: text("选择思考强度", "Choose thinking level"),
      retainMissing: true,
      onChange: () => applyModel(),
    });
    const contextWindow = createSchedulePicker(document, {
      label: text("上下文长度", "Context window"),
      listLabel: text("选择上下文长度", "Choose context window"),
      retainMissing: true,
      onChange: () => applyModel(),
    });
    const label = (name: string, picker: { root: HTMLElement }) => {
      const row = document.createElement("div");
      row.className = "row";
      const title = document.createElement("span");
      title.className = "name";
      title.textContent = name;
      const value = document.createElement("div");
      value.className = "value";
      value.append(picker.root);
      row.append(title, value);
      fields.append(row);
      return row;
    };
    label("Harness", harness);
    const modelRow = label(text("模型", "Model"), model);
    const thinkingRow = label(text("思考强度", "Thinking"), thinking);
    const contextWindowRow = label(text("上下文长度", "Context window"), contextWindow);
    const workspaceRow = label(text("工作区", "Workspace"), workspace);
    const status = document.createElement("p");
    status.setAttribute("role", "status");
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "retry";
    retry.textContent = text("重试", "Retry");
    retry.hidden = true;
    const messageRow = document.createElement("div");
    messageRow.className = "message";
    messageRow.append(status, retry);
    shadow.append(style, fields, messageRow);
    const editor = form.querySelector('[contenteditable="true"][role="textbox"], textarea');
    const container = editor?.closest("fieldset")?.querySelector(":scope > div") ?? form;
    container.prepend(root);
    let retired = false;
    let client = options.getClient();
    let selectedHarness = "codex";
    let availablePlugins: readonly HarnessPluginDescriptor[] = [];
    let generation = 0;
    let loading = false;
    let confirming = false;
    let confirmationTimer: number | undefined;
    let error = "";
    let catalog: HarnessModelCatalog | undefined;
    let thinkingSelectable = false;
    let contextWindowSelectable = false;
    let models: HarnessModel[] = [];
    let thinkingOptions: HarnessThinkingOption[] = [];
    let contextWindowOptions: HarnessContextWindowOption[] = [];
    let workspaces: NativeScheduleWorkspace[] = [];
    let selectedWorkspace: NativeScheduleWorkspace | null = null;
    let workspaceCreation: {
      controller: AbortController;
      pending: boolean;
      error: string;
      thread: NativeScheduleWorkspaceThread | undefined;
    } | null = null;
    let carrier: string | null = null;
    let original: NativeScheduleModel | null = null;
    let restoring: NativeScheduleModel | null = null;
    const hiddenRows = new Map<ModelRow, RowAppearance>();
    const external = () => selectedHarness !== "codex";
    const available = () =>
      options.getAvailablePlugins().some((plugin) => plugin.id === selectedHarness);
    const harnessItem = (
      id: string,
      name: string,
      plugin?: HarnessPluginDescriptor,
    ): SchedulePickerItem => ({
      value: id,
      label: name,
      icon: createRendererAgentIcon(id, 18, document, plugin),
    });
    // A cold cache has no external plugins, and sync skips an unchanged empty list.
    harness.setItems([harnessItem("codex", "Codex")]);
    harness.value = "codex";
    const syncAvailablePlugins = () => {
      const next = options.getAvailablePlugins();
      if (
        next.length === availablePlugins.length &&
        next.every(
          (plugin, index) =>
            plugin.id === availablePlugins[index]?.id &&
            plugin.name === availablePlugins[index]?.name,
        )
      )
        return;
      availablePlugins = next;
      harness.setItems([
        harnessItem("codex", "Codex"),
        ...next.map((plugin) => harnessItem(plugin.id, plugin.name, plugin)),
      ]);
      // A disappeared selection is not an implicit switch to Codex.
      harness.value = selectedHarness;
    };
    function refreshWorkspaces() {
      workspaces = readNativeScheduleWorkspaces(document);
      workspace.setItems([
        { value: "", label: text("自动分配", "Automatic") },
        ...workspaces.map(({ id, label, cwd }) => ({ value: id, label: `${label} · ${cwd}` })),
      ]);
      workspace.value = selectedWorkspace?.id ?? "";
      update();
    }
    const cancelConfirmation = () => {
      if (confirmationTimer !== undefined) view.clearTimeout(confirmationTimer);
      confirmationTimer = undefined;
      confirming = false;
    };
    const restoredSelection = (selection: NativeScheduleModel) =>
      restoring &&
      (restoring.model === null
        ? !selection.model?.startsWith("codexhost/")
        : selection.model === restoring.model &&
          selection.reasoningEffort === restoring.reasoningEffort);
    // React can commit a draft Model without changing any DOM (Advanced closed).
    // Briefly read committed props; never replay the setter or schedule writes.
    const confirmSelection = () => {
      cancelConfirmation();
      confirming = true;
      const deadline = Date.now() + 5000;
      const check = () => {
        if (retired) return;
        const binding = readNativeScheduleForm(form);
        const confirmed =
          binding &&
          (external()
            ? binding.selection.model === carrier
            : !restoring || restoredSelection(binding.selection));
        if (
          !binding ||
          !options.canRouteExternal() ||
          client !== options.getClient() ||
          confirmed ||
          Date.now() >= deadline
        )
          cancelConfirmation();
        else confirmationTimer = view.setTimeout(check, 50);
        update();
      };
      confirmationTimer = view.setTimeout(check, 0);
    };
    const restore = () => {
      const binding = readNativeScheduleForm(form);
      if (original && carrier && (!binding || binding.selection.model === carrier || confirming)) {
        restoring = original;
        binding?.setModel(original);
        confirmSelection();
      }
      carrier = null;
      original = null;
      selectedWorkspace = null;
      workspace.value = "";
      thinking.value = "";
      contextWindow.value = "";
    };
    const findModel = (key: string) => {
      if (!key) return undefined;
      const ref = harnessModelRefFromKey(key);
      return models.find((entry) => sameHarnessModelRef(entry.ref, ref));
    };
    const hasVisibleThinkingOptions = (options: readonly HarnessThinkingOption[]) =>
      options.length > 0 && !(options.length === 1 && options[0]?.id === "off");
    const hasVisibleContextWindowOptions = (options: readonly HarnessContextWindowOption[]) =>
      options.length > 1;
    const thinkingValid = () =>
      !thinking.value || thinkingOptions.some((option) => option.id === thinking.value);
    const contextWindowValid = () =>
      !contextWindow.value ||
      contextWindowOptions.some((option) => option.id === contextWindow.value);
    const syncContextWindow = (preserveSelection: boolean) => {
      const selected = findModel(model.value);
      const next =
        contextWindowSelectable && catalog && selected
          ? contextWindowOptionsForModel(catalog, selected.ref)
          : [];
      const defaultOption = catalog?.defaultContextWindowOptionId
        ? next.find((option) => option.id === catalog?.defaultContextWindowOptionId)
        : undefined;
      const visible = hasVisibleContextWindowOptions(next);
      const previous = contextWindow.value;
      const changed =
        next.length !== contextWindowOptions.length ||
        next.some(
          (option, index) =>
            option.id !== contextWindowOptions[index]?.id ||
            option.label !== contextWindowOptions[index]?.label,
        );
      contextWindowOptions = next;
      if (visible) {
        if (changed || !preserveSelection) {
          contextWindow.setItems([
            {
              value: "",
              label: defaultOption
                ? text(`默认（${defaultOption.label}）`, `Default (${defaultOption.label})`)
                : text("默认", "Default"),
            },
            ...next.map((option) => ({ value: option.id, label: option.label })),
          ]);
        }
        contextWindow.value =
          preserveSelection || !previous || next.some((option) => option.id === previous)
            ? previous
            : "";
      } else {
        if (changed || !preserveSelection) {
          contextWindow.setItems(
            preserveSelection && previous ? [{ value: "", label: text("默认", "Default") }] : [],
          );
        }
        contextWindow.value = preserveSelection ? previous : "";
      }
    };
    const syncThinking = (preserveSelection: boolean) => {
      const selected = findModel(model.value);
      const next =
        thinkingSelectable && catalog && selected
          ? thinkingOptionsForModel(catalog, selected.ref)
          : [];
      const defaultOption = catalog?.defaultThinkingOptionId
        ? next.find((option) => option.id === catalog?.defaultThinkingOptionId)
        : undefined;
      const visible = hasVisibleThinkingOptions(next);
      const previous = thinking.value;
      const changed =
        next.length !== thinkingOptions.length ||
        next.some(
          (option, index) =>
            option.id !== thinkingOptions[index]?.id ||
            option.label !== thinkingOptions[index]?.label,
        );
      thinkingOptions = next;
      if (visible) {
        if (changed || !preserveSelection) {
          thinking.setItems([
            {
              value: "",
              label: defaultOption
                ? text(`默认（${defaultOption.label}）`, `Default (${defaultOption.label})`)
                : text("默认", "Default"),
            },
            ...next.map((option) => ({ value: option.id, label: option.label })),
          ]);
        }
        thinking.value =
          preserveSelection || !previous || next.some((option) => option.id === previous)
            ? previous
            : "";
      } else {
        if (changed || !preserveSelection) {
          thinking.setItems(
            preserveSelection && previous ? [{ value: "", label: text("默认", "Default") }] : [],
          );
        }
        thinking.value = preserveSelection ? previous : "";
      }
    };
    const applyModel = () => {
      const binding = readNativeScheduleForm(form);
      const selected = findModel(model.value);
      if (
        !external() ||
        workspaceCreation !== null ||
        !binding?.supportsExternal ||
        !available() ||
        binding.hasTarget ||
        binding.isSaving ||
        !selected ||
        !thinkingValid() ||
        !contextWindowValid()
      )
        return;
      original ??= restoring ?? binding.selection;
      restoring = null;
      const selectedThinking = thinking.value
        ? harnessThinkingOptionIdSchema.parse(thinking.value)
        : undefined;
      const selectedContextWindow = contextWindow.value
        ? harnessContextWindowOptionIdSchema.parse(contextWindow.value)
        : undefined;
      carrier = encodeHarnessPluginRoute({
        harnessId: selectedHarness as HarnessId,
        model: selected.ref,
        ...(selectedThinking ? { thinkingOptionId: selectedThinking } : {}),
        ...(selectedContextWindow ? { contextWindowOptionId: selectedContextWindow } : {}),
      });
      binding.setModel({ model: carrier, reasoningEffort: null });
      confirmSelection();
      update();
    };
    const loadModels = async ({
      preserveSelection = false,
      credentialAccess,
    }: { preserveSelection?: boolean; credentialAccess?: "allow" | "retry" } = {}) => {
      const request = ++generation;
      const previousModel = model.value;
      if (!preserveSelection) {
        cancelConfirmation();
        catalog = undefined;
        thinkingSelectable = false;
        contextWindowSelectable = false;
        models = [];
        thinkingOptions = [];
        contextWindowOptions = [];
        model.setItems([]);
        model.value = "";
        model.setPlaceholder(text("正在加载模型…", "Loading models…"), true);
        thinking.setItems([]);
        thinking.value = "";
        contextWindow.setItems([]);
        contextWindow.value = "";
      }
      error = "";
      loading = true;
      update();
      const requestedHarness = selectedHarness;
      const selectedClient = client;
      try {
        if (!selectedClient) throw Error(text("本地连接不可用。", "Local connection unavailable."));
        const result = await selectedClient.inspectHarness({
          harnessId: requestedHarness as HarnessId,
          ...(selectedWorkspace ? { cwd: selectedWorkspace.cwd } : {}),
          ...(credentialAccess ? { credentialAccess } : {}),
        });
        if (retired || request !== generation || selectedClient !== options.getClient()) return;
        if (result.status !== "ready")
          throw Error(
            result.error.message ||
              text("所选 Harness 不可用。", "The selected Harness is unavailable."),
          );
        const selectedModel = preserveSelection ? model.value : previousModel;
        catalog = result.catalog;
        thinkingSelectable = result.capabilities?.configuration?.selectThinkingOption === true;
        contextWindowSelectable = result.capabilities?.configuration?.selectContextWindow === true;
        const next = result.catalog.models;
        const changed =
          next.length !== models.length ||
          next.some(
            (entry, index) =>
              !sameHarnessModelRef(entry.ref, models[index]?.ref) ||
              entry.label !== models[index]?.label,
          );
        models = next;
        if (changed || !preserveSelection)
          model.setItems(
            models.map((entry) => ({ value: harnessModelRefKey(entry.ref), label: entry.label })),
          );
        const defaultModel = result.catalog.defaultModel;
        const fallback =
          models.find((entry) => sameHarnessModelRef(entry.ref, defaultModel)) ?? models[0];
        model.value =
          preserveSelection || findModel(selectedModel)
            ? selectedModel
            : fallback
              ? harnessModelRefKey(fallback.ref)
              : "";
        model.setPlaceholder("");
        syncThinking(preserveSelection);
        syncContextWindow(preserveSelection);
        if (!models.length) throw Error(text("没有可用模型。", "No models are available."));
        // A workspace changes creation context, not the user's Model choice.
        if (!preserveSelection) applyModel();
      } catch (cause) {
        if (retired || request !== generation) return;
        error =
          cause instanceof Error ? cause.message : text("模型读取失败。", "Could not read models.");
        if (!preserveSelection) model.setPlaceholder(text("模型加载失败", "Models unavailable"));
      } finally {
        if (!retired && request === generation) {
          loading = false;
          update();
        }
      }
    };
    const onHarness = () => {
      const binding = readNativeScheduleForm(form);
      if (binding?.hasTarget || binding?.isSaving || workspaceCreation) return;
      selectedHarness = harness.value;
      client = options.getClient();
      if (!external()) restore();
      generation++;
      catalog = undefined;
      thinkingSelectable = false;
      contextWindowSelectable = false;
      models = [];
      thinkingOptions = [];
      contextWindowOptions = [];
      model.setItems([]);
      model.value = "";
      model.setPlaceholder("");
      thinking.setItems([]);
      thinking.value = "";
      contextWindow.setItems([]);
      contextWindow.value = "";
      error = "";
      loading = false;
      if (external()) {
        refreshWorkspaces();
        void loadModels({ credentialAccess: "allow" });
      }
      update();
    };
    retry.addEventListener("click", () => {
      if (error)
        void loadModels({ preserveSelection: models.length > 0, credentialAccess: "retry" });
      else applyModel();
    });
    function blockedReason(): string {
      const binding = readNativeScheduleForm(form);
      if (!external()) {
        // A null native Model delegates to Desktop's current default. Its
        // render-time normalization may already have filled Model and Effort.
        const restored = binding && restoredSelection(binding.selection);
        if (restoring && !restored)
          return text(
            "正在恢复 Codex 配置，请稍后提交。",
            "Restoring Codex settings. Submit again once ready.",
          );
        restoring = null;
        if (binding?.selection.model?.startsWith("codexhost/"))
          return text(
            "任务仍携带外部 Model，请重新打开弹窗。",
            "The task still carries an external Model. Reopen the dialog.",
          );
        return "";
      }
      if (!binding || !options.canRouteExternal() || client !== options.getClient())
        return text(
          "任务接入或本地连接不可用，请重新打开弹窗。",
          "Task binding or local connection unavailable. Reopen the dialog.",
        );
      if (!available())
        return text(
          "所选 Harness 已不在本地可用列表中，请重新选择。",
          "The selected Harness is no longer available locally. Choose another Harness.",
        );
      if (!binding.supportsExternal) return externalModeMessage(binding.externalBlock);
      if (workspaceCreation?.error) return workspaceCreation.error;
      if (workspaceCreation?.pending)
        return text("正在创建工作区会话…", "Creating workspace chat…");
      const chosen = selectedWorkspace;
      if (
        chosen &&
        !binding.hasTarget &&
        !workspaces.some(({ id, cwd }) => id === chosen.id && cwd === chosen.cwd)
      )
        return text(
          "所选工作区已不可用，请重新选择。",
          "The selected workspace is no longer available. Choose another workspace.",
        );
      if (error) return error;
      if (loading)
        return models.length > 0
          ? text(
              "正在确认工作区的模型配置，请稍后提交。",
              "Checking workspace models. Submit again once ready.",
            )
          : text("请等待并选择可用的 Model。", "Wait for an available Model and select it.");
      if (!carrier || !findModel(model.value))
        return text(
          "当前模型在此工作区不可用，请重新选择模型。",
          "The selected Model is unavailable in this workspace. Choose another Model.",
        );
      if (!thinkingValid())
        return text(
          "当前思考强度在此工作区不可用，请重新选择思考强度。",
          "The selected thinking level is unavailable in this workspace. Choose another thinking level.",
        );
      if (!contextWindowValid())
        return text(
          "当前上下文长度在此工作区不可用，请重新选择上下文长度。",
          "The selected context window is unavailable in this workspace. Choose another context window.",
        );
      if (binding.selection.model !== carrier && confirming)
        return text("正在应用模型…", "Applying Model…");
      if (binding.selection.model !== carrier)
        return text(
          "任务的 Model 尚未确认，请重新选择 Model。",
          "The task Model is not confirmed. Select the Model again.",
        );
      return "";
    }
    function update() {
      if (retired) return;
      syncAvailablePlugins();
      const binding = readNativeScheduleForm(form);
      const active = external();
      const showThinking =
        active && (hasVisibleThinkingOptions(thinkingOptions) || Boolean(thinking.value));
      const showContextWindow =
        active &&
        (hasVisibleContextWindowOptions(contextWindowOptions) || Boolean(contextWindow.value));
      modelRow.hidden = !active;
      thinkingRow.hidden = !showThinking;
      contextWindowRow.hidden = !showContextWindow;
      workspaceRow.hidden = !active;
      fields.disabled = Boolean(binding?.isSaving || binding?.hasTarget || workspaceCreation);
      workspace.disabled =
        (loading && models.length === 0) ||
        confirming ||
        !binding?.supportsExternal ||
        !available();
      const modelBusy = (loading && models.length === 0) || (confirming && active);
      model.disabled =
        modelBusy || models.length === 0 || !binding?.supportsExternal || !available();
      model.busy = modelBusy;
      thinking.disabled = modelBusy || !showThinking || !binding?.supportsExternal || !available();
      thinking.busy = confirming && active;
      contextWindow.disabled =
        modelBusy || !showContextWindow || !binding?.supportsExternal || !available();
      contextWindow.busy = confirming && active;
      harness.busy = confirming && !active;
      harness.disabled = fields.disabled;
      const externalBlocked = !binding?.supportsExternal || !options.canRouteExternal();
      harness.setDisabledValues(externalBlocked ? (id) => id !== "codex" : () => false);
      const blocked = blockedReason();
      const message =
        (loading && models.length === 0) || confirming
          ? ""
          : active
            ? blocked
            : blocked ||
              error ||
              (!binding?.supportsExternal
                ? text(
                    "外部 Harness 需要在高级设置中选择本地、固定聊天。",
                    "For external Harnesses, choose local execution in the same chat under Advanced.",
                  )
                : "");
      if (status.textContent !== message) status.textContent = message;
      const modeBlocked = Boolean(active && binding && !binding.supportsExternal);
      messageRow.dataset.tone = modeBlocked ? "warning" : "";
      holdSubmit(modeBlocked, modeBlocked ? message : "");
      messageRow.hidden = !message;
      retry.hidden =
        !active ||
        loading ||
        confirming ||
        Boolean(workspaceCreation) ||
        (!error &&
          models.length > 0 &&
          (!findModel(model.value) || !thinkingValid() || !contextWindowValid())) ||
        !message ||
        !binding?.supportsExternal ||
        Boolean(binding.hasTarget || binding.isSaving) ||
        client !== options.getClient() ||
        !options.canRouteExternal() ||
        !available();
      const rows = active ? new Set(nativeScheduleModelRows(form)) : new Set<ModelRow>();
      for (const [row, appearance] of hiddenRows) {
        if (rows.has(row)) continue;
        restoreRow(row, appearance);
        hiddenRows.delete(row);
      }
      for (const row of rows) {
        if (!hiddenRows.has(row))
          hiddenRows.set(row, {
            hidden: row.hidden,
            display: row.style.getPropertyValue("display"),
            priority: row.style.getPropertyPriority("display"),
          });
        row.hidden = true;
        // Desktop's flex/grid classes override the user-agent [hidden] rule.
        row.style.setProperty("display", "none", "important");
      }
    }
    async function prepareWorkspace(chosen: NativeScheduleWorkspace, routeModel: string) {
      if (workspaceCreation) return;
      const attempt = {
        controller: new AbortController(),
        pending: true,
        error: "",
        thread: undefined as NativeScheduleWorkspaceThread | undefined,
      };
      workspaceCreation = attempt;
      update();
      try {
        const binding = readNativeScheduleForm(form);
        if (!binding) throw Error("Task binding unavailable");
        attempt.thread = await options.createWorkspaceThread(
          { workspace: chosen, model: routeModel, title: binding.title },
          attempt.controller.signal,
        );
        attempt.controller.signal.throwIfAborted();
        if (retired || !form.isConnected) throw Error("Task dialog closed");
        const current = readNativeScheduleForm(form);
        if (
          !current?.supportsExternal ||
          current.selection.model !== routeModel ||
          client !== options.getClient()
        )
          throw Error("Task configuration or connection changed. Reopen the dialog.");
        current.setTargetThread(attempt.thread.threadId, routeModel);
        const deadline = Date.now() + 5000;
        while (readNativeScheduleForm(form)?.targetThreadId !== attempt.thread.threadId) {
          attempt.controller.signal.throwIfAborted();
          if (Date.now() >= deadline)
            throw Error("The task's target chat was not confirmed. Reopen the dialog.");
          await new Promise<void>((resolve) => view.setTimeout(resolve, 25));
        }
        attempt.controller.signal.throwIfAborted();
        attempt.pending = false;
        update();
        // Continue this user submission once, after React commits the target.
        // Further saves/retries belong to the official form and reuse that chat.
        form.requestSubmit();
      } catch (cause) {
        let cleanupError = "";
        if (attempt.thread?.discard) {
          if (readNativeScheduleForm(form)?.targetThreadId === attempt.thread.threadId)
            attempt.thread.retain();
          else {
            try {
              await attempt.thread.discard();
            } catch (error) {
              cleanupError = ` ${text("会话清理失败：", "Chat cleanup failed:")} ${error instanceof Error ? error.message : String(error)}`;
            }
          }
        }
        attempt.error = `${cause instanceof Error ? cause.message : text("会话创建失败。", "Chat creation failed.")}${cleanupError} ${text("请先检查会话列表，勿重复创建。", "Check the chat list before creating another task.")}`;
      } finally {
        attempt.pending = false;
        if (!retired) update();
      }
    }
    const onSubmit = (event: Event) => {
      if (external() && selectedWorkspace) refreshWorkspaces();
      const reason = blockedReason();
      if (!reason) {
        if (external() && selectedWorkspace) {
          const binding = readNativeScheduleForm(form);
          const button = form.querySelector<HTMLButtonElement>('button[type="submit"]');
          if (!button || button.matches(":disabled") || binding?.isSaving) {
            event.preventDefault();
            event.stopImmediatePropagation();
            return;
          }
          if (!binding?.hasTarget && carrier) {
            event.preventDefault();
            event.stopImmediatePropagation();
            void prepareWorkspace(selectedWorkspace, carrier);
            return;
          }
          workspaceCreation?.thread?.retain();
        }
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      messageRow.hidden = (loading && models.length === 0) || confirming;
      status.textContent = reason;
      if (external() && readNativeScheduleForm(form)?.supportsExternal === false)
        root.scrollIntoView({ block: "center" });
    };
    function externalModeMessage(block: NativeScheduleExternalBlock | null | undefined) {
      switch (block) {
        case "new-chat":
          return text(
            "无法创建：外部 Harness 不能在「每次运行时都开启新聊天」下使用。请关闭该开关后再创建；若要每次新开对话，请把 Harness 改回 Codex。",
            "Cannot create this task: an external Harness cannot start a new chat on every run. Turn that off, or switch the Harness back to Codex.",
          );
        case "cloud":
          return text(
            "无法创建：外部 Harness 需要打开「在此电脑上运行」。",
            "Cannot create this task: turn on Run on this computer for an external Harness.",
          );
        case "team":
          return text(
            "无法创建：外部 Harness 只支持个人定时任务。",
            "Cannot create this task: external Harnesses only support personal tasks.",
          );
        case "goal":
          return text(
            "无法创建：外部 Harness 不支持 Goal。",
            "Cannot create this task: external Harnesses do not support Goals.",
          );
        case "trigger":
          return text(
            "无法创建：外部 Harness 不支持当前触发方式。",
            "Cannot create this task: external Harnesses do not support this trigger.",
          );
        default:
          return text(
            "外部 Harness 仅支持本地固定聊天：请启用“在此电脑上运行”，关闭“每次运行都开启新聊天”，并选择个人定时任务。",
            "External Harnesses require a personal local task in the same chat. Enable Run on this computer and disable Start each run in new chat.",
          );
      }
    }
    function holdSubmit(hold: boolean, reason: string) {
      const button = form.querySelector<HTMLButtonElement>('button[type="submit"]');
      if (!button || typeof button.disabled !== "boolean") return;
      if (hold) {
        button.disabled = true;
        button.title = reason;
        button.dataset.codexhostScheduleHeld = "true";
        return;
      }
      if (button.dataset.codexhostScheduleHeld !== "true") return;
      button.disabled = false;
      button.title = "";
      delete button.dataset.codexhostScheduleHeld;
    }
    // Guard before React's delegated handler; do not call its callback directly.
    form.addEventListener("submit", onSubmit, true);
    update();
    return {
      root,
      update,
      dispose() {
        retired = true;
        generation++;
        holdSubmit(false, "");
        if (form.isConnected) restore();
        cancelConfirmation();
        harness.close();
        model.close();
        thinking.close();
        contextWindow.close();
        workspace.close();
        if (
          form.isConnected &&
          workspaceCreation?.thread &&
          readNativeScheduleForm(form)?.targetThreadId === workspaceCreation.thread.threadId
        )
          workspaceCreation.thread.retain();
        workspaceCreation?.controller.abort();
        for (const [row, appearance] of hiddenRows) restoreRow(row, appearance);
        form.removeEventListener("submit", onSubmit, true);
        root.remove();
      },
    };
  }
  function scan() {
    frame = null;
    if (disposed) return;
    for (const [form, control] of mounted) {
      if (!form.isConnected || !control.root.isConnected) {
        control.dispose();
        mounted.delete(form);
      } else control.update();
    }
    for (const form of document.querySelectorAll<HTMLFormElement>('form[data-density="form"]')) {
      if (!mounted.has(form) && readNativeScheduleForm(form)) mounted.set(form, mount(form));
    }
  }
  const unsubscribeAvailability = options.subscribeAvailability(schedule);
  const observer = new MutationObserver(schedule);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener("change", schedule, true);
  document.addEventListener("click", schedule, true);
  view.addEventListener("codexhost:draft-prewarm-policy-changed", schedule);
  scan();
  return {
    refresh: schedule,
    dispose() {
      disposed = true;
      if (frame !== null) view.cancelAnimationFrame(frame);
      observer.disconnect();
      unsubscribeAvailability();
      document.removeEventListener("change", schedule, true);
      document.removeEventListener("click", schedule, true);
      view.removeEventListener("codexhost:draft-prewarm-policy-changed", schedule);
      for (const control of mounted.values()) control.dispose();
      mounted.clear();
    },
  };
}
