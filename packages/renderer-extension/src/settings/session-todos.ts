import {
  SESSION_TODO_LIMITS,
  type HostThreadId,
  type SessionTodoGroup,
  type SessionTodoThread,
  type SessionTodosRequest,
  type SessionTodosSnapshot,
} from "@codexhost/shared-contracts";
import { button, h } from "../console/dom.js";
import { EDITOR_SELECTOR } from "../renderer-composer-dom.js";
import { insertNativeTextAtSelection } from "../renderer-native-composer-controller.js";
import type { RendererSettingsPageDefinition } from "./core.js";
import type { RendererSettingsLocale } from "./localization.js";
import css from "./session-todos.css";

export interface RendererSessionTodosClient {
  requestSessionTodos(input: SessionTodosRequest): Promise<SessionTodosSnapshot>;
  subscribeSessionTodos(listener: () => void): () => void;
}

const messages = (locale: RendererSettingsLocale) =>
  locale === "zh-CN"
    ? {
        todos: "待办",
        sessions: "会话",
        overview: "待办总览",
        record: "记录待办",
        add: "添加待办",
        user: "需要你",
        agent: "Agent 可做",
        edit: "编辑",
        remove: "删除",
        done: "已完成",
        assign: "交给 Agent",
        title: "标题",
        note: "备注（可选）",
        item: "待办内容",
        addItem: "添加一项",
        save: "保存",
        cancel: "取消",
        empty: "暂无待办",
        composer: "当前输入框不可用",
        reference: "待办引用",
        removeGroup: "删除这组待办？",
      }
    : {
        todos: "Todos",
        sessions: "Sessions",
        overview: "Todo overview",
        record: "Record todos",
        add: "Add todos",
        user: "Needs you",
        agent: "Agent can do",
        edit: "Edit",
        remove: "Delete",
        done: "Completed",
        assign: "Hand to Agent",
        title: "Title",
        note: "Note (optional)",
        item: "Todo",
        addItem: "Add item",
        save: "Save",
        cancel: "Cancel",
        empty: "No todos",
        composer: "The current composer is unavailable",
        reference: "Todo reference",
        removeGroup: "Delete this todo group?",
      };
type Messages = ReturnType<typeof messages>;
const groupDone = (group: SessionTodoGroup) => group.items.every((item) => item.done);

function installStyle(document: Document): void {
  if (document.querySelector("style[data-codexhost-session-todos]")) return;
  const style = h(document, "style", { "data-codexhost-session-todos": "" }, css);
  document.head.append(style);
}

function toggle(
  document: Document,
  text: string,
  checked: boolean,
  change: (checked: boolean) => void,
) {
  const checkbox = h(document, "input", { type: "checkbox", "aria-label": text });
  checkbox.checked = checked;
  checkbox.addEventListener("change", () => change(checkbox.checked));
  return checkbox;
}

function alertText(alert: HTMLElement, error: unknown): void {
  alert.textContent = error instanceof Error ? error.message : String(error);
}

