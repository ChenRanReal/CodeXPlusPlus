import {
  harnessPermissionModeIdSchema,
  hostThreadIdSchema,
  type HarnessInspectParams,
  type HarnessInspection,
  type HarnessPermissionMode,
  type HarnessPluginListResult,
  type HostScheduleDraft,
  type HostScheduleList,
  type HostScheduleTask,
} from "@codexhost/shared-contracts";

import { readNativeScheduleWorkspaces } from "@codexhost/desktop-control/renderer-bindings";

import { openRendererThread } from "../renderer-fork-control.js";

import type { RendererSettingsPageDefinition } from "./core.js";
import type { RendererSettingsMessages } from "./localization.js";
import { createHelpTooltip, createPreferenceGroup } from "./preference-ui.js";

export interface RendererHostSchedulesClient {
  listHostSchedules(): Promise<HostScheduleList>;
  saveHostSchedule(input: HostScheduleDraft): Promise<HostScheduleList>;
  deleteHostSchedule(id: string): Promise<HostScheduleList>;
  runHostSchedule(id: string): Promise<HostScheduleList>;
  listHarnessPlugins(): Promise<HarnessPluginListResult>;
  inspectHarness(input: HarnessInspectParams): Promise<HarnessInspection>;
}

export function createHostSchedulesSettingsPage(
  messages: RendererSettingsMessages,
  getClient: () => Partial<RendererHostSchedulesClient> | null,
): RendererSettingsPageDefinition {
  const zh = messages.locale === "zh-CN";
  const text = (chinese: string, english: string) => (zh ? chinese : english);
  return {
    id: "host-schedules",
    label: messages.pageLabels["host-schedules"],
    icon: "schedules",
    mount(context) {
      const document = context.content.ownerDocument;
      const heading = document.createElement("div");
      heading.className = "settings-section-label";
      const title = document.createElement("span");
      title.textContent = messages.pageLabels["host-schedules"];
      heading.append(
        title,
        createHelpTooltip(document, text("说明", "About"), [
          text(
            "到点会新建一条所选 Harness 的会话，并发送提示词。可以打开以前发起的会话。",
            "At the chosen time, a new Harness chat is created and the prompt is sent. Earlier chats can be opened.",
          ),
          text(
            "使用这台电脑的本地时间。错过的日期不会补跑。",
            "Uses this computer's local time. Missed days are not replayed.",
          ),
          text("Codex 或 Host 关闭时不会运行。", "Nothing runs while Codex or the Host is closed."),
          text("需要批准或回答时停在那条会话里。", "Approval and questions stay in that chat."),
        ]),
      );
      const description = document.createElement("p");
      description.className = "settings-page-description";
      description.textContent = text(
        "按每天、工作日、每周或自定义的星期，到点新建一条外部 Harness 会话。这和官方定时任务是分开的。",
        "On the chosen days, start a new external Harness chat. This is separate from Codex schedules.",
      );
      const status = document.createElement("p");
      status.className = "m-0 text-xs leading-[18px] text-settings-muted";
      status.setAttribute("role", "status");
      const { group, card } = createPreferenceGroup(document, text("任务", "Tasks"));
      const list = document.createElement("div");
      list.className = "flex flex-col";
      const formCard = createPreferenceGroup(document, text("编辑", "Edit")).card;
      const form = document.createElement("form");
      form.className = "flex flex-col gap-3 px-4 py-4";
      const name = field(document, text("名称", "Name"), "text");
      const prompt = document.createElement("textarea");
      prompt.required = true;
      prompt.rows = 5;
      prompt.maxLength = 20_000;
      prompt.placeholder = text("到点发送的提示词", "Prompt sent at the scheduled time");
      prompt.className =
        "min-h-24 w-full resize-y rounded-md border border-settings-border bg-settings-surface px-2 py-1.5 text-[13px] leading-5 text-settings-text outline-none focus:border-settings-focus";
      const harness = select(document, text("Harness", "Harness"));
      const model = select(document, text("模型", "Model"));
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
      const fillPermissionModes = (
        modes: readonly HarnessPermissionMode[],
        selected = "",
      ): void => {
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
          option.textContent =
            (zh ? mode.localizations?.["zh-CN"]?.label : undefined) ?? mode.label;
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
      const browse = action(document, text("浏览文件夹", "Browse"), false);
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
      const applyRepeat = (task: HostScheduleTask): void => {
        repeat.input.value = task.repeat;
        const first = task.weekdays[0];
        if (first) weeklyDay.value = String(first);
        for (const day of dayChecks)
          day.input.checked = task.weekdays.some((weekday) => String(weekday) === day.input.value);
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
      const actions = document.createElement("div");
      actions.className = "flex flex-wrap gap-2";
      const save = action(document, text("保存", "Save"), true);
      const reset = action(document, text("清空", "Clear"), false);
      actions.append(save, reset);
      form.append(
        name.row,
        labeled(document, text("提示词", "Prompt"), prompt),
        harness.row,
        model.row,
        permissionField,
        workspace.row,
        repeat.row,
        weeklyRow,
        customRow,
        labeled(document, text("时间", "Time"), clocks),
        enabledLabel,
        actions,
        folder,
      );
      formCard.append(form);
      card.append(list);
      context.content.append(
        heading,
        description,
        status,
        group,
        formCard.parentElement ?? formCard,
      );
      const client = schedulesClient(getClient());
      let editing: string | undefined;
      const show = (message: string, failure = false): void => {
        status.textContent = message;
        status.className = failure
          ? "m-0 text-xs leading-[18px] text-settings-danger"
          : "m-0 text-xs leading-[18px] text-settings-muted";
      };
      let configurationLoad = 0;
      const loadConfiguration = async (modelId = "", permissionModeId = ""): Promise<void> => {
        const load = ++configurationLoad;
        model.input.replaceChildren();
        fillPermissionModes([], permissionModeId);
        save.disabled = false;
        if (!client || !harness.input.value) return;
        save.disabled = true;
        const current = () => !context.signal.aborted && load === configurationLoad;
        try {
          const inspection = await client.inspectHarness({
            harnessId: harness.input.value as HarnessInspectParams["harnessId"],
            ...(workspace.input.value ? { cwd: workspace.input.value } : {}),
          });
          if (!current()) return;
          if (inspection.status !== "ready") {
            throw new Error(
              inspection.error?.message || text("模型不可用", "Models are unavailable"),
            );
          }
          for (const entry of inspection.catalog.models) {
            const option = document.createElement("option");
            option.value = entry.ref.id;
            option.textContent = entry.label;
            model.input.append(option);
          }
          for (const preferred of [modelId, inspection.catalog.defaultModel?.id]) {
            if (
              preferred &&
              [...model.input.options].some((option) => option.value === preferred)
            ) {
              model.input.value = preferred;
              break;
            }
          }
          fillPermissionModes(inspection.permissionModes?.modes ?? [], permissionModeId);
          show("");
        } catch (error) {
          if (current()) show(messageOf(error), true);
        } finally {
          if (current()) save.disabled = false;
        }
      };
      const render = (snapshot: HostScheduleList): void => {
        list.replaceChildren();
        if (snapshot.tasks.length === 0) {
          const empty = document.createElement("p");
          empty.className = "m-0 px-4 py-3 text-[13px] text-settings-muted";
          empty.textContent = text("还没有自动任务。", "No automatic tasks yet.");
          list.append(empty);
          return;
        }
        for (const task of snapshot.tasks) {
          list.append(
            taskRow(document, task, text, client, {
              edit() {
                editing = task.id;
                name.input.value = task.name;
                prompt.value = task.prompt;
                harness.input.value = task.harnessId;
                if (!customWorkspaces.includes(task.cwd)) customWorkspaces.push(task.cwd);
                fillWorkspaces(task.cwd);
                hour.value = String(task.hour);
                minute.value = String(task.minute);
                applyRepeat(task);
                enabled.checked = task.enabled;
                void loadConfiguration(task.modelId, task.permissionModeId);
              },
              changed(next) {
                render(next);
              },
              failed(error) {
                show(messageOf(error), true);
              },
            }),
          );
        }
      };
      const reload = (): void => {
        if (!client) return;
        void context.runLatest(() => client.listHostSchedules(), {
          success(snapshot) {
            if (!context.signal.aborted) render(snapshot);
          },
          failure(error) {
            if (!context.signal.aborted) show(messageOf(error), true);
          },
        });
      };
      harness.input.addEventListener("change", () => {
        void loadConfiguration();
      });
      workspace.input.addEventListener("pointerdown", () => fillWorkspaces(workspace.input.value));
      workspace.input.addEventListener("change", () => {
        void loadConfiguration(model.input.value);
      });
      browse.addEventListener("click", () => folder.click());
      folder.addEventListener("change", () => {
        const file = folder.files?.[0] as (File & { path?: string }) | undefined;
        const directory = file?.path
          ? pickedWorkspaceDirectory(file.path, file.webkitRelativePath)
          : null;
        folder.value = "";
        if (!directory) {
          show(
            text(
              "没能读取这个文件夹的路径。请改选一个里面有文件的文件夹。",
              "Could not read that folder. Choose a folder that contains a file.",
            ),
            true,
          );
          return;
        }
        if (!customWorkspaces.includes(directory)) customWorkspaces.push(directory);
        const changed = workspace.input.value !== directory;
        fillWorkspaces(directory);
        if (changed) void loadConfiguration(model.input.value);
      });
      const clearForm = (): void => {
        editing = undefined;
        form.reset();
        hour.value = "9";
        minute.value = "0";
        repeat.input.value = "daily";
        weeklyDay.value = "1";
        for (const day of dayChecks) day.input.checked = false;
        showRepeat();
        enabled.checked = true;
        fillWorkspaces("");
        configurationLoad++;
        model.input.replaceChildren();
        fillPermissionModes([]);
        save.disabled = false;
      };
      reset.addEventListener("click", clearForm);
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        if (!client) return;
        if (!workspace.input.value) {
          show(text("请选择工作区。", "Choose a workspace."), true);
          return;
        }
        if (save.disabled) return;
        if (permission.input.selectedOptions[0]?.disabled) {
          show(text("请选择可用的权限模式。", "Choose an available permission mode."), true);
          return;
        }
        const permissionModeId = permission.input.value
          ? harnessPermissionModeIdSchema.parse(permission.input.value)
          : undefined;
        const weekdays = chosenWeekdays();
        if (repeat.input.value === "custom" && weekdays.length === 0) {
          show(text("请至少选择一个星期。", "Choose at least one weekday."), true);
          return;
        }
        const input: HostScheduleDraft = {
          ...(editing ? { id: editing } : {}),
          name: name.input.value.trim(),
          prompt: prompt.value.trim(),
          harnessId: harness.input.value as HostScheduleDraft["harnessId"],
          modelId: model.input.value as HostScheduleDraft["modelId"],
          ...(permissionModeId ? { permissionModeId } : {}),
          cwd: workspace.input.value,
          hour: Number(hour.value),
          minute: Number(minute.value),
          repeat: repeat.input.value as HostScheduleDraft["repeat"],
          weekdays,
          enabled: enabled.checked,
        };
        void context.runLatest(() => client.saveHostSchedule(input), {
          success(snapshot) {
            if (context.signal.aborted) return;
            clearForm();
            show(text("已保存。", "Saved."));
            render(snapshot);
          },
          failure(error) {
            if (!context.signal.aborted) show(messageOf(error), true);
          },
        });
      });
      if (!client) {
        show(
          text("当前 Host 还不能管理自动任务。", "This Host cannot manage automatic tasks yet."),
          true,
        );
        return;
      }
      void client
        .listHarnessPlugins()
        .then((result) => {
          if (context.signal.aborted) return;
          for (const plugin of result.plugins) {
            if (plugin.kind === "usage") continue;
            const option = document.createElement("option");
            option.value = plugin.id;
            option.textContent = plugin.name;
            harness.input.append(option);
          }
          fillWorkspaces("");
          return loadConfiguration();
        })
        .catch((error: unknown) => show(messageOf(error), true));
      reload();
    },
  };
}

