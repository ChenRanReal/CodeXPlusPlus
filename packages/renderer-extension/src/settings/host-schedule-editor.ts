import {
  HOST_SCHEDULE_MAX_RETRIES,
  harnessContextWindowOptionIdSchema,
  harnessPermissionModeIdSchema,
  harnessThinkingOptionIdSchema,
  type HarnessModelCatalog,
  type HarnessPermissionMode,
  type HostScheduleDraft,
  type HostScheduleList,
  type HostScheduleTask,
} from "@codexhost/shared-contracts";
import { readNativeScheduleWorkspaces } from "@codexhost/desktop-control/renderer-bindings";

import { createRendererAgentIcon, rendererAgentLabel } from "../renderer-agent-icon.js";
import { contextWindowOptionsForModel, thinkingOptionsForModel } from "../renderer-model-picker.js";
import { createSchedulePicker, schedulePickerStyles } from "../renderer-native-schedule-picker.js";
import type { RendererConnectionAgentSnapshot } from "./connections-page.js";
import { preferenceId } from "./preference-ui.js";
import type { RendererHostSchedulesClient } from "./host-schedules-page.js";

export type HostScheduleText = (zh: string, en: string) => string;

/** Shows a task editor on demand and resolves its Model and Permission Mode for the selected workspace. */
export function createHostScheduleEditor(options: {
  document: Document;
  text: HostScheduleText;
  zh: boolean;
  client: Pick<RendererHostSchedulesClient, "inspectHarness">;
  onSave(input: HostScheduleDraft): Promise<HostScheduleList>;
  onSaved(snapshot: HostScheduleList): void;
}) {
  const { document, text, zh } = options;
  const dialog = document.createElement("dialog");
  dialog.className = "settings-account-dialog";
  dialog.style.width = "min(560px, calc(100% - 32px))";
  const heading = document.createElement("h2");
  heading.id = preferenceId("host-schedule-editor");
  dialog.setAttribute("aria-labelledby", heading.id);
  const form = document.createElement("form");
  form.className = "flex flex-col gap-4";
  const name = field(document, text("名称", "Name"), "text");
  name.input.autofocus = true;
  name.input.maxLength = 80;
  const prompt = document.createElement("textarea");
  prompt.required = true;
  prompt.rows = 5;
  prompt.maxLength = 20_000;
  prompt.placeholder = text("到点发送的提示词", "Prompt sent at the scheduled time");
  prompt.className =
    "min-h-24 w-full resize-y rounded-md border border-settings-border bg-settings-surface px-2 py-1.5 text-[13px] leading-5 text-settings-text outline-none focus:border-settings-focus";
  const harnessHost = document.createElement("div");
  const harnessShadow = harnessHost.attachShadow({ mode: "open" });
  const harnessStyle = document.createElement("style");
  harnessStyle.textContent =
    schedulePickerStyles +
    `
    :host { --muted: var(--settings-muted); --text: var(--settings-text); --focus: var(--settings-focus);
      --hover: var(--settings-hover); --surface: var(--settings-surface); --border: var(--settings-border); }
    .trigger { width:100%; max-width:none; border:1px solid var(--border); background:var(--surface);
      border-radius:6px; color:var(--text); text-align:left; font-size:13px; }
    .trigger .label { flex:1; }
    .trigger:disabled { opacity:.6; }
  `;
  const harness = createSchedulePicker(document, {
    label: "Harness",
    listLabel: text("可用 Harness", "Available Harnesses"),
    onChange(value) {
      selectedHarness = value;
      modelId = "";
      thinkingOptionId = "";
      contextWindowOptionId = "";
      permissionModeId = "";
      syncHarnesses();
    },
  });
  harnessShadow.append(harnessStyle, harness.root);
  const harnessRow = document.createElement("div");
  harnessRow.className = "flex min-w-0 flex-col gap-1 text-[12px] text-settings-muted";
  harnessRow.append(document.createTextNode("Harness"), harnessHost);
  const model = select(document, text("模型", "Model"));
  const thinking = select(document, text("思考强度", "Thinking"));
  thinking.input.required = false;
  const defaultThinking = document.createElement("option");
  defaultThinking.value = "";
  defaultThinking.textContent = text("使用 Harness 默认值", "Use Harness default");
  const fillThinkingOptions = (selected = ""): void => {
    const options =
      thinkingSelectable && catalog && modelId
        ? thinkingOptionsForModel(catalog, {
            id: modelId as HostScheduleDraft["modelId"],
          })
        : [];
    const defaultOption = catalog?.defaultThinkingOptionId
      ? options.find((option) => option.id === catalog?.defaultThinkingOptionId)
      : undefined;
    defaultThinking.textContent = defaultOption
      ? text(
          `使用 Harness 默认值（${defaultOption.label}）`,
          `Use Harness default (${defaultOption.label})`,
        )
      : text("使用 Harness 默认值", "Use Harness default");
    thinking.input.replaceChildren(defaultThinking);
    if (selected && !options.some((option) => option.id === selected)) {
      const unavailable = document.createElement("option");
      unavailable.value = selected;
      unavailable.textContent = text(`不可用（${selected}）`, `Unavailable (${selected})`);
      unavailable.disabled = true;
      thinking.input.append(unavailable);
    }
    for (const option of options) {
      const element = document.createElement("option");
      element.value = option.id;
      element.textContent = option.label;
      thinking.input.append(element);
    }
    thinking.input.value = selected;
    thinking.input.disabled = options.length === 0 && !selected;
  };
  const contextWindow = select(document, text("上下文长度", "Context window"));
  contextWindow.input.required = false;
  const defaultContextWindow = document.createElement("option");
  defaultContextWindow.value = "";
  defaultContextWindow.textContent = text("使用 Harness 默认值", "Use Harness default");
  const fillContextWindowOptions = (selected = ""): void => {
    const options =
      contextWindowSelectable && catalog && modelId
        ? contextWindowOptionsForModel(catalog, {
            id: modelId as HostScheduleDraft["modelId"],
          })
        : [];
    const defaultOption = catalog?.defaultContextWindowOptionId
      ? options.find((option) => option.id === catalog?.defaultContextWindowOptionId)
      : undefined;
    defaultContextWindow.textContent = defaultOption
      ? text(
          `使用 Harness 默认值（${defaultOption.label}）`,
          `Use Harness default (${defaultOption.label})`,
        )
      : text("使用 Harness 默认值", "Use Harness default");
    contextWindow.input.replaceChildren(defaultContextWindow);
    if (selected && !options.some((option) => option.id === selected)) {
      const unavailable = document.createElement("option");
      unavailable.value = selected;
      unavailable.textContent = text(`不可用（${selected}）`, `Unavailable (${selected})`);
      unavailable.disabled = true;
      contextWindow.input.append(unavailable);
    }
    for (const option of options) {
      const element = document.createElement("option");
      element.value = option.id;
      element.textContent = option.label;
      contextWindow.input.append(element);
    }
    contextWindow.input.value = selected;
    contextWindow.input.disabled = options.length === 0 && !selected;
  };
  const permission = select(document, text("权限模式", "Permission mode"));
  permission.input.required = false;
  const permissionDescription = document.createElement("span");
  permissionDescription.id = "host-schedule-permission-description";
  permissionDescription.className = "text-xs text-settings-muted";
  permission.input.setAttribute("aria-describedby", permissionDescription.id);
  const permissionField = document.createElement("div");
  permissionField.className = "flex flex-col gap-1";
  permissionField.append(permission.row, permissionDescription);
  const defaultPermission = document.createElement("option");
  defaultPermission.value = "";
  defaultPermission.textContent = text("使用 Harness 默认值", "Use Harness default");
  let permissionModes: readonly HarnessPermissionMode[] = [];
  const showPermissionDescription = (): void => {
    const selected = permissionModes.find((mode) => mode.id === permission.input.value);
    permissionDescription.textContent =
      (zh ? selected?.localizations?.["zh-CN"]?.description : undefined) ??
      selected?.description ??
      (selected?.dangerous
        ? text("此权限模式可允许有风险的操作。", "This mode can allow risky actions.")
        : "");
    permissionDescription.hidden = !permissionDescription.textContent;
  };
  const fillPermissionModes = (modes: readonly HarnessPermissionMode[], selected = ""): void => {
    permissionModes = modes;
    permission.input.replaceChildren(defaultPermission);
    if (selected && !modes.some((mode) => mode.id === selected)) {
      const unavailable = document.createElement("option");
      unavailable.value = selected;
      unavailable.textContent = text(`不可用（${selected}）`, `Unavailable (${selected})`);
      unavailable.disabled = true;
      permission.input.append(unavailable);
    }
    for (const mode of modes) {
      const option = document.createElement("option");
      option.value = mode.id;
      option.textContent = (zh ? mode.localizations?.["zh-CN"]?.label : undefined) ?? mode.label;
      permission.input.append(option);
    }
    permission.input.value = selected;
    permission.input.disabled = modes.length === 0 && !selected;
    showPermissionDescription();
  };
  fillPermissionModes([]);
  permission.input.addEventListener("change", showPermissionDescription);
  const workspace = select(document, text("工作区", "Workspace"));
  workspace.input.classList.add("min-w-0", "flex-1");
  const browse = hostScheduleButton(document, text("浏览文件夹", "Browse"));
  browse.classList.add("shrink-0");
  const workspaceControls = document.createElement("div");
  workspaceControls.className = "flex gap-2";
  workspaceControls.append(workspace.input, browse);
  workspace.row.append(workspaceControls);
  const folder = document.createElement("input");
  folder.type = "file";
  folder.multiple = true;
  folder.hidden = true;
  folder.setAttribute("webkitdirectory", "");
  const hour = clockSelect(document, 24, 9);
  const minute = clockSelect(document, 60, 0);
  const clocks = document.createElement("div");
  clocks.className = "flex gap-2";
  clocks.append(hour, minute);
  const repeat = select(document, text("重复", "Repeat"));
  for (const [value, label] of [
    ["daily", text("每天", "Every day")],
    ["weekdays", text("工作日", "Weekdays")],
    ["weekly", text("每周", "Weekly")],
    ["custom", text("自定义", "Custom")],
  ] as const) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    repeat.input.append(option);
  }
  const dayNames = zh
    ? ["一", "二", "三", "四", "五", "六", "日"]
    : ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const weeklyDay = document.createElement("select");
  weeklyDay.className = repeat.input.className;
  const dayChecks = dayNames.map((label, index) => {
    const option = document.createElement("option");
    option.value = String(index + 1);
    option.textContent = label;
    weeklyDay.append(option);
    const box = document.createElement("label");
    box.className = "flex items-center gap-1 text-[13px] text-settings-text";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.value = String(index + 1);
    box.append(input, document.createTextNode(label));
    return { input, box };
  });
  const customDays = document.createElement("div");
  customDays.className = "flex flex-wrap gap-3";
  for (const day of dayChecks) customDays.append(day.box);
  const weeklyRow = labeled(document, text("星期", "Weekday"), weeklyDay);
  const customRow = labeled(document, text("星期", "Weekdays"), customDays);
  const showRepeat = (): void => {
    weeklyRow.hidden = repeat.input.value !== "weekly";
    customRow.hidden = repeat.input.value !== "custom";
  };
  const chosenWeekdays = (): HostScheduleDraft["weekdays"] => {
    const values =
      repeat.input.value === "weekdays"
        ? [1, 2, 3, 4, 5]
        : repeat.input.value === "weekly"
          ? [Number(weeklyDay.value)]
          : repeat.input.value === "custom"
            ? dayChecks.filter((day) => day.input.checked).map((day) => Number(day.input.value))
            : [];
    return values.filter(
      (day): day is HostScheduleDraft["weekdays"][number] => day >= 1 && day <= 7,
    );
  };
  const applyRepeat = (task?: HostScheduleTask): void => {
    repeat.input.value = task?.repeat ?? "daily";
    weeklyDay.value = String(task?.weekdays[0] ?? 1);
    for (const day of dayChecks)
      day.input.checked = Boolean(
        task?.weekdays.some((weekday) => String(weekday) === day.input.value),
      );
    showRepeat();
  };
  repeat.input.addEventListener("change", showRepeat);
  showRepeat();
  const customWorkspaces: string[] = [];
  const fillWorkspaces = (selected: string): void => {
    const entries: { cwd: string; label: string }[] = [];
    const seen = new Set<string>();
    const add = (cwd: string, label: string): void => {
      if (!cwd || seen.has(cwd)) return;
      seen.add(cwd);
      entries.push({ cwd, label });
    };
    for (const item of readNativeScheduleWorkspaces(document)) {
      add(item.cwd, `${item.label} · ${item.cwd}`);
    }
    for (const cwd of customWorkspaces) add(cwd, cwd);
    if (selected) add(selected, selected);
    const next = selected && seen.has(selected) ? selected : "";
    const signature = `${next}\n${entries.map((entry) => `${entry.cwd}\0${entry.label}`).join("\n")}`;
    if (workspace.input.dataset.workspaces === signature) return;
    workspace.input.replaceChildren();
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = text("选择工作区", "Choose a workspace");
    workspace.input.append(placeholder);
    for (const entry of entries) {
      const option = document.createElement("option");
      option.value = entry.cwd;
      option.textContent = entry.label;
      workspace.input.append(option);
    }
    workspace.input.value = next;
    workspace.input.dataset.workspaces = signature;
  };
  const enabledLabel = document.createElement("label");
  enabledLabel.className = "flex items-center gap-2 text-[13px] text-settings-text";
  const enabled = document.createElement("input");
  enabled.type = "checkbox";
  enabled.checked = true;
  enabledLabel.append(enabled, document.createTextNode(text("启用", "Enabled")));

  const retries = field(document, text("自动重试上限", "Automatic retry limit"), "number");
  retries.input.min = "0";
  retries.input.max = String(HOST_SCHEDULE_MAX_RETRIES);
  retries.input.step = "1";
  const retryHelp = document.createElement("span");
  retryHelp.id = preferenceId("host-schedule-retry-help");
  retryHelp.className = "text-xs text-settings-muted";
  retryHelp.textContent = text(
    "每 5 分钟检查一次。0 表示只检查。确认失败或中断后，重试会开启新对话并重新执行整个任务。",
    "Checks every 5 minutes. Set 0 to check only. After a confirmed failure or interruption, a retry runs the entire task in a new chat.",
  );
  retries.input.setAttribute("aria-describedby", retryHelp.id);
  const retryField = document.createElement("div");
  retryField.className = "flex flex-col gap-1";
  retryField.append(retries.row, retryHelp);

  const status = document.createElement("div");
  status.className = "text-xs text-settings-danger";
  status.setAttribute("role", "status");
  status.hidden = true;
  const showError = (message: string) => {
    status.textContent = message;
    status.hidden = !message;
  };

  const save = hostScheduleButton(document, text("保存", "Save"), true);
  save.type = "submit";
  const cancel = hostScheduleButton(document, text("取消", "Cancel"));
  const actions = document.createElement("div");
  actions.className = "flex flex-wrap justify-end gap-2";
  actions.append(cancel, save);
  const config = document.createElement("div");
  config.className = "grid grid-cols-2 gap-3";
  config.append(harnessRow, model.row);
  const executionOptions = document.createElement("div");
  executionOptions.className = "grid grid-cols-2 items-start gap-3";
  executionOptions.append(thinking.row, contextWindow.row);
  const timing = document.createElement("div");
  timing.className = "grid grid-cols-2 gap-3";
  timing.append(repeat.row, labeled(document, text("时间", "Time"), clocks));
  hour.setAttribute("aria-label", text("小时", "Hour"));
  minute.setAttribute("aria-label", text("分钟", "Minute"));
  form.append(
    name.row,
    labeled(document, text("提示词", "Prompt"), prompt),
    workspace.row,
    config,
    executionOptions,
    permissionField,
    timing,
    weeklyRow,
    customRow,
    retryField,
    enabledLabel,
    status,
    actions,
    folder,
  );
  dialog.append(heading, form);

  let agents: readonly RendererConnectionAgentSnapshot[] = [];
  let checkingAvailability = true;
  let editing: HostScheduleTask | undefined;
  let selectedHarness = "";
  let configuredHarness: string | undefined;
  let modelId = "";
  let thinkingOptionId = "";
  let contextWindowOptionId = "";
  let permissionModeId = "";
  let catalog: HarnessModelCatalog | undefined;
  let thinkingSelectable = false;
  let contextWindowSelectable = false;
  let configurationLoad = 0;
  let saving = false;
  let configReady = false;
  fillThinkingOptions();
  fillContextWindowOptions();

  function syncHarnesses() {
    const available = agents.filter((agent) => agent.availability === "ready");
    harness.setItems(
      available.map(({ agent, plugin }) => ({
        value: agent,
        label: rendererAgentLabel(agent, plugin),
        icon: createRendererAgentIcon(agent, 18, document, plugin),
      })),
    );
    harness.value = selectedHarness;
    const selected = available.find(({ agent }) => agent === selectedHarness);
    const previous = agents.find(({ agent }) => agent === selectedHarness);
    harness.setPlaceholder(
      selectedHarness && !selected
        ? text(
            `不可用：${rendererAgentLabel(selectedHarness, previous?.plugin)}`,
            `Unavailable: ${rendererAgentLabel(selectedHarness, previous?.plugin)}`,
          )
        : checkingAvailability && !available.length
          ? text("正在检查…", "Checking…")
          : available.length
            ? text("选择 Harness", "Choose a Harness")
            : text("没有可用的 Harness", "No Harnesses available"),
    );
    harness.disabled = !available.length;
    const next = selected?.agent ?? "";
    if (configuredHarness === next) return;
    configuredHarness = next;
    void loadConfiguration();
  }

  async function loadConfiguration() {
    const load = ++configurationLoad;
    const harnessId = configuredHarness;
    configReady = false;
    save.disabled = true;
    model.input.disabled = true;
    const placeholder = document.createElement("option");
    placeholder.textContent = harnessId
      ? text("正在加载…", "Loading…")
      : text("请先选择 Harness", "Choose a Harness first");
    model.input.replaceChildren(placeholder);
    catalog = undefined;
    thinkingSelectable = false;
    contextWindowSelectable = false;
    fillThinkingOptions(thinkingOptionId);
    fillContextWindowOptions(contextWindowOptionId);
    fillPermissionModes([], permissionModeId);
    showError("");
    if (!harnessId) return;
    const current = () => dialog.open && load === configurationLoad;
    try {
      const inspection = await options.client.inspectHarness({
        harnessId: harnessId as HostScheduleDraft["harnessId"],
        ...(workspace.input.value ? { cwd: workspace.input.value } : {}),
      });
      if (!current()) return;
      if (inspection.status !== "ready" || !inspection.catalog.models.length) {
        throw new Error(
          (inspection.status !== "ready" && inspection.error?.message) ||
            text("模型不可用", "Models are unavailable"),
        );
      }
      catalog = inspection.catalog;
      thinkingSelectable = inspection.capabilities.configuration.selectThinkingOption;
      contextWindowSelectable = inspection.capabilities.configuration.selectContextWindow === true;
      model.input.replaceChildren();
      for (const entry of inspection.catalog.models) {
        const option = document.createElement("option");
        option.value = entry.ref.id;
        option.textContent = entry.label;
        model.input.append(option);
      }
      for (const preferred of [modelId, inspection.catalog.defaultModel?.id]) {
        if (preferred && [...model.input.options].some((option) => option.value === preferred)) {
          model.input.value = preferred;
          break;
        }
      }
      modelId = model.input.value;
      fillThinkingOptions(thinkingOptionId);
      fillContextWindowOptions(contextWindowOptionId);
      fillPermissionModes(inspection.permissionModes?.modes ?? [], permissionModeId);
      configReady = true;
      model.input.disabled = false;
      save.disabled = saving;
    } catch (error) {
      if (!current()) return;
      placeholder.textContent = text("不可用", "Unavailable");
      showError(hostScheduleError(error));
    }
  }

  const workspaceChanged = () => {
    permissionModeId = "";
    void loadConfiguration();
  };
  model.input.addEventListener("change", () => {
    modelId = model.input.value;
    const supported =
      thinkingSelectable && catalog && modelId
        ? thinkingOptionsForModel(catalog, {
            id: modelId as HostScheduleDraft["modelId"],
          })
        : [];
    if (thinkingOptionId && !supported.some((option) => option.id === thinkingOptionId)) {
      thinkingOptionId = "";
    }
    fillThinkingOptions(thinkingOptionId);
    const supportedContext =
      contextWindowSelectable && catalog && modelId
        ? contextWindowOptionsForModel(catalog, {
            id: modelId as HostScheduleDraft["modelId"],
          })
        : [];
    if (
      contextWindowOptionId &&
      !supportedContext.some((option) => option.id === contextWindowOptionId)
    ) {
      contextWindowOptionId = "";
    }
    fillContextWindowOptions(contextWindowOptionId);
  });
  thinking.input.addEventListener("change", () => {
    thinkingOptionId = thinking.input.value;
  });
  contextWindow.input.addEventListener("change", () => {
    contextWindowOptionId = contextWindow.input.value;
  });
  permission.input.addEventListener("change", () => {
    permissionModeId = permission.input.value;
  });
  workspace.input.addEventListener("pointerdown", () => fillWorkspaces(workspace.input.value));
  workspace.input.addEventListener("change", workspaceChanged);
  browse.addEventListener("click", () => folder.click());
  folder.addEventListener("change", () => {
    const file = folder.files?.[0] as (File & { path?: string }) | undefined;
    const directory = file?.path
      ? pickedWorkspaceDirectory(file.path, file.webkitRelativePath)
      : null;
    folder.value = "";
    if (!directory) {
      showError(
        text(
          "无法读取该文件夹。请选一个包含文件的文件夹。",
          "Could not read that folder. Choose a folder that contains a file.",
        ),
      );
      return;
    }
    if (!customWorkspaces.includes(directory)) customWorkspaces.push(directory);
    const changed = workspace.input.value !== directory;
    fillWorkspaces(directory);
    if (changed) workspaceChanged();
  });

  cancel.addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", (event) => {
    if (saving) event.preventDefault();
  });
  dialog.addEventListener("close", () => {
    harness.close();
    configurationLoad++;
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (saving || !configReady || !configuredHarness) return;
    if (thinking.input.selectedOptions[0]?.disabled) {
      showError(text("请选择可用的思考强度。", "Choose an available thinking level."));
      thinking.input.focus();
      return;
    }
    if (contextWindow.input.selectedOptions[0]?.disabled) {
      showError(text("请选择可用的上下文长度。", "Choose an available context window."));
      contextWindow.input.focus();
      return;
    }
    if (permission.input.selectedOptions[0]?.disabled) {
      showError(text("请选择可用的权限模式。", "Choose an available permission mode."));
      permission.input.focus();
      return;
    }
    const weekdays = chosenWeekdays();
    if (repeat.input.value === "custom" && weekdays.length === 0) {
      showError(text("至少选择一个星期。", "Choose at least one weekday."));
      dayChecks[0]?.input.focus();
      return;
    }
    const thinkingOption = thinkingOptionId
      ? harnessThinkingOptionIdSchema.parse(thinkingOptionId)
      : undefined;
    const contextWindowOption = contextWindowOptionId
      ? harnessContextWindowOptionIdSchema.parse(contextWindowOptionId)
      : undefined;
    const mode = permissionModeId
      ? harnessPermissionModeIdSchema.parse(permissionModeId)
      : undefined;
    const input: HostScheduleDraft = {
      ...(editing ? { id: editing.id } : {}),
      name: name.input.value.trim(),
      prompt: prompt.value.trim(),
      harnessId: configuredHarness as HostScheduleDraft["harnessId"],
      modelId: model.input.value as HostScheduleDraft["modelId"],
      ...(thinkingOption ? { thinkingOptionId: thinkingOption } : {}),
      ...(contextWindowOption ? { contextWindowOptionId: contextWindowOption } : {}),
      ...(mode ? { permissionModeId: mode } : {}),
      cwd: workspace.input.value,
      hour: Number(hour.value),
      minute: Number(minute.value),
      repeat: repeat.input.value as HostScheduleDraft["repeat"],
      weekdays,
      enabled: enabled.checked,
      maxRetries: retries.input.valueAsNumber,
    };
    saving = save.disabled = cancel.disabled = true;
    showError("");
    void options
      .onSave(input)
      .then(
        (snapshot) => {
          dialog.close();
          options.onSaved(snapshot);
        },
        (error: unknown) => showError(hostScheduleError(error)),
      )
      .finally(() => {
        saving = cancel.disabled = false;
        save.disabled = !configReady;
      });
  });

  return {
    dialog,
    open(task?: HostScheduleTask) {
      if (dialog.open) return;
      editing = task;
      heading.textContent = task ? text("编辑任务", "Edit task") : text("新增任务", "New task");
      name.input.value = task?.name ?? "";
      prompt.value = task?.prompt ?? "";
      selectedHarness = task?.harnessId ?? "";
      modelId = task?.modelId ?? "";
      thinkingOptionId = task?.thinkingOptionId ?? "";
      contextWindowOptionId = task?.contextWindowOptionId ?? "";
      permissionModeId = task?.permissionModeId ?? "";
      fillWorkspaces(task?.cwd ?? "");
      hour.value = String(task?.hour ?? 9);
      minute.value = String(task?.minute ?? 0);
      applyRepeat(task);
      enabled.checked = task?.enabled ?? true;
      retries.input.value = String(task?.maxRetries ?? 0);
      configuredHarness = undefined;
      dialog.showModal();
      syncHarnesses();
    },
    setAgents(snapshot: readonly RendererConnectionAgentSnapshot[], checking: boolean) {
      agents = snapshot;
      checkingAvailability = checking;
      if (dialog.open) syncHarnesses();
    },
    dispose() {
      harness.close();
      if (dialog.open) dialog.close();
    },
  };
}

