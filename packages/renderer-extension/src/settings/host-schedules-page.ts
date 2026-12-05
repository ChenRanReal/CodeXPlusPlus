import {
  hostThreadIdSchema,
  type HarnessInspectParams,
  type HarnessInspection,
  type HarnessPluginDescriptor,
  type HostThreadId,
  type HostScheduleDraft,
  type HostScheduleList,
  type HostScheduleResult,
  type HostScheduleTask,
} from "@codexhost/shared-contracts";

import { createRendererAgentIcon, rendererAgentLabel } from "../renderer-agent-icon.js";

import type { RendererConnectionDiagnostics } from "./connections-page.js";
import type { RendererSettingsPageDefinition } from "./core.js";
import {
  createHostScheduleEditor,
  hostScheduleButton,
  hostScheduleError,
  type HostScheduleText,
} from "./host-schedule-editor.js";
import type { RendererSettingsMessages } from "./localization.js";
import { createHelpTooltip, createPreferenceGroup } from "./preference-ui.js";

export interface RendererHostSchedulesClient {
  listHostSchedules(): Promise<HostScheduleList>;
  saveHostSchedule(input: HostScheduleDraft): Promise<HostScheduleList>;
  deleteHostSchedule(id: string): Promise<HostScheduleList>;
  runHostSchedule(id: string): Promise<HostScheduleList>;
  inspectHarness(input: HarnessInspectParams): Promise<HarnessInspection>;
}

/** Opens a local scheduled chat using the settings owner's Desktop navigation. */
export type RendererHostScheduleThreadOpener = (
  threadId: HostThreadId,
  signal: AbortSignal,
) => Promise<void>;