function schedulesClient(
  client: Partial<RendererHostSchedulesClient> | null,
): RendererHostSchedulesClient | null {
  if (
    !client?.listHostSchedules ||
    !client.saveHostSchedule ||
    !client.deleteHostSchedule ||
    !client.runHostSchedule ||
    !client.listHarnessPlugins ||
    !client.inspectHarness
  ) {
    return null;
  }
  return {
    listHostSchedules: () => client.listHostSchedules!(),
    saveHostSchedule: (input) => client.saveHostSchedule!(input),
    deleteHostSchedule: (id) => client.deleteHostSchedule!(id),
    runHostSchedule: (id) => client.runHostSchedule!(id),
    listHarnessPlugins: () => client.listHarnessPlugins!(),
    inspectHarness: (input) => client.inspectHarness!(input),
  };
}

function taskRow(
  document: Document,
  task: HostScheduleTask,
  text: (zh: string, en: string) => string,
  client: RendererHostSchedulesClient | null,
  handlers: {
    edit(): void;
    changed(list: HostScheduleList): void;
    failed(error: unknown): void;
  },
): HTMLElement {
  const row = document.createElement("div");
  row.className = "flex flex-col gap-2 border-t border-settings-divider px-4 py-3 first:border-t-0";
  const title = document.createElement("div");
  title.className = "text-[13px] leading-5 font-medium text-settings-text";
  const clock = `${String(task.hour).padStart(2, "0")}:${String(task.minute).padStart(2, "0")}`;
  const days = text("一,二,三,四,五,六,日", "Mon,Tue,Wed,Thu,Fri,Sat,Sun").split(",");
  const when =
    task.repeat === "weekdays"
      ? text("工作日", "Weekdays")
      : task.repeat === "weekly" || task.repeat === "custom"
        ? task.weekdays.map((day) => days[day - 1] ?? "").join(text("", " "))
        : text("每天", "Every day");
  title.textContent = `${task.enabled ? "" : text("已暂停 · ", "Paused · ")}${task.name} · ${when} ${clock}`;
  const detail = document.createElement("div");
  detail.className = "text-xs leading-[18px] text-settings-muted";
  const result = task.lastResult;
  detail.textContent = !result
    ? text("今天还没有运行。", "Has not run today.")
    : result.status === "started"
      ? text(
          `最近一次已发起新会话${result.threadId ? `（${result.threadId.slice(0, 8)}）` : ""}。`,
          `Last run started a chat${result.threadId ? ` (${result.threadId.slice(0, 8)})` : ""}.`,
        )
      : text(`失败：${result.error ?? ""}`, `Failed: ${result.error ?? ""}`);
  const buttons = document.createElement("div");
  buttons.className = "flex flex-wrap gap-2";
  const edit = action(document, text("编辑", "Edit"), false);
  const run = action(document, text("立即运行", "Run now"), false);
  const pause = action(
    document,
    task.enabled ? text("暂停", "Pause") : text("启用", "Enable"),
    false,
  );
  const remove = action(document, text("删除", "Delete"), false);
  edit.addEventListener("click", () => handlers.edit());
  const mutate = (operation: () => Promise<HostScheduleList>): void => {
    if (!client) return;
    void operation()
      .then(handlers.changed)
      .catch((error: unknown) => handlers.failed(error));
  };
  run.addEventListener("click", () => mutate(() => client!.runHostSchedule(task.id)));
  pause.addEventListener("click", () =>
    mutate(() =>
      client!.saveHostSchedule({
        id: task.id,
        name: task.name,
        prompt: task.prompt,
        harnessId: task.harnessId,
        modelId: task.modelId,
        ...(task.permissionModeId ? { permissionModeId: task.permissionModeId } : {}),
        cwd: task.cwd,
        hour: task.hour,
        minute: task.minute,
        repeat: task.repeat,
        weekdays: task.weekdays,
        enabled: !task.enabled,
      }),
    ),
  );
  remove.addEventListener("click", () => mutate(() => client!.deleteHostSchedule(task.id)));
  buttons.append(edit, run, pause, remove);
  row.append(title, detail, buttons);
  if (task.runs.length > 0) row.append(runHistory(document, task, text, handlers.failed));
  return row;
}