export function hostScheduleButton(
  document: Document,
  label: string,
  primary = false,
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  const base =
    "cursor-pointer rounded-md border px-3 py-1.5 text-[13px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-settings-focus disabled:cursor-default disabled:opacity-50";
  button.className = primary
    ? `${base} border-transparent bg-settings-primary text-settings-primary-text`
    : `${base} border-settings-border bg-settings-surface text-settings-text hover:bg-settings-hover`;
  return button;
}

/** The chosen folder from a directory file input. `relativePath` starts with that folder's name. */
export function pickedWorkspaceDirectory(
  absolutePath: string,
  relativePath: string,
): string | null {
  const relative = relativePath.replaceAll("\\", "/").replace(/^\/+/u, "");
  const slash = relative.indexOf("/");
  const inside = slash < 0 ? "" : relative.slice(slash + 1);
  const absolute = absolutePath.replaceAll("\\", "/");
  const directory = inside
    ? absolute.endsWith(`/${inside}`)
      ? absolute.slice(0, -(inside.length + 1))
      : null
    : absolute.slice(0, Math.max(absolute.lastIndexOf("/"), 0));
  if (!directory || !/^(?:\/|[A-Za-z]:\/|\/\/)/u.test(directory)) return null;
  return absolutePath.includes("\\") ? directory.replaceAll("/", "\\") : directory;
}