function showGroupForm(input: {
  body: HTMLElement;
  threadId: HostThreadId;
  group?: SessionTodoGroup;
  labels: Messages;
  save(request: SessionTodosRequest): Promise<void>;
  close(): void;
}): void {
  const { body, threadId, group, labels, save, close } = input;
  const document = body.ownerDocument;
  const form = h(document, "form", { className: "session-todos-form" });
  const title = h(document, "input", {
    required: "",
    maxlength: String(SESSION_TODO_LIMITS.title),
  });
  title.value = group?.title ?? "";
  const note = h(document, "input", { maxlength: String(SESSION_TODO_LIMITS.note) });
  note.value = group?.note ?? "";
  const items = h(document, "div", { className: "session-todos-form-items" });
  const alert = h(document, "div", { role: "alert" });
  const submit = h(document, "button", { type: "submit" }, labels.save);
  const rows = new Map<
    HTMLElement,
    { id?: string; text: HTMLInputElement; owner: HTMLSelectElement }
  >();
  const add = button(document, labels.addItem, () => addRow(undefined)?.focus(), "secondary");
  const syncRows = () => {
    add.disabled = rows.size >= SESSION_TODO_LIMITS.items;
    for (const row of rows.keys()) {
      const remove = row.querySelector("button");
      if (remove) remove.disabled = rows.size <= 1;
    }
  };
  function addRow(item: SessionTodoGroup["items"][number] | undefined) {
    if (rows.size >= SESSION_TODO_LIMITS.items) return undefined;
    const text = h(document, "input", {
      required: "",
      maxlength: String(SESSION_TODO_LIMITS.text),
      "aria-label": labels.item,
      placeholder: labels.item,
    });
    const owner = h(
      document,
      "select",
      { "aria-label": `${labels.user} / ${labels.agent}` },
      h(document, "option", { value: "user" }, labels.user),
      h(document, "option", { value: "agent" }, labels.agent),
    );
    text.value = item?.text ?? "";
    owner.value = item?.owner ?? "user";
    const row = h(document, "div", { className: "session-todos-form-row" });
    row.append(
      text,
      owner,
      button(
        document,
        labels.remove,
        () => {
          rows.delete(row);
          row.remove();
          syncRows();
        },
        "secondary",
      ),
    );
    rows.set(row, { ...(item ? { id: item.id } : {}), text, owner });
    items.append(row);
    syncRows();
    return text;
  }
  for (const item of group?.items ?? [undefined]) addRow(item);
  form.append(
    h(document, "label", {}, labels.title, title),
    h(document, "label", {}, labels.note, note),
    items,
    h(
      document,
      "div",
      { className: "session-todos-actions" },
      add,
      submit,
      button(document, labels.cancel, close, "secondary"),
    ),
    alert,
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    submit.disabled = true;
    const values = [...rows.values()].map((row) => ({
      ...(row.id ? { id: row.id } : {}),
      text: row.text.value,
      owner: row.owner.value === "agent" ? ("agent" as const) : ("user" as const),
    }));
    const fields = { threadId, title: title.value, note: note.value };
    const request: SessionTodosRequest = group
      ? { action: "edit", group: group.id, ...fields, items: values }
      : { action: "add", ...fields, items: values };
    void save(request)
      .catch((error: unknown) => alertText(alert, error))
      .finally(() => {
        submit.disabled = false;
      });
  });
  body.replaceChildren(form);
  title.focus();
}

function renderGroup(
  document: Document,
  group: SessionTodoGroup,
  labels: Messages,
  actions: {
    check(done: boolean, item?: string): void;
    edit?(): void;
    remove?(): void;
    assign?(item: SessionTodoGroup["items"][number]): void;
  },
): HTMLElement {
  const all = toggle(document, group.title, groupDone(group), (checked) => actions.check(checked));
  all.indeterminate = !all.checked && group.items.some((item) => item.done);
  const title = h(
    document,
    "label",
    { className: "session-todos-group-title" },
    all,
    h(document, "strong", {}, group.title),
  );
  const header = h(document, "div", { className: "session-todos-actions" }, title);
  if (actions.edit) header.append(button(document, labels.edit, actions.edit, "secondary"));
  if (actions.remove) header.append(button(document, labels.remove, actions.remove, "secondary"));
  const section = h(document, "section", { className: "session-todos-group" }, header);
  if (group.note) section.append(h(document, "p", { className: "session-todos-note" }, group.note));
  for (const item of group.items) {
    const check = toggle(document, item.text, item.done, (checked) =>
      actions.check(checked, item.id),
    );
    const label = h(
      document,
      "label",
      { className: "session-todos-item-text" },
      check,
      h(document, "span", {}, item.text),
    );
    const row = h(
      document,
      "div",
      { className: `session-todos-item${item.done ? " is-done" : ""}` },
      label,
      h(
        document,
        "span",
        { className: "session-todos-owner", "data-owner": item.owner },
        labels[item.owner],
      ),
    );
    if (!item.done && actions.assign) {
      const assign = actions.assign;
      row.append(button(document, labels.assign, () => assign(item), "secondary"));
    }
    section.append(row);
  }
  return section;
}