function runHistory(
  document: Document,
  task: HostScheduleTask,
  text: (zh: string, en: string) => string,
  failed: (error: unknown) => void,
): HTMLElement {
  const history = document.createElement("div");
  history.className = "flex flex-col gap-1";
  const label = document.createElement("div");
  label.className = "text-xs leading-[18px] text-settings-muted";
  label.textContent = text("历史对话", "Past chats");
  history.append(label);
  for (const run of task.runs) {
    const line = document.createElement("div");
    line.className = "flex items-center gap-2 text-xs leading-[18px] text-settings-muted";
    const when = new Date(run.at);
    const stamp = Number.isNaN(when.getTime())
      ? run.at
      : `${when.getMonth() + 1}/${when.getDate()} ${String(when.getHours()).padStart(2, "0")}:${String(when.getMinutes()).padStart(2, "0")}`;
    if (run.status === "started" && run.threadId) {
      const threadId = run.threadId;
      const open = action(document, text("打开", "Open"), false);
      open.addEventListener("click", () => {
        const parsed = hostThreadIdSchema.safeParse(threadId);
        if (!parsed.success) {
          failed(new Error(text("打不开这条会话。", "This chat cannot be opened.")));
          return;
        }
        void openRendererThread(parsed.data).catch((error: unknown) => failed(error));
      });
      line.append(open, document.createTextNode(stamp));
    } else {
      line.textContent = text(`${stamp} 未发起`, `${stamp} did not start`);
    }
    history.append(line);
  }
  return history;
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

function action(document: Document, label: string, primary: boolean): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = primary ? "submit" : "button";
  button.textContent = label;
  button.className = primary
    ? "rounded-lg bg-settings-focus px-3 py-1.5 text-[13px] text-white"
    : "rounded-lg px-3 py-1.5 text-[13px] text-settings-text ring-1 ring-settings-border";
  return button;
}

function messageOf(error: unknown): string {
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
