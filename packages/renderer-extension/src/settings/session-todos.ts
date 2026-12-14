import {
  SESSION_TODO_GROUP_LIMIT,
  SESSION_TODO_ITEM_LIMIT,
  type HostThreadId,
  type SessionTodoGroup,
  type SessionTodoRequest,
  type SessionTodoSnapshot,
} from "@codexplus/shared-contracts";

import type { RendererModelClient } from "../renderer-model-client.js";
import type { RendererSettingsPageDefinition } from "./core.js";
import { createRendererSettingsIcon } from "./icons.js";
import {
  createPreferenceGroup,
  createPreferenceItem,
  createPreferenceSwitch,
  preferenceId,
} from "./preference-ui.js";
import { sessionTodoMessages } from "./session-todo-messages.js";
import styles from "./session-todos.css";

/** Scope a checklist to the current composer's Thread and verify it again on handoff. */
export interface SessionTodoTarget {
  threadId: HostThreadId;
  anchor: HTMLElement;
  appendReference(text: string): boolean;
}

type Client = Pick<RendererModelClient, "requestSessionTodos" | "subscribeSessionTodos">;
type View = { action: "overview" } | { action: "list"; threadId: HostThreadId };

/** Desktop reminders, their cross-Thread overview, and their shared Host setting. */
export function createSessionTodoUi(options: {
  document: Document;
  locale: string;
  getClient(): Client | null;
  getTarget(): SessionTodoTarget | null;
  openThread?(id: HostThreadId, signal: AbortSignal): Promise<void>;
}) {
  const doc = options.document;
  const copy = sessionTodoMessages(options.locale);
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string) => {
    const node = doc.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const button = (label: string, action: () => void, className = "") => {
    const control = el("button", className, label);
    control.type = "button";
    control.addEventListener("click", action);
    return control;
  };
  const iconButton = (label: string, icon: "check" | "close", action: () => void) => {
    const control = button("", action, "session-todo-icon");
    control.title = label;
    control.setAttribute("aria-label", label);
    control.append(createRendererSettingsIcon(icon, 17));
    return control;
  };
  const style = el("style");
  style.textContent = styles;
  doc.head.append(style);

  const dialog = el("dialog", "session-todo-dialog");
  const heading = el("h2");
  heading.id = preferenceId("session-todos-title");
  const content = el("div", "session-todo-content");
  const status = el("p", "session-todo-status");
  status.setAttribute("role", "status");
  dialog.setAttribute("aria-labelledby", heading.id);
  dialog.append(el("header", "session-todo-header"), status, content);
  dialog.firstElementChild?.append(
    heading,
    iconButton(copy.close, "close", () => close()),
  );

  let view: View | null = null;
  let navigation: AbortController | undefined;
  let client: Client | null = null;
  let unsubscribe: (() => void) | undefined;
  let enabled: boolean | undefined;
  let candidate: HostThreadId | undefined;
  let disposed = false;
  let generation = 0;
  let refreshPending = false;
  let refreshNeeded = false;
  let eligibilityPending = false;
  let eligible = false;
  let editing = false;
  const settingListeners = new Set<() => void>();

  const inspector = iconButton(copy.todos, "check", () => {
    const target = options.getTarget();
    if (target?.threadId === candidate && enabled && eligible && target)
      open({ action: "list", threadId: target.threadId });
  });
  inspector.classList.add("session-todo-composer");
  const overview = iconButton(copy.overview, "check", () => open({ action: "overview" }));
  overview.classList.add("session-todo-rail");
  overview.hidden = true;
  inspector.hidden = true;

  /** Route UI requests through the same authenticated Desktop client as the task board. */
  async function request(input: SessionTodoRequest): Promise<SessionTodoSnapshot> {
    if (!client?.requestSessionTodos) throw new Error("Session todo RPC unavailable");
    return client.requestSessionTodos(input);
  }

  /** Close the current view and invalidate any reads still in flight. */
  function close() {
    navigation?.abort();
    navigation = undefined;
    view = null;
    generation++;
    editing = false;
    content.replaceChildren();
    dialog.close();
  }

  /** Refresh the entry points without disturbing an active edit. */
  function applyEnabled(value: boolean | undefined) {
    if (enabled === value) return;
    enabled = value;
    overview.hidden = value !== true;
    if (!value) {
      inspector.hidden = true;
      close();
    }
    for (const listener of settingListeners) listener();
    if (value) refreshTarget(true);
  }

  /** Keep the composer button beside the Agent icon, not inside its 30px box. */
  function placeInspector(anchor: HTMLElement) {
    const parent = anchor.parentElement;
    if (parent && anchor.hasAttribute("data-codexplus-agent-control")) {
      if (inspector.parentElement === parent && inspector.previousElementSibling === anchor) return;
      parent.insertBefore(inspector, anchor.nextSibling);
      return;
    }
    if (inspector.parentElement !== anchor) anchor.append(inspector);
  }

  /** Validate newly visible Threads before offering an inspector. */
  function refreshTarget(force = false) {
    const target = options.getTarget();
    if (target) placeInspector(target.anchor);
    if (!target) inspector.remove();
    if (candidate !== target?.threadId) {
      candidate = target?.threadId;
      eligible = false;
      eligibilityPending = false;
      inspector.hidden = true;
      if (view?.action === "list" && view.threadId !== candidate) close();
      force = true;
    }
    if (!enabled || !target || !force || eligibilityPending) return;
    const { threadId } = target;
    const currentClient = client;
    eligibilityPending = true;
    void request({ action: "list", threadId })
      .then((snapshot) => {
        if (disposed || client !== currentClient || candidate !== threadId) return;
        applyEnabled(snapshot.enabled);
        eligible = snapshot.threads.length > 0;
        inspector.hidden = !enabled || !eligible;
      })
      .catch(() => {
        if (client === currentClient && candidate === threadId) inspector.hidden = true;
      })
      .finally(() => {
        if (client === currentClient && candidate === threadId) eligibilityPending = false;
      });
  }

  /** Reconcile settings and open data when the Host commits a change. */
  function invalidate() {
    if (refreshPending) {
      refreshNeeded = true;
      return;
    }
    refreshPending = true;
    const currentClient = client;
    void request({ action: "status" })
      .then((snapshot) => {
        if (disposed || client !== currentClient) return;
        applyEnabled(snapshot.enabled);
        if (snapshot.enabled && view && !editing) {
          void load(view);
          if (view.action === "list") return;
        }
        refreshTarget(true);
      })
      .catch(() => {
        if (client === currentClient) applyEnabled(undefined);
      })
      .finally(() => {
        if (client !== currentClient) return;
        refreshPending = false;
        if (refreshNeeded) {
          refreshNeeded = false;
          invalidate();
        }
      });
  }

  /** Open the inspector or the compact overview in the same Desktop surface. */
  function open(next: View) {
    if (!enabled) return;
    view = next;
    editing = false;
    dialog.dataset.view = next.action;
    heading.textContent = next.action === "list" ? copy.todos : copy.overview;
    status.textContent = copy.loading;
    content.replaceChildren();
    if (!dialog.isConnected) doc.body.append(dialog);
    if (!dialog.open) dialog.showModal();
    void load(next);
  }

  /** Refresh from the Host without replacing a form the user is editing. */
  async function load(next: View) {
    const current = ++generation;
    try {
      const snapshot = await request(next);
      if (current !== generation || editing) return;
      applyEnabled(snapshot.enabled);
      if (next.action === "list" && next.threadId === candidate) {
        eligible = snapshot.threads.length > 0;
        inspector.hidden = !snapshot.enabled || !eligible;
      }
      if (snapshot.enabled) render(next, snapshot);
    } catch {
      if (current === generation) status.textContent = copy.error;
    }
  }

  /** Commit an inspector edit and show the resulting Host state. */
  async function save(input: SessionTodoRequest) {
    const currentView = view;
    if (!currentView || dialog.dataset.saving) return;
    dialog.dataset.saving = "true";
    try {
      const snapshot = await request(input);
      applyEnabled(snapshot.enabled);
      if (snapshot.enabled && view === currentView) {
        generation++;
        editing = false;
        render(currentView, snapshot);
      }
    } catch {
      if (view === currentView) {
        status.textContent = copy.error;
        if (!editing) void load(currentView);
      }
    } finally {
      delete dialog.dataset.saving;
    }
  }

  const complete = (group: SessionTodoGroup) => group.items.every((item) => item.done);
  const checkbox = (text: string, checked: boolean, handler: (checked: boolean) => void) => {
    const label = el("label", "session-todo-check");
    const toggle = el("input");
    toggle.type = "checkbox";
    toggle.checked = checked;
    toggle.addEventListener("change", () => handler(toggle.checked));
    label.append(toggle, el("span", "", text));
    return { label, toggle };
  };

  /** Render a group and use stable IDs for item and group actions. */
  function renderGroup(group: SessionTodoGroup, threadId: HostThreadId, inspectorView: boolean) {
    const section = el("section", "session-todo-group");
    const toolbar = el("div", "session-todo-group-title");
    const check = (done: boolean, item?: string) =>
      void save({
        action: "check",
        threadId,
        group: group.id,
        done,
        ...(item ? { item } : {}),
      });
    if (inspectorView) {
      const control = checkbox(group.title, complete(group), (done) => check(done));
      control.toggle.indeterminate = !complete(group) && group.items.some((item) => item.done);
      toolbar.append(
        control.label,
        button(copy.edit, () => edit(threadId, group)),
      );
    } else {
      toolbar.append(el("h4", "", group.title));
    }
    section.append(toolbar);
    if (group.note) section.append(el("p", "session-todo-note", group.note));
    const items = el("ul");
    for (const item of group.items) {
      if (!inspectorView && item.done) continue;
      const row = el("li", item.done ? "session-todo-item is-done" : "session-todo-item");
      row.append(
        inspectorView
          ? checkbox(item.text, item.done, (done) => check(done, item.id)).label
          : el("span", "session-todo-item-text", item.text),
      );
      row.append(el("span", `session-todo-owner is-${item.owner}`, copy[item.owner]));
      if (inspectorView && !item.done)
        row.append(
          button(copy.handoff, () => {
            const target = options.getTarget();
            if (target?.threadId !== threadId) return;
            dialog.close();
            const reference = `${copy.quote}\n> ${item.text.replace(/\n/g, "\n> ")}`;
            if (target.appendReference(reference)) close();
            else {
              dialog.showModal();
              status.textContent = copy.assignmentFailed;
            }
          }),
        );
      items.append(row);
    }
    section.append(items);
    return section;
  }

  /** Render the selected Thread or an overview grouped by Thread. */
  function render(next: View, snapshot: SessionTodoSnapshot) {
    const expanded = content.querySelector("details")?.open ?? false;
    status.textContent = "";
    content.replaceChildren();
    if (next.action === "list") {
      const thread = snapshot.threads[0];
      if (!thread) {
        close();
        return;
      }
      const add = button(copy.add, () => edit(thread.threadId), "session-todo-primary");
      add.disabled = thread.groups.length >= SESSION_TODO_GROUP_LIMIT;
      content.append(add);
      if (!thread.groups.length) content.append(el("p", "session-todo-note", copy.empty));
      const completed = el("details", "session-todo-completed");
      completed.open = expanded;
      completed.append(el("summary", "", copy.done));
      for (const group of thread.groups)
        (complete(group) ? completed : content).append(renderGroup(group, thread.threadId, true));
      if (completed.childElementCount > 1) content.append(completed);
      return;
    }
    const counts = { user: 0, agent: 0 };
    for (const thread of snapshot.threads)
      for (const group of thread.groups)
        for (const item of group.items) if (!item.done) counts[item.owner]++;
    const totals = el("div", "session-todo-totals");
    totals.append(
      ...(["user", "agent"] as const).map((owner) => {
        const total = el("div", `is-${owner}`);
        total.append(
          el("strong", "", new Intl.NumberFormat(options.locale).format(counts[owner])),
          el("span", "", copy[owner]),
        );
        return total;
      }),
    );
    content.append(totals);
    if (!snapshot.threads.length) content.append(el("p", "session-todo-note", copy.emptyOverview));
    for (const thread of snapshot.threads) {
      const block = el("section", "session-todo-thread");
      const head = el("div", "session-todo-group-title");
      head.append(el("h3", "", thread.title));
      if (options.openThread)
        head.append(
          button(copy.open, () => {
            navigation?.abort();
            const abort = new AbortController();
            navigation = abort;
            void options
              .openThread?.(thread.threadId, abort.signal)
              .then(() => {
                if (navigation === abort) close();
              })
              .catch(() => {
                if (navigation === abort) status.textContent = copy.error;
              });
          }),
        );
      block.append(
        head,
        ...thread.groups.map((group) => renderGroup(group, thread.threadId, false)),
      );
      content.append(block);
    }
  }

  /** Edit group text and item owners while preserving completion for existing items. */
  function edit(threadId: HostThreadId, group?: SessionTodoGroup) {
    editing = true;
    content.replaceChildren();
    status.textContent = "";
    const form = el("form", "session-todo-form");
    const field = (text: string, limit: number, value: string, required: boolean) => {
      const label = el("label", "", text);
      const input = el("input");
      input.maxLength = limit;
      input.required = required;
      input.value = value;
      label.append(input);
      return { label, input };
    };
    const title = field(copy.title, 120, group?.title ?? "", true);
    const note = field(copy.note, 120, group?.note ?? "", false);
    const rows = el("div", "session-todo-edit-items");
    const fields = new Map<
      HTMLElement,
      { id?: string; text: HTMLInputElement; owner: HTMLSelectElement }
    >();
    const addItem = button(copy.addItem, () => addRow());
    const addRow = (item?: SessionTodoGroup["items"][number]) => {
      if (fields.size >= SESSION_TODO_ITEM_LIMIT) return;
      const row = el("div", "session-todo-edit-item");
      const text = field(copy.item, 500, item?.text ?? "", true);
      const owner = el("select");
      for (const value of ["user", "agent"] as const) {
        const option = el("option", "", copy[value]);
        option.value = value;
        owner.append(option);
      }
      owner.value = item?.owner ?? "user";
      owner.setAttribute("aria-label", `${copy.user} / ${copy.agent}`);
      row.append(
        text.label,
        owner,
        button(copy.remove, () => {
          if (fields.size === 1) return;
          fields.delete(row);
          row.remove();
          addItem.disabled = false;
        }),
      );
      fields.set(row, { ...(item ? { id: item.id } : {}), text: text.input, owner });
      rows.append(row);
      addItem.disabled = fields.size >= SESSION_TODO_ITEM_LIMIT;
    };
    if (group) group.items.forEach(addRow);
    else addRow();
    const actions = el("div", "session-todo-form-actions");
    const submit = el("button", "session-todo-primary", copy.save);
    submit.type = "submit";
    actions.append(
      button(copy.cancel, () => {
        editing = false;
        if (view) void load(view);
      }),
      submit,
    );
    if (group)
      actions.prepend(
        button(
          copy.deleteGroup,
          () => {
            void save({ action: "delete", threadId, group: group.id });
          },
          "session-todo-delete",
        ),
      );
    form.append(title.label, note.label, rows, addItem, actions);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const items = [...fields.values()].map(({ id, text, owner }) => ({
        ...(id ? { id } : {}),
        text: text.value,
        owner: owner.value === "agent" ? ("agent" as const) : ("user" as const),
      }));
      if (!title.input.value.trim() || items.some((item) => !item.text.trim())) {
        status.textContent = copy.invalid;
        return;
      }
      const values = { threadId, title: title.input.value, note: note.input.value };
      if (group) {
        const kept = new Set(items.map((item) => item.id));
        const removeItems = group.items.filter((item) => !kept.has(item.id)).map((item) => item.id);
        void save({ ...values, action: "edit", group: group.id, items, removeItems });
      } else {
        void save({ ...values, action: "add", items });
      }
    });
    content.append(form);
    title.input.focus();
  }

  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  const settingsPage: RendererSettingsPageDefinition = {
    id: "session-todos",
    label: copy.settings,
    icon: "message-square",
    mount(context) {
      const { group, card } = createPreferenceGroup(doc, copy.todos);
      const id = preferenceId("record-todos");
      const { item, description } = createPreferenceItem(doc, {
        title: copy.record,
        description: copy.description,
        controlId: id,
      });
      const toggle = createPreferenceSwitch(doc, id, description.id);
      const error = el("p", "settings-page-description");
      error.setAttribute("role", "status");
      const sync = () => {
        toggle.checked = enabled === true;
        toggle.disabled = enabled === undefined;
      };
      toggle.addEventListener("change", () => {
        toggle.disabled = true;
        error.textContent = "";
        void request({ action: "setEnabled", enabled: toggle.checked })
          .then((snapshot) => {
            applyEnabled(snapshot.enabled);
          })
          .catch(() => {
            error.textContent = copy.error;
          })
          .finally(sync);
      });
      item.append(toggle);
      card.append(item);
      context.content.append(group, error);
      settingListeners.add(sync);
      sync();
      invalidate();
      return () => {
        settingListeners.delete(sync);
      };
    },
  };
  return {
    overview,
    settingsPage,
    refresh() {
      const next = options.getClient();
      if (next !== client) {
        unsubscribe?.();
        client = next;
        refreshPending = false;
        refreshNeeded = false;
        eligibilityPending = false;
        applyEnabled(undefined);
        unsubscribe = client?.subscribeSessionTodos?.(invalidate);
        if (client) invalidate();
      }
      refreshTarget();
    },
    dispose() {
      disposed = true;
      unsubscribe?.();
      close();
      dialog.remove();
      inspector.remove();
      overview.remove();
      style.remove();
    },
  };
}