/** Attach the current Thread's checklist alongside its Composer. */
export function mountSessionTodoInspector(input: {
  composer: Element;
  threadId: HostThreadId;
  locale: RendererSettingsLocale;
  client: RendererSessionTodosClient;
  openOverview?(): void;
  isCurrent(): boolean;
}): () => void {
  const { composer, threadId, locale, client, openOverview, isCurrent } = input;
  const document = composer.ownerDocument;
  installStyle(document);
  const labels = messages(locale);
  const root = h(document, "details", {
    className: "session-todos-inspector",
    "aria-label": labels.todos,
  });
  root.hidden = true;
  const summary = h(document, "summary", {}, labels.todos);
  const body = h(document, "div", { className: "session-todos-inspector-body" });
  const alert = h(document, "div", { role: "alert" });
  root.append(summary, body, alert);
  composer.before(root);
  let current: SessionTodoThread | undefined;
  let generation = 0;
  let editing = false;
  let showCompleted = false;
  let disposed = false;

  const apply = (snapshot: SessionTodosSnapshot) => {
    current = snapshot.threads[0];
    root.hidden = !snapshot.enabled || !current;
    if (root.hidden) {
      editing = false;
      root.open = false;
      body.replaceChildren();
    } else if (!editing) render();
  };
  const refresh = () => {
    const request = ++generation;
    void client
      .requestSessionTodos({ action: "list", threadId })
      .then((snapshot) => {
        if (!disposed && request === generation) apply(snapshot);
      })
      .catch((error: unknown) => {
        if (!disposed && request === generation) alertText(alert, error);
      });
  };
  const mutate = async (request: SessionTodosRequest, closeEditor = false) => {
    alert.textContent = "";
    const snapshot = await client.requestSessionTodos(request);
    if (disposed) return;
    if (closeEditor) editing = false;
    apply(snapshot);
    refresh();
  };
  const render = () => {
    const groups = current?.groups ?? [];
    const pending = groups.filter((group) => !groupDone(group));
    const count = pending.reduce(
      (total, group) => total + group.items.filter((item) => !item.done).length,
      0,
    );
    summary.textContent = count ? `${labels.todos} · ${count}` : labels.todos;
    if (!root.open) return;
    const form = (group?: SessionTodoGroup) => {
      editing = true;
      showGroupForm({
        body,
        threadId,
        labels,
        ...(group ? { group } : {}),
        save: (request) => mutate(request, true),
        close: () => {
          editing = false;
          render();
        },
      });
    };
    const actions = h(
      document,
      "div",
      { className: "session-todos-actions" },
      button(document, labels.add, () => form(), "secondary"),
    );
    if (openOverview) actions.append(button(document, labels.overview, openOverview, "secondary"));
    const groupView = (group: SessionTodoGroup) =>
      renderGroup(document, group, labels, {
        check: (done, item) =>
          void mutate({
            action: "check",
            threadId,
            group: group.id,
            done,
            ...(item ? { item } : {}),
          }).catch((error: unknown) => {
            render();
            alertText(alert, error);
          }),
        edit: () => form(group),
        remove: () => {
          if (document.defaultView?.confirm(labels.removeGroup))
            void mutate({ action: "remove", threadId, group: group.id }).catch((error: unknown) =>
              alertText(alert, error),
            );
        },
        assign: (item) => {
          const editor = isCurrent() ? composer.querySelector<HTMLElement>(EDITOR_SELECTOR) : null;
          if (!editor) {
            alertText(alert, labels.composer);
            return;
          }
          const reference = `[${labels.reference}] ${item.text}`;
          const insert = (previous: string) =>
            `${previous && !/\s/u.test(previous) ? " " : ""}${reference} `;
          editor.focus();
          const inserted =
            insertNativeTextAtSelection(editor, insert) ||
            (typeof document.execCommand === "function" &&
              document.execCommand("insertText", false, insert(" ")));
          if (inserted) root.open = false;
          else alertText(alert, labels.composer);
        },
      });
    const completed = groups.filter(groupDone);
    body.replaceChildren(actions, ...pending.map(groupView));
    if (!groups.length)
      body.append(h(document, "p", { className: "session-todos-note" }, labels.empty));
    if (completed.length) {
      const fold = h(
        document,
        "details",
        {},
        h(document, "summary", {}, `${labels.done} · ${completed.length}`),
        ...completed.map(groupView),
      );
      fold.open = showCompleted;
      fold.addEventListener("toggle", () => {
        if (fold.isConnected) showCompleted = fold.open;
      });
      body.append(fold);
    }
  };
  root.addEventListener("toggle", () => {
    if (root.open && !editing) render();
  });
  const unsubscribe = client.subscribeSessionTodos(refresh);
  refresh();
  return () => {
    disposed = true;
    unsubscribe();
    root.remove();
  };
}