export function createHostSchedulesSettingsPage(
  messages: RendererSettingsMessages,
  getClient: () => Partial<RendererHostSchedulesClient> | null,
  getDiagnostics: () => RendererConnectionDiagnostics | null,
  openHostScheduleThread: RendererHostScheduleThreadOpener | null = null,
): RendererSettingsPageDefinition {
  const zh = messages.locale === "zh-CN";
  const text: HostScheduleText = (chinese, english) => (zh ? chinese : english);
  return {
    id: "host-schedules",
    label: messages.pageLabels["host-schedules"],
    icon: "schedules",
    mount(context) {
      const document = context.content.ownerDocument;
      const { group, header, card } = createPreferenceGroup(
        document,
        messages.pageLabels["host-schedules"],
      );
      const toolbar = document.createElement("div");
      toolbar.className = "ml-auto";
      const add = hostScheduleButton(document, text("新增任务", "New task"), true);
      add.disabled = true;
      toolbar.append(add);
      header.append(
        createHelpTooltip(document, text("关于", "About"), [
          text(
            "到点时在本机打开所选 Harness 的新会话。历史会话保存在任务下方。",
            "At the chosen time, a new local chat opens in the selected Harness. Past chats are listed under the task.",
          ),
          text(
            "按本机时间执行。Codex 或 Host 关闭期间不运行，错过的日期不会补跑。",
            "Runs on local time while Codex and the Host are open. Missed days are not replayed.",
          ),
        ]),
        toolbar,
      );
      const status = document.createElement("p");
      status.setAttribute("role", "status");
      status.hidden = true;
      const list = document.createElement("div");
      card.append(list);
      group.insertBefore(status, card);
      context.content.append(group);
      const show = (message: string, failure = false): void => {
        status.textContent = message;
        status.hidden = !message;
        status.className = failure
          ? "mb-2 text-xs text-settings-danger"
          : "mb-2 text-xs text-settings-muted";
      };

      const client = schedulesClient(getClient());
      if (!client) {
        add.disabled = true;
        show(
          text("当前 Host 无法管理自动任务。", "This Host cannot manage automatic tasks."),
          true,
        );
        return;
      }
      const diagnostics = getDiagnostics();
      let active = true;
      const taskMarks = new Map<HTMLElement, { id: string; plugin?: HarnessPluginDescriptor }>();

      const editor = createHostScheduleEditor({
        document,
        text,
        zh,
        client,
        onSave: (input) => client.saveHostSchedule(input),
        onSaved(snapshot) {
          if (!active) return;
          render(snapshot);
          show(text("已保存。", "Saved."));
          add.focus();
        },
      });
      context.content.append(editor.dialog);
      add.addEventListener("click", () => {
        editor.open();
        refreshHarnesses();
      });

      let refreshing = false;
      function syncHarnesses() {
        const host = diagnostics?.snapshot().hosts.find(({ hostId }) => hostId === "local");
        const agents = (host?.agents ?? []).filter(({ plugin }) => plugin?.kind !== "usage");
        editor.setAgents(
          agents,
          refreshing || agents.some(({ availability }) => availability === "checking"),
        );
        for (const [mark, current] of taskMarks) {
          const plugin = agents.find(({ agent }) => agent === current.id)?.plugin;
          if (mark.childElementCount && current.plugin === plugin) continue;
          taskMarks.set(mark, { id: current.id, ...(plugin ? { plugin } : {}) });
          renderHarnessMark(mark, current.id, plugin);
        }
      }
      function refreshHarnesses() {
        if (refreshing || !diagnostics) return;
        const host = diagnostics.snapshot().hosts.find(({ hostId }) => hostId === "local");
        if (host?.agents.some(({ availability }) => availability === "ready")) return;
        refreshing = true;
        syncHarnesses();
        void diagnostics
          .refresh("local")
          .catch(() => undefined)
          .finally(() => {
            refreshing = false;
            if (active) syncHarnesses();
          });
      }

      let lastRendered = "";
      const render = (snapshot: HostScheduleList) => {
        const signature = JSON.stringify(snapshot);
        if (signature === lastRendered) return;
        lastRendered = signature;
        const expanded = new Set(
          [...list.querySelectorAll<HTMLDetailsElement>("details[open]")].map(
            (detail) => detail.dataset.taskId,
          ),
        );
        list.replaceChildren();
        taskMarks.clear();
        if (!snapshot.tasks.length) {
          const empty = document.createElement("p");
          empty.className = "m-0 px-4 py-6 text-center text-[13px] text-settings-muted";
          empty.textContent = text("还没有自动任务。", "No automatic tasks yet.");
          list.append(empty);
        }
        for (const task of snapshot.tasks) {
          const mark = document.createElement("span");
          mark.className = "inline-flex min-w-0 items-center gap-1.5";
          taskMarks.set(mark, { id: task.harnessId });
          list.append(
            taskRow(document, task, mark, expanded.has(task.id), text, client, {
              edit() {
                editor.open(task);
                refreshHarnesses();
              },
              async openThread(threadId) {
                if (!openHostScheduleThread) {
                  throw new Error(
                    text("当前界面无法打开对话。", "Chat navigation is unavailable here."),
                  );
                }
                await openHostScheduleThread(threadId, context.signal);
              },
              changed(next) {
                if (active) render(next);
              },
              failed(error) {
                if (active) show(hostScheduleError(error), true);
              },
            }),
          );
        }
        syncHarnesses();
      };
      const unsubscribe = diagnostics?.subscribe(syncHarnesses);
      syncHarnesses();
      show(text("正在加载任务…", "Loading tasks…"));
      void context.runLatest(() => client.listHostSchedules(), {
        success(snapshot) {
          if (!active) return;
          add.disabled = false;
          show("");
          render(snapshot);
        },
        failure(error) {
          if (!active) return;
          add.disabled = false;
          show(hostScheduleError(error), true);
        },
      });
      const refresh = document.defaultView?.setInterval(() => {
        void context.runLatest(() => client.listHostSchedules(), {
          success(snapshot) {
            if (active) render(snapshot);
          },
          failure() {},
        });
      }, 30_000);
      return () => {
        active = false;
        if (refresh !== undefined) document.defaultView?.clearInterval(refresh);
        unsubscribe?.();
        editor.dispose();
      };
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
    !client.inspectHarness
  )
    return null;
  return client as RendererHostSchedulesClient;
}

function renderHarnessMark(mark: HTMLElement, id: string, plugin?: HarnessPluginDescriptor) {
  const label = mark.ownerDocument.createElement("span");
  label.className = "truncate";
  label.textContent = rendererAgentLabel(id, plugin);
  mark.replaceChildren(createRendererAgentIcon(id, 14, mark.ownerDocument, plugin), label);
}

function taskRow(
  document: Document,
  task: HostScheduleTask,
  mark: HTMLElement,
  expanded: boolean,
  text: HostScheduleText,
  client: RendererHostSchedulesClient,
  handlers: {
    edit(): void;
    openThread(threadId: HostThreadId): Promise<void>;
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
  title.textContent = task.name;
  const meta = document.createElement("div");
  meta.className = "flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-settings-muted";
  const schedule = document.createElement("span");
  schedule.textContent =
    `· ${when} ${clock}` + (task.enabled ? "" : text(" · 已暂停", " · Paused"));
  meta.append(mark, schedule);
  const detail = document.createElement("div");
  detail.className = "text-xs leading-[18px] text-settings-muted";
  const result = task.lastResult;
  detail.textContent = result
    ? runResultText(result, text)
    : text("还没有运行记录。", "No runs yet.");
  const buttons = document.createElement("div");
  buttons.className = "flex flex-wrap gap-2";
  const edit = hostScheduleButton(document, text("编辑", "Edit"));
  const run = hostScheduleButton(document, text("立即运行", "Run now"));
  const pause = hostScheduleButton(
    document,
    task.enabled ? text("暂停", "Pause") : text("启用", "Enable"),
  );
  const remove = hostScheduleButton(document, text("删除", "Delete"));
  edit.addEventListener("click", () => handlers.edit());
  const mutate = (operation: () => Promise<HostScheduleList>): void => {
    void operation()
      .then(handlers.changed)
      .catch((error: unknown) => handlers.failed(error));
  };
  run.addEventListener("click", () => mutate(() => client.runHostSchedule(task.id)));
  pause.addEventListener("click", () =>
    mutate(() =>
      client.saveHostSchedule({
        id: task.id,
        name: task.name,
        prompt: task.prompt,
        harnessId: task.harnessId,
        modelId: task.modelId,
        ...(task.thinkingOptionId ? { thinkingOptionId: task.thinkingOptionId } : {}),
        ...(task.contextWindowOptionId
          ? { contextWindowOptionId: task.contextWindowOptionId }
          : {}),
        ...(task.permissionModeId ? { permissionModeId: task.permissionModeId } : {}),
        cwd: task.cwd,
        hour: task.hour,
        minute: task.minute,
        repeat: task.repeat,
        weekdays: task.weekdays,
        enabled: !task.enabled,
        ...(task.maxRetries !== undefined ? { maxRetries: task.maxRetries } : {}),
      }),
    ),
  );
  remove.addEventListener("click", () => mutate(() => client.deleteHostSchedule(task.id)));
  buttons.append(edit, run, pause, remove);
  const content = document.createElement("div");
  content.className = "flex min-w-0 flex-col gap-1";
  content.append(title, meta, detail);
  const top = document.createElement("div");
  top.className = "flex flex-wrap items-start justify-between gap-3";
  top.append(content, buttons);
  row.append(top);
  if (task.runs.length > 0)
    row.append(runHistory(document, task, expanded, text, handlers.openThread));
  return row;
}

function runHistory(
  document: Document,
  task: HostScheduleTask,
  expanded: boolean,
  text: HostScheduleText,
  openThread: (threadId: HostThreadId) => Promise<void>,
): HTMLElement {
  const history = document.createElement("details");
  history.dataset.taskId = task.id;
  history.open = expanded;
  history.className = "text-xs leading-[18px] text-settings-muted";
  const label = document.createElement("summary");
  label.className = "w-fit cursor-pointer";
  label.textContent = `${text("历史对话", "Past chats")} (${task.runs.length})`;
  const entries = document.createElement("div");
  entries.className = "mt-2 flex flex-col gap-1";
  history.append(label, entries);
  for (const run of task.runs) {
    const line = document.createElement("div");
    line.className = "flex flex-wrap items-center gap-2 text-xs leading-[18px] text-settings-muted";
    const when = new Date(run.at);
    const stamp = Number.isNaN(when.getTime())
      ? run.at
      : `${when.getMonth() + 1}/${when.getDate()} ${String(when.getHours()).padStart(2, "0")}:${String(when.getMinutes()).padStart(2, "0")}`;
    const description = document.createTextNode(`${stamp} · ${runResultText(run, text)}`);
    if (run.threadId) {
      const threadId = hostThreadIdSchema.safeParse(run.threadId);
      const openLabel = text("打开", "Open");
      const open = hostScheduleButton(document, openLabel);
      const errorMessage = document.createElement("span");
      errorMessage.className = "basis-full text-settings-danger";
      errorMessage.hidden = true;
      errorMessage.setAttribute("role", "alert");
      open.addEventListener("click", () => {
        if (!threadId.success) {
          errorMessage.textContent = text("打不开这条会话。", "This chat cannot be opened.");
          errorMessage.hidden = false;
          return;
        }
        open.disabled = true;
        open.textContent = text("正在打开…", "Opening…");
        errorMessage.hidden = true;
        void openThread(threadId.data)
          .catch((error: unknown) => {
            errorMessage.textContent = hostScheduleError(error);
            errorMessage.hidden = false;
          })
          .finally(() => {
            open.disabled = false;
            open.textContent = openLabel;
          });
      });
      line.append(open, description, errorMessage);
    } else {
      line.append(description);
    }
    entries.append(line);
  }
  return history;
}

/** Localizes the verified result and retry number using the schedule page's existing language. */
function runResultText(run: HostScheduleResult, text: HostScheduleText): string {
  const status = {
    started: run.checkAt
      ? text("已启动，待检查", "Started, awaiting check")
      : text("已启动", "Started"),
    succeeded: text("已完成", "Completed"),
    failed: text("失败", "Failed"),
    interrupted: text("已中断", "Interrupted"),
    unknown: text("结果未知", "Result unknown"),
  }[run.status];
  const retry = run.retry ? text(`第 ${run.retry} 次重试`, `Retry ${run.retry}`) : "";
  return [status, retry, run.error].filter(Boolean).join(" · ");
}