function clockSelect(document: Document, count: number, selected: number): HTMLSelectElement {
  const input = document.createElement("select");
  input.className =
    "h-8 min-w-0 flex-1 rounded-md border border-settings-border bg-settings-surface px-2 text-[13px] text-settings-text outline-none focus:border-settings-focus";
  for (let value = 0; value < count; value += 1) {
    const option = document.createElement("option");
    option.value = String(value);
    option.textContent = String(value).padStart(2, "0");
    input.append(option);
  }
  input.value = String(selected);
  return input;
}

function field(
  document: Document,
  label: string,
  type: string,
): { row: HTMLElement; input: HTMLInputElement } {
  const input = document.createElement("input");
  input.type = type;
  input.required = true;
  input.className =
    "h-8 w-full rounded-md border border-settings-border bg-settings-surface px-2 text-[13px] text-settings-text outline-none focus:border-settings-focus";
  return { row: labeled(document, label, input), input };
}

function select(document: Document, label: string): { row: HTMLElement; input: HTMLSelectElement } {
  const input = document.createElement("select");
  input.required = true;
  input.className =
    "h-8 w-full rounded-md border border-settings-border bg-settings-surface px-2 text-[13px] text-settings-text outline-none focus:border-settings-focus";
  return { row: labeled(document, label, input), input };
}

function labeled(document: Document, label: string, control: HTMLElement): HTMLElement {
  const row = document.createElement("label");
  row.className = "flex flex-col gap-1 text-[12px] text-settings-muted";
  row.append(document.createTextNode(label), control);
  return row;
}

export function hostScheduleError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const cause = error instanceof Error ? error.cause : undefined;
  const detail =
    cause instanceof Error
      ? cause.message
      : cause &&
          typeof cause === "object" &&
          "message" in cause &&
          typeof cause.message === "string"
        ? cause.message
        : "";
  return detail && detail !== message ? `${message}（${detail}）` : message;
}