/** Mount the Host setting and an overview of open checklist items. */
export function createSessionTodosPage(input: {
  locale: RendererSettingsLocale;
  getClient(): RendererSessionTodosClient | null;
  openThread?(id: HostThreadId, signal: AbortSignal): Promise<void>;
}): RendererSettingsPageDefinition {
  const labels = messages(input.locale);
  return {
    id: "sessions",
    label: labels.sessions,
    icon: "dashboard",
    mount({ content, signal }) {
      const document = content.ownerDocument;
      installStyle(document);
      const client = input.getClient();
      const alert = h(document, "div", { role: "alert" });
      const overview = h(document, "section", { className: "session-todos-overview" });
      let current: SessionTodosSnapshot | undefined;
      let generation = 0;
      const setting = toggle(document, labels.record, false, (enabled) => {
        setting.disabled = true;
        if (!enabled) overview.hidden = true;
        void client
          ?.requestSessionTodos({ action: "setting", enabled })
          .then(refresh)
          .catch((error: unknown) => {
            if (current) apply(current);
            alertText(alert, error);
          });
      });
      setting.disabled = true;
      overview.hidden = true;
      content.append(
        h(document, "h1", { className: "settings-section-label" }, labels.sessions),
        h(document, "label", { className: "session-todos-setting" }, setting, labels.record),
        overview,
        alert,
      );
      const apply = (snapshot: SessionTodosSnapshot) => {
        current = snapshot;
        setting.checked = snapshot.enabled;
        setting.disabled = false;
        overview.hidden = !snapshot.enabled;
        if (!snapshot.enabled) {
          overview.replaceChildren();
          return;
        }
        const counts = { user: 0, agent: 0 };
        for (const thread of snapshot.threads)
          for (const group of thread.groups)
            for (const item of group.items) counts[item.owner] += 1;
        overview.replaceChildren(
          h(document, "h2", {}, labels.overview),
          h(
            document,
            "p",
            { className: "session-todos-counts" },
            h(document, "span", {}, `${labels.user} · ${counts.user}`),
            h(document, "span", {}, `${labels.agent} · ${counts.agent}`),
          ),
        );
        for (const thread of snapshot.threads) {
          const title = input.openThread
            ? button(
                document,
                thread.title,
                () =>
                  void input
                    .openThread?.(thread.threadId, signal)
                    .catch((error: unknown) => alertText(alert, error)),
                "secondary",
              )
            : h(document, "span", {}, thread.title);
          overview.append(
            h(
              document,
              "div",
              { className: "session-todos-thread" },
              h(document, "h3", {}, title),
              ...thread.groups.map((group) =>
                renderGroup(document, group, labels, {
                  check: (done, item) =>
                    void client
                      ?.requestSessionTodos({
                        action: "check",
                        threadId: thread.threadId,
                        group: group.id,
                        done,
                        ...(item ? { item } : {}),
                      })
                      .then(refresh)
                      .catch((error: unknown) => {
                        apply(snapshot);
                        alertText(alert, error);
                      }),
                }),
              ),
            ),
          );
        }
        if (!snapshot.threads.length)
          overview.append(h(document, "p", { className: "session-todos-note" }, labels.empty));
      };
      const refresh = () => {
        const request = ++generation;
        void client
          ?.requestSessionTodos({ action: "overview" })
          .then((snapshot) => {
            if (!signal.aborted && request === generation) apply(snapshot);
          })
          .catch((error: unknown) => {
            if (!signal.aborted && request === generation) alertText(alert, error);
          });
      };
      const unsubscribe = client?.subscribeSessionTodos(refresh);
      refresh();
      return unsubscribe;
    },
  };
}
