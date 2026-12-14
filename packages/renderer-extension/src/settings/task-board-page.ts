import {
  taskBoardAgentCatalogSchema,
  type HarnessPluginDescriptor,
  type HostThreadId,
  hostThreadIdSchema,
  taskBoardSnapshotSchema,
  type HarnessPermissionMode,
  type TaskBoardAgent,
  type TaskBoardRequest,
  type TaskBoardSnapshot,
} from "@codexplus/shared-contracts";

import { createRendererAgentIcon, rendererAgentLabel } from "../renderer-agent-icon.js";
import { createRendererSettingsIcon, type RendererSettingsIconName } from "./icons.js";
import { attachRendererSettingsRailPage, type RendererSettingsRailPage } from "./rail-page.js";
import {
  formatTaskDateTime,
  formatTaskRelativeTime,
  projectBasename,
  taskBoardMessages,
} from "./task-board-messages.js";
import { installTaskBoardRailStatus } from "./task-board-rail-status.js";
import {
  placeTaskBoardWindow,
  readTaskBoardWindowBounds,
  TASK_BOARD_WINDOW_BOUNDS_KEY,
  TASK_BOARD_WINDOW_NAME,
  taskBoardWindowBoundsFrom,
  taskBoardWindowFeatures,
} from "./task-board-window.js";
import taskBoardCss from "./task-board.css";

type Card = TaskBoardSnapshot["cards"][number];
type BoardState = "pending" | "running" | "review" | "done";
type SortMode = "updated" | "created";

function permissionOptionLabel(permission: HarnessPermissionMode, locale: string): string {
  const language = locale.split("-")[0] ?? locale;
  return (
    permission.localizations?.[locale]?.label ??
    permission.localizations?.[language]?.label ??
    permission.label
  );
}

const RAIL_ICON_COLOR =
  "var(--color-text-secondary-ghost, light-dark(rgba(26, 28, 31, 0.55), rgba(255, 255, 255, 0.55)))";
const RAIL_ICON_HOVER_COLOR =
  "var(--color-text-secondary-ghost-hover, light-dark(#1a1c1f, #f2f3f5))";
const RAIL_ICON_HOVER_BACKGROUND =
  "var(--color-background-secondary-ghost-hover, light-dark(rgba(26, 28, 31, 0.06), rgba(255, 255, 255, 0.1)))";

function createRequestId(win: Window): string {
  if (typeof win.crypto?.randomUUID === "function") {
    return win.crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  win.crypto?.getRandomValues?.(bytes);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const BOARD_STATES: readonly BoardState[] = ["pending", "running", "review", "done"];

function stateIconName(state: Card["state"]): RendererSettingsIconName {
  switch (state) {
    case "pending":
      return "circle";
    case "running":
      return "loader";
    case "review":
      return "circle-dot";
    case "done":
      return "check";
    case "cancelled":
      return "unavailable";
  }
}

function stageIconName(status: string): RendererSettingsIconName {
  switch (status) {
    case "running":
      return "loader";
    case "completed":
      return "check";
    case "awaitingApproval":
    case "needsInput":
      return "circle-dot";
    case "failed":
    case "rejected":
      return "alert";
    case "cancelled":
    case "skipped":
      return "unavailable";
    default:
      return "circle";
  }
}

function stagePillModifier(status: string): string {
  switch (status) {
    case "running":
      return "tb-pill--running";
    case "completed":
      return "tb-pill--done";
    case "awaitingApproval":
    case "needsInput":
      return "tb-pill--warning";
    case "failed":
    case "rejected":
      return "tb-pill--danger";
    default:
      return "";
  }
}

function statePillModifier(state: Card["state"]): string {
  switch (state) {
    case "running":
      return "tb-pill--running";
    case "review":
      return "tb-pill--review";
    case "done":
      return "tb-pill--done";
    default:
      return "";
  }
}

/** A rail destination with a dedicated Kanban task board and the native rail's placement lifecycle. */
export function createTaskBoardPage(
  doc: Document,
  locale: string,
  request: (request: TaskBoardRequest) => Promise<unknown>,
  openThread: (threadId: HostThreadId, signal: AbortSignal) => void | Promise<void>,
  beforeOpen: () => void,
  getAgentPlugin?: (harnessId: string) => HarnessPluginDescriptor | undefined,
  presentation: "rail" | "window" = "rail",
) {
  const copy = taskBoardMessages(locale);
  const rendererWindow = doc.defaultView;
  if (!rendererWindow) throw new Error("Task board requires a renderer window");
  const win = rendererWindow;

  const el = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string,
  ): HTMLElementTagNameMap[K] => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  // Rail trigger button matching native Codex rail buttons and trigger.ts.
  const button = doc.createElement("button");
  button.type = "button";
  button.title = copy.title;
  button.setAttribute("aria-label", copy.title);
  button.setAttribute("data-codexplus-task-board-trigger", "");
  button.style.position = "relative";
  button.style.display = "inline-flex";
  button.style.alignItems = "center";
  button.style.justifyContent = "center";
  button.style.width = "36px";
  button.style.height = "36px";
  button.style.padding = "0";
  button.style.border = "0";
  button.style.borderRadius = "12.5px";
  button.style.setProperty("corner-shape", "superellipse(1.5)");
  button.style.background = "transparent";
  button.style.color = RAIL_ICON_COLOR;
  button.style.cursor = "pointer";
  button.style.flex = "0 0 auto";
  button.style.marginInline = "auto";
  button.style.outlineOffset = "2px";
  button.append(createRendererSettingsIcon("kanban", 20));

  let buttonHovered = false;
  const renderTriggerEmphasis = () => {
    const emphasized = Boolean(controller) || buttonHovered;
    button.style.background = emphasized ? RAIL_ICON_HOVER_BACKGROUND : "transparent";
    button.style.color = emphasized ? RAIL_ICON_HOVER_COLOR : RAIL_ICON_COLOR;
    if (button.dataset.codexplusNavLayout === "sidebar" && !emphasized) {
      const sample = button.ownerDocument.querySelector<HTMLElement>("[data-sidebar-destination]");
      const color = sample ? button.ownerDocument.defaultView?.getComputedStyle(sample).color : "";
      if (color) button.style.color = color;
    }
  };
  const onButtonEnter = () => {
    buttonHovered = true;
    renderTriggerEmphasis();
  };
  const onButtonLeave = () => {
    buttonHovered = false;
    renderTriggerEmphasis();
  };
  button.addEventListener("pointerenter", onButtonEnter);
  button.addEventListener("pointerleave", onButtonLeave);

  // Shadow host & root page surface.
  const host = doc.createElement("div");
  host.setAttribute("data-codexplus-task-board-shell", "v1");
  host.lang = copy.locale;
  host.style.colorScheme = "inherit";
  const shadow = host.attachShadow({ mode: "open" });
  const style = el("style", undefined, taskBoardCss);
  const page = el("section", "tb-page");
  page.setAttribute("aria-label", copy.title);
  page.hidden = true;
  shadow.append(style, page);
  doc.body.append(host);

  // Header controls.
  const header = el("header", "tb-header");
  const headerLeft = el("div", "tb-header__left");
  const headerRight = el("div", "tb-header__right");

  const titleGroup = el("div", "tb-title-group");
  titleGroup.append(createRendererSettingsIcon("kanban", 17), el("h1", "tb-title", copy.title));

  const searchWrap = el("div", "tb-search-wrap");
  const search = el("input", "tb-search");
  search.type = "search";
  search.placeholder = copy.filter;
  search.setAttribute("aria-label", copy.filter);
  searchWrap.append(createRendererSettingsIcon("search", 14), search);

  const projectWrap = el("div", "tb-select-wrap");
  const projects = el("select", "tb-select");
  projects.setAttribute("aria-label", copy.project);
  projectWrap.append(projects);

  headerLeft.append(titleGroup, searchWrap, projectWrap);

  const sortWrap = el("div", "tb-select-wrap");
  const sortSelect = el("select", "tb-select");
  sortSelect.setAttribute("aria-label", copy.sortUpdated);
  const optUpdated = el("option", undefined, copy.sortUpdated);
  optUpdated.value = "updated";
  const optCreated = el("option", undefined, copy.sortCreated);
  optCreated.value = "created";
  sortSelect.append(optUpdated, optCreated);
  sortWrap.append(sortSelect);

  const cancelledToggle = el("button", "tb-btn tb-btn--toggle");
  cancelledToggle.type = "button";
  cancelledToggle.setAttribute("aria-pressed", "false");
  const cancelledToggleLabel = el("span", undefined, copy.showCancelled);
  const cancelledCountPill = el("span", "tb-count-pill", "0");
  cancelledCountPill.hidden = true;
  cancelledToggle.append(cancelledToggleLabel, cancelledCountPill);

  const newTaskBtn = el("button", "tb-btn tb-btn--primary");
  newTaskBtn.type = "button";
  newTaskBtn.append(createRendererSettingsIcon("add", 14), el("span", undefined, copy.newTask));

  const closePageBtn = el("button", "tb-icon-btn");
  closePageBtn.type = "button";
  closePageBtn.title = copy.close;
  closePageBtn.setAttribute("aria-label", copy.close);
  closePageBtn.append(createRendererSettingsIcon("close", 18));

  headerRight.append(sortWrap, cancelledToggle, newTaskBtn);
  if (presentation === "rail") {
    const popOutBtn = el("button", "tb-icon-btn");
    popOutBtn.type = "button";
    popOutBtn.title = copy.openWindow;
    popOutBtn.setAttribute("aria-label", copy.openWindow);
    popOutBtn.append(createRendererSettingsIcon("external-link", 16));
    popOutBtn.onclick = () => {
      const error = openBoardWindow();
      if (error) showError(new Error(error));
    };
    headerRight.append(popOutBtn);
  }
  headerRight.append(closePageBtn);
  header.append(headerLeft, headerRight);

  // Dismissible error banner.
  const errorBar = el("div", "tb-error-bar");
  errorBar.setAttribute("role", "alert");
  errorBar.hidden = true;
  const errorIcon = createRendererSettingsIcon("alert", 15);
  errorIcon.classList.add("tb-error-bar__icon");
  const errorText = el("span", "tb-error-bar__text");
  const errorDismiss = el("button", "tb-icon-btn");
  errorDismiss.type = "button";
  errorDismiss.title = copy.close;
  errorDismiss.setAttribute("aria-label", copy.close);
  errorDismiss.append(createRendererSettingsIcon("close", 15));
  errorDismiss.onclick = () => clearError();
  errorBar.append(errorIcon, errorText, errorDismiss);

  // Main board container & overlay layers.
  const boardWrap = el("div", "tb-board-wrap");
  const drawerOverlay = el("div", "tb-overlay");
  drawerOverlay.hidden = true;
  const modalOverlay = el("div", "tb-modal-overlay");
  modalOverlay.hidden = true;

  page.append(header, errorBar, boardWrap, drawerOverlay, modalOverlay);

  // Runtime state.
  let snapshot: TaskBoardSnapshot = { cards: [], templates: [], automaticProjects: [] };
  let attached: RendererSettingsRailPage | undefined;
  let controller: AbortController | undefined;
  let timer: number | undefined;
  let showCancelled = false;
  let sortMode: SortMode = "updated";
  let activeCardId: string | undefined;
  let drawerMode: "none" | "detail" | "configure" = "none";
  let reworkOpen = false;
  let modalOpen = false;
  let working = false;

  const agentLabel = (harnessId: string) =>
    rendererAgentLabel(harnessId, getAgentPlugin?.(harnessId));

  function makeAgentChip(harnessId: string, iconSize = 14): HTMLElement {
    const chip = el("span", "tb-agent-chip");
    chip.append(
      createRendererAgentIcon(harnessId, iconSize, doc, getAgentPlugin?.(harnessId)),
      el("span", "tb-agent-chip__name", agentLabel(harnessId)),
    );
    return chip;
  }

  function makeStateIcon(state: Card["state"], size: number, spin = false): HTMLElement {
    const wrap = el("span", spin ? "tb-state-icon tb-state-icon--spin" : "tb-state-icon");
    wrap.dataset.state = state;
    wrap.append(createRendererSettingsIcon(stateIconName(state), size));
    return wrap;
  }

  function makeStatePill(state: Card["state"]): HTMLElement {
    const mod = statePillModifier(state);
    const pill = el("span", mod ? `tb-pill ${mod}` : "tb-pill");
    pill.append(makeStateIcon(state, 13, state === "running"), el("span", undefined, copy[state]));
    return pill;
  }

  function clearError() {
    errorText.textContent = "";
    errorBar.hidden = true;
  }

  function showError(error: unknown) {
    if (!controller) return;
    errorText.textContent = error instanceof Error ? error.message : String(error);
    errorBar.hidden = false;
  }

  function makeButton(
    label: string,
    run: () => void | Promise<void>,
    options: {
      variant?: "default" | "primary" | "success" | "ghost" | "danger-ghost";
      icon?: RendererSettingsIconName;
      small?: boolean;
      type?: "button" | "submit";
    } = {},
  ): HTMLButtonElement {
    const classes = ["tb-btn"];
    if (options.variant && options.variant !== "default")
      classes.push(`tb-btn--${options.variant}`);
    if (options.small) classes.push("tb-btn--sm");
    const control = el("button", classes.join(" "));
    control.type = options.type ?? "button";
    if (options.icon) control.append(createRendererSettingsIcon(options.icon, 14));
    control.append(el("span", undefined, label));
    if (control.type === "button") {
      control.onclick = () => void Promise.resolve().then(run).catch(showError);
    }
    return control;
  }

  function openChatThread(id: string) {
    return async () => {
      const signal = controller?.signal;
      if (!signal) return;
      await openThread(hostThreadIdSchema.parse(id), signal);
      if (presentation !== "window") close();
    };
  }

  function closeModal() {
    modalOpen = false;
    modalOverlay.hidden = true;
    modalOverlay.replaceChildren();
  }

  function closeDrawer() {
    activeCardId = undefined;
    drawerMode = "none";
    reworkOpen = false;
    drawerOverlay.hidden = true;
    drawerOverlay.replaceChildren();
    renderBoard();
  }

  drawerOverlay.addEventListener("click", (event) => {
    if (event.target === drawerOverlay) closeDrawer();
  });

  modalOverlay.addEventListener("click", (event) => {
    if (event.target === modalOverlay) closeModal();
  });

  async function refresh() {
    const current = controller;
    if (!current || working) return;
    const value = taskBoardSnapshotSchema.parse(await request({ action: "list" }));
    if (controller !== current) return;
    const previous = snapshot.cards.find(({ id }) => id === activeCardId);
    snapshot = value;
    railStatus?.update(snapshot.cards);
    renderBoard();
    if (drawerMode === "detail" && !reworkOpen && activeCardId) {
      const next = value.cards.find(({ id }) => id === activeCardId);
      if (!next) closeDrawer();
      else if (JSON.stringify(next) !== JSON.stringify(previous)) openDetailDrawer(next);
    }
  }

  async function mutate(input: TaskBoardRequest) {
    if (working) return;
    working = true;
    clearError();
    try {
      const result = await request(input);
      if (!controller) return;
      closeModal();
      reworkOpen = false;
      if (input.action === "start" || input.action === "revokeProject") {
        drawerMode = "detail";
      }
      working = false;
      await refresh();
      if (!controller) return;
      if (input.action === "create") {
        const createdId =
          result && typeof result === "object" && "id" in result && typeof result.id === "string"
            ? result.id
            : undefined;
        const created = createdId
          ? snapshot.cards.find((card) => card.id === createdId)
          : undefined;
        if (created) openDetailDrawer(created);
      } else if ("id" in input) {
        const updated = snapshot.cards.find((card) => card.id === input.id);
        if (updated) openDetailDrawer(updated);
        else closeDrawer();
      }
    } catch (error) {
      working = false;
      showError(error);
    }
  }

  function activityInfo(card: Card): {
    label: string;
    modifier: string;
    agent?: string | undefined;
  } {
    if (!card.run) {
      return { label: card.runId ? copy.lost : copy.noResult, modifier: "" };
    }
    const run = card.run;
    const currentStage = run.stages[run.currentStageIndex];
    const activeAgent = currentStage?.activeHarnessId ?? currentStage?.target.harnessId;
    if (run.status === "failed") {
      return { label: copy.failedStatus, modifier: "tb-pill--danger", agent: activeAgent };
    }
    if (run.status === "needsInput") {
      return { label: copy.needsInput, modifier: "tb-pill--warning", agent: activeAgent };
    }
    if (run.status === "awaitingApproval") {
      return { label: copy.awaitingApproval, modifier: "tb-pill--warning", agent: activeAgent };
    }
    return {
      label: currentStage?.name ?? copy.runningStatus,
      modifier: "tb-pill--running",
      agent: activeAgent,
    };
  }

  function knownProjectPaths(): string[] {
    return [
      ...new Set([
        ...snapshot.cards.flatMap((card) => (card.cwd ? [card.cwd] : [])),
        ...snapshot.automaticProjects,
      ]),
    ].sort();
  }

  function syncProjectFilterOptions() {
    const selected = projects.value;
    const paths = [
      ...new Set(snapshot.cards.flatMap((card) => (card.cwd ? [card.cwd] : []))),
    ].sort();
    const baseCounts = new Map<string, number>();
    for (const p of paths) {
      const base = projectBasename(p);
      baseCounts.set(base, (baseCounts.get(base) ?? 0) + 1);
    }
    const options: [string, string][] = [
      ["", copy.allProjects],
      ...paths.map((project): [string, string] => {
        const base = projectBasename(project);
        const label = (baseCounts.get(base) ?? 0) > 1 ? project : base;
        return [project, label];
      }),
    ];
    projects.replaceChildren(
      ...options.map(([value, label]) => {
        const opt = el("option", undefined, label);
        opt.value = value;
        if (value) opt.title = value;
        return opt;
      }),
    );
    if (paths.includes(selected)) projects.value = selected;
  }

  function renderCardNode(card: Card): HTMLButtonElement {
    const item = el("button", "tb-card");
    item.type = "button";
    if (card.id === activeCardId && drawerMode !== "none") {
      item.dataset.selected = "true";
    }
    item.onclick = () => openDetailDrawer(card);

    item.append(el("h3", "tb-card__title", card.title));

    const trimmedDetails = card.details.trim();
    if (trimmedDetails) {
      item.append(el("p", "tb-card__excerpt", trimmedDetails));
    }

    // Contextual status / activity row.
    if (card.state === "running") {
      const info = activityInfo(card);
      const row = el("div", "tb-card__activity");
      const pill = el("span", info.modifier ? `tb-pill ${info.modifier}` : "tb-pill");
      pill.append(el("span", "tb-pill__dot"), el("span", undefined, info.label));
      row.append(pill);
      if (info.agent) row.append(makeAgentChip(info.agent, 13));
      item.append(row);
    } else if (card.state === "pending" && card.startError) {
      const row = el("div", "tb-card__activity");
      const pill = el("span", "tb-pill tb-pill--danger");
      pill.append(
        createRendererSettingsIcon("alert", 12),
        el("span", undefined, copy.failedStatus),
      );
      row.append(pill);
      item.append(row);
    } else if ((card.state === "review" || card.state === "done") && card.run?.stages.length) {
      const completed = card.run.stages.filter((stage) => stage.status === "completed").length;
      const row = el("div", "tb-card__activity");
      const pill = el(
        "span",
        card.state === "review" ? "tb-pill tb-pill--review" : "tb-pill tb-pill--done",
        `${completed}/${card.run.stages.length}`,
      );
      row.append(pill);
      const lastAgent = card.run.stages
        .map((stage) => stage.activeHarnessId ?? stage.target.harnessId)
        .at(-1);
      if (lastAgent) row.append(makeAgentChip(lastAgent, 13));
      item.append(row);
    }

    // Footer metadata row.
    const footer = el("div", "tb-card__footer");
    const meta = el("div", "tb-card__meta");
    if (card.cwd) {
      const proj = el("span", "tb-meta-chip");
      proj.title = card.cwd;
      proj.append(
        createRendererSettingsIcon("folder", 12),
        el("span", "tb-meta-chip__label", projectBasename(card.cwd)),
      );
      meta.append(proj);
    }
    if (card.sourceThreadId) {
      const src = el("span", "tb-meta-chip");
      src.title = copy.source;
      src.append(
        createRendererSettingsIcon("message-square", 12),
        el("span", "tb-meta-chip__label", copy.sourceBadge),
      );
      meta.append(src);
    }
    const timestamp = sortMode === "created" ? card.createdAt : card.updatedAt;
    const timeEl = el("span", "tb-card__time", formatTaskRelativeTime(timestamp, copy));
    timeEl.title = formatTaskDateTime(timestamp, copy.locale);
    footer.append(meta, timeEl);
    item.append(footer);
    return item;
  }

  function renderBoard() {
    syncProjectFilterOptions();
    const query = search.value.trim().toLocaleLowerCase();
    const selectedProject = projects.value;
    const isFiltered = Boolean(query || selectedProject);

    const matches = (card: Card) =>
      (!selectedProject || card.cwd === selectedProject) &&
      (!query ||
        [card.title, card.details, card.cwd, card.id].some((field) =>
          field?.toLocaleLowerCase().includes(query),
        ));

    const compare = (first: Card, second: Card) => {
      const left = sortMode === "created" ? first.createdAt : first.updatedAt;
      const right = sortMode === "created" ? second.createdAt : second.updatedAt;
      return right.localeCompare(left);
    };

    const cancelledCards = snapshot.cards
      .filter((card) => card.state === "cancelled" && matches(card))
      .sort(compare);
    const totalCancelled = snapshot.cards.filter((card) => card.state === "cancelled").length;
    cancelledCountPill.textContent = String(totalCancelled);
    cancelledCountPill.hidden = totalCancelled === 0;
    cancelledToggle.setAttribute("aria-pressed", String(showCancelled));

    if (showCancelled) {
      const view = el("div", "tb-cancelled-view");
      const head = el("div", "tb-cancelled-view__head");
      const titleWrap = el("div", "tb-cancelled-view__title");
      titleWrap.append(
        makeStateIcon("cancelled", 15),
        el("h2", "tb-column__title", copy.cancelled),
        el("span", "tb-column__count", String(cancelledCards.length)),
      );
      const backBtn = makeButton(
        copy.backToBoard,
        () => {
          showCancelled = false;
          renderBoard();
        },
        { icon: "chevron-left", small: true },
      );
      head.append(titleWrap, backBtn);
      view.append(head);
      if (cancelledCards.length === 0) {
        view.append(
          el("div", "tb-column__empty", isFiltered ? copy.emptyFiltered : copy.emptyCancelled),
        );
      } else {
        const grid = el("div", "tb-cancelled-grid");
        grid.append(...cancelledCards.map(renderCardNode));
        view.append(grid);
      }
      boardWrap.replaceChildren(view);
      return;
    }

    const board = el("div", "tb-board");
    for (const state of BOARD_STATES) {
      const cards = snapshot.cards
        .filter((card) => card.state === state && matches(card))
        .sort(compare);
      const hasLiveRunning =
        state === "running" && cards.some((card) => card.run && card.run.status === "running");

      const column = el("section", "tb-column");
      column.dataset.state = state;

      const head = el("div", "tb-column__head");
      head.append(
        makeStateIcon(state, 15, hasLiveRunning),
        el("h2", "tb-column__title", copy[state]),
        el("span", "tb-column__count", String(cards.length)),
      );

      const body = el("div", "tb-column__body");
      if (state === "pending") {
        const quickAdd = el("button", "tb-quick-add");
        quickAdd.type = "button";
        const left = el("span", "tb-quick-add__left");
        left.append(createRendererSettingsIcon("add", 14), el("span", undefined, copy.quickAdd));
        quickAdd.append(left, el("kbd", "tb-kbd", "N"));
        quickAdd.onclick = () => openTaskModal();
        body.append(quickAdd);
      }

      if (cards.length === 0) {
        body.append(el("div", "tb-column__empty", isFiltered ? copy.emptyFiltered : copy.empty));
      } else {
        body.append(...cards.map(renderCardNode));
      }

      column.append(head, body);
      board.append(column);
    }
    boardWrap.replaceChildren(board);
  }

  function makeFormField(label: string, control: HTMLElement, hint?: string): HTMLElement {
    const wrapper = el("label", "tb-field");
    wrapper.append(el("span", "tb-field__label", label), control);
    if (hint) wrapper.append(el("span", "tb-field__hint", hint));
    return wrapper;
  }

  function openTaskModal(card?: Card) {
    modalOpen = true;
    modalOverlay.hidden = false;

    const modal = el("div", "tb-modal");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-label", card ? copy.editTaskTitle : copy.newTask);

    const modalHeader = el("div", "tb-modal__header");
    modalHeader.append(el("h2", "tb-modal__title", card ? copy.editTaskTitle : copy.newTask));
    const closeBtn = el("button", "tb-icon-btn");
    closeBtn.type = "button";
    closeBtn.title = copy.close;
    closeBtn.setAttribute("aria-label", copy.close);
    closeBtn.append(createRendererSettingsIcon("close", 17));
    closeBtn.onclick = closeModal;
    modalHeader.append(closeBtn);

    const form = el("form", "tb-modal__form");
    const body = el("div", "tb-modal__body");

    const titleInput = el("input", "tb-input");
    titleInput.required = true;
    titleInput.maxLength = 120;
    titleInput.placeholder = copy.titlePlaceholder;
    titleInput.value = card?.title ?? "";

    const detailsInput = el("textarea", "tb-textarea");
    detailsInput.rows = 4;
    detailsInput.maxLength = 16000;
    detailsInput.placeholder = copy.descriptionPlaceholder;
    detailsInput.value = card?.details ?? "";

    const cwdInput = el("input", "tb-input tb-input--mono");
    cwdInput.placeholder = copy.projectPlaceholder;
    cwdInput.value = card?.cwd ?? (!card && projects.value ? projects.value : "");
    cwdInput.disabled = Boolean(card?.runId);

    const cwdGroup = el("div", "tb-field");
    cwdGroup.append(
      makeFormField(copy.project, cwdInput, card?.runId ? copy.projectLockedHint : undefined),
    );

    const knownPaths = knownProjectPaths();
    if (!card?.runId && knownPaths.length > 0) {
      const chipsWrap = el("div", "tb-recent-projects");
      for (const projectPath of knownPaths.slice(0, 6)) {
        const chip = el("button", "tb-project-chip");
        chip.type = "button";
        chip.title = projectPath;
        chip.append(
          createRendererSettingsIcon("folder", 11),
          el("span", undefined, projectBasename(projectPath)),
        );
        chip.onclick = () => {
          cwdInput.value = projectPath;
          cwdInput.focus();
        };
        chipsWrap.append(chip);
      }
      cwdGroup.append(chipsWrap);
    }

    body.append(
      makeFormField(copy.titleLabel, titleInput),
      makeFormField(copy.description, detailsInput),
      cwdGroup,
    );

    const footer = el("div", "tb-modal__footer");
    const cancelBtn = makeButton(copy.cancelAction, closeModal);
    const submitBtn = makeButton(card ? copy.saveChanges : copy.createTaskSubmit, () => undefined, {
      variant: "primary",
      type: "submit",
    });
    footer.append(cancelBtn, submitBtn);

    form.append(body, footer);
    const requestId = createRequestId(win);
    form.onsubmit = (event) => {
      event.preventDefault();
      const fields = {
        title: titleInput.value,
        details: detailsInput.value,
        ...(cwdInput.value.trim() ? { cwd: cwdInput.value } : {}),
      };
      void mutate(
        card
          ? { action: "update", id: card.id, ...fields }
          : { action: "create", requestId, ...fields },
      );
    };

    modal.append(modalHeader, form);
    modalOverlay.replaceChildren(modal);
    titleInput.focus();
  }

  function buildDrawerShell(headerLeftNodes: Node[], headerRightNodes: Node[]) {
    const drawer = el("aside", "tb-drawer");
    drawer.setAttribute("role", "dialog");
    drawer.setAttribute("aria-label", copy.title);

    const drawerHeader = el("div", "tb-drawer__header");
    const left = el("div", "tb-drawer__header-left");
    left.append(...headerLeftNodes);
    const right = el("div", "tb-drawer__header-right");
    const closeBtn = el("button", "tb-icon-btn");
    closeBtn.type = "button";
    closeBtn.title = copy.close;
    closeBtn.setAttribute("aria-label", copy.close);
    closeBtn.append(createRendererSettingsIcon("close", 17));
    closeBtn.onclick = closeDrawer;
    right.append(...headerRightNodes, closeBtn);
    drawerHeader.append(left, right);

    const body = el("div", "tb-drawer__body");
    const footer = el("div", "tb-drawer__footer");
    drawer.append(drawerHeader, body, footer);
    return { drawer, body, footer };
  }

  async function openConfigureDrawer(card: Card) {
    const cwd = card.cwd;
    if (!cwd) {
      showError(new Error(copy.noProject));
      openTaskModal(card);
      return;
    }

    activeCardId = card.id;
    drawerMode = "configure";
    reworkOpen = false;
    drawerOverlay.hidden = false;
    clearError();

    const backBtn = makeButton(copy.back, () => openDetailDrawer(card), {
      variant: "ghost",
      icon: "chevron-left",
      small: true,
    });
    const { drawer, body, footer } = buildDrawerShell([backBtn], []);
    const loadingRow = el("div", "tb-loading-box");
    loadingRow.append(
      makeStateIcon("running", 16, true),
      el("span", undefined, copy.loadingAgents),
    );
    body.append(el("div", undefined), loadingRow);
    const intro = body.firstElementChild as HTMLElement;
    intro.append(
      el("h2", "tb-drawer__title", copy.configureTitle),
      el("p", "tb-drawer__subtitle", copy.configureSubtitle),
    );
    footer.hidden = true;
    drawerOverlay.replaceChildren(drawer);

    const current = controller;
    let catalog: ReturnType<typeof taskBoardAgentCatalogSchema.parse>;
    try {
      catalog = taskBoardAgentCatalogSchema.parse(await request({ action: "agents", cwd }));
    } catch (error) {
      if (controller === current && activeCardId === card.id) {
        openDetailDrawer(card);
        showError(error);
      }
      return;
    }
    if (controller !== current || activeCardId !== card.id || drawerMode !== "configure") return;

    const formId = `tb-config-form-${card.id}`;
    const form = el("form", "tb-section");
    form.id = formId;
    form.style.gap = "16px";

    // Workflow selector.
    const workflowWrap = el("div", "tb-select-wrap tb-select-wrap--full");
    const workflowSelect = el("select", "tb-select");
    workflowSelect.append(el("option", undefined, copy.automatic));
    for (const template of snapshot.templates) {
      const opt = el("option", undefined, template.name);
      opt.value = template.id;
      workflowSelect.append(opt);
    }
    workflowWrap.append(workflowSelect);
    form.append(makeFormField(copy.runTemplate, workflowWrap));

    // Ready Agent permission cards.
    const agentsSection = el("div", "tb-section");
    agentsSection.append(el("h3", "tb-section__label", copy.agents));
    const agentsList = el("div", "tb-agent-list");

    const selections = catalog.map(({ harnessId, permissions }) => {
      const agentCard = el("div", "tb-agent-card");
      const head = el("div", "tb-agent-card__head");
      const who = el("div", "tb-agent-card__who");
      const iconBox = el("span", "tb-agent-card__icon");
      iconBox.append(createRendererAgentIcon(harnessId, 18, doc, getAgentPlugin?.(harnessId)));
      const displayName = agentLabel(harnessId);
      const nameWrap = el("div");
      nameWrap.append(el("div", "tb-agent-card__name", displayName));
      if (displayName.toLowerCase() !== harnessId.toLowerCase()) {
        nameWrap.append(el("div", "tb-agent-card__id", harnessId));
      }
      who.append(iconBox, nameWrap);
      head.append(who);

      const grid = el("div", "tb-agent-card__grid");
      const makePermSelect = (label: string, defaultId: string) => {
        const wrap = el("div", "tb-select-wrap tb-select-wrap--full");
        const select = el("select", "tb-select");
        const skipOpt = el("option", undefined, copy.skip);
        skipOpt.value = "";
        select.append(skipOpt);
        for (const permission of permissions) {
          const opt = el("option", undefined, permissionOptionLabel(permission, copy.locale));
          opt.value = permission.id;
          select.append(opt);
        }
        if (harnessId === "codex" && permissions.some(({ id }) => id === defaultId)) {
          select.value = defaultId;
        }
        wrap.append(select);
        grid.append(makeFormField(label, wrap));
        return select;
      };

      const read = makePermSelect(copy.read, "read-only");
      const write = makePermSelect(copy.write, "danger-full-access");
      const syncCardState = () => {
        agentCard.dataset.active = String(Boolean(read.value || write.value));
      };
      read.onchange = syncCardState;
      write.onchange = syncCardState;
      syncCardState();

      agentCard.append(head, grid);
      agentsList.append(agentCard);
      return { harnessId, read, write };
    });

    agentsSection.append(agentsList);
    form.append(agentsSection);

    // Project auto-start policy box.
    const policyBox = el("div", "tb-policy-box");
    const rememberRow = el("label", "tb-checkbox-row");
    const rememberInput = el("input");
    rememberInput.type = "checkbox";
    rememberRow.append(rememberInput, el("span", undefined, copy.remember));
    policyBox.append(rememberRow);

    if (snapshot.automaticProjects.includes(cwd)) {
      const statusRow = el("div", "tb-policy-status");
      statusRow.append(
        el("span", undefined, copy.autoStartActive),
        makeButton(copy.revoke, () => mutate({ action: "revokeProject", cwd }), {
          variant: "danger-ghost",
          small: true,
        }),
      );
      policyBox.append(statusRow);
    }
    form.append(policyBox);

    form.onsubmit = (event) => {
      event.preventDefault();
      const agents = [...selections]
        .sort(
          (first, second) =>
            Number(first.harnessId === "codex") - Number(second.harnessId === "codex"),
        )
        .filter(({ read, write }) => read.value || write.value)
        .map(({ harnessId, read, write }) => ({
          harnessId,
          readPermission: read.value || undefined,
          writePermission: write.value || undefined,
        })) as TaskBoardAgent[];
      if (agents.length === 0) {
        showError(new Error(copy.noAgentSelected));
        return;
      }
      void mutate({
        action: "start",
        id: card.id,
        agents,
        rememberProject: rememberInput.checked,
        ...(workflowSelect.selectedIndex > 0 ? { templateId: workflowSelect.value } : {}),
      });
    };

    loadingRow.replaceWith(form);
    footer.hidden = false;
    const footerLeft = el("div", "tb-drawer__footer-group");
    footerLeft.append(makeButton(copy.back, () => openDetailDrawer(card)));
    const footerRight = el("div", "tb-drawer__footer-group");
    const startBtn = makeButton(copy.start, () => undefined, {
      variant: "primary",
      icon: "play",
      type: "submit",
    });
    startBtn.setAttribute("form", formId);
    footerRight.append(startBtn);
    footer.replaceChildren(footerLeft, footerRight);
  }

  function openDetailDrawer(card: Card) {
    activeCardId = card.id;
    drawerMode = "detail";
    reworkOpen = false;
    drawerOverlay.hidden = false;
    renderBoard();

    const headerRightNodes: Node[] = [];
    if (card.sourceThreadId) {
      headerRightNodes.push(
        makeButton(copy.source, openChatThread(card.sourceThreadId), {
          icon: "external-link",
          small: true,
        }),
      );
    }

    const { drawer, body, footer } = buildDrawerShell(
      [makeStatePill(card.state)],
      headerRightNodes,
    );

    // Title & metadata pills.
    const titleSection = el("div", "tb-section");
    titleSection.append(el("h2", "tb-drawer__title", card.title));

    const metaList = el("div", "tb-drawer__meta-list");
    if (card.cwd) {
      const cwdPill = el("span", "tb-drawer__meta-pill tb-drawer__meta-pill--mono");
      cwdPill.title = card.cwd;
      cwdPill.append(createRendererSettingsIcon("folder", 13), el("span", undefined, card.cwd));
      metaList.append(cwdPill);
    }
    if (card.worktree) {
      const wtPill = el("span", "tb-drawer__meta-pill tb-drawer__meta-pill--mono");
      wtPill.title = card.worktree;
      wtPill.append(
        createRendererSettingsIcon("git-branch", 13),
        el("span", undefined, `${copy.enabled}: ${projectBasename(card.worktree)}`),
      );
      metaList.append(wtPill);
    }
    const timePill = el("span", "tb-drawer__meta-pill");
    timePill.append(
      createRendererSettingsIcon("clock", 13),
      el(
        "span",
        undefined,
        `${copy.updatedAtLabel} ${formatTaskDateTime(card.updatedAt, copy.locale)}`,
      ),
    );
    metaList.append(timePill);
    titleSection.append(metaList);
    body.append(titleSection);

    // Error callout if present.
    const errorMessage = card.run?.error ?? card.startError;
    if (errorMessage) {
      const callout = el("div", "tb-callout-error");
      callout.append(createRendererSettingsIcon("alert", 15), el("span", undefined, errorMessage));
      body.append(callout);
    }

    // Requirement description.
    const descSection = el("div", "tb-section");
    descSection.append(el("h3", "tb-section__label", copy.description));
    const trimmedDetails = card.details.trim();
    descSection.append(
      el(
        "div",
        trimmedDetails ? "tb-prose-box" : "tb-prose-box tb-prose-box--empty",
        trimmedDetails || copy.noDescription,
      ),
    );
    body.append(descSection);

    // Placeholder for inline rework feedback box (expanded on click).
    const reworkSlot = el("div");
    reworkSlot.hidden = true;
    body.append(reworkSlot);

    // Execution pipeline stages.
    const stageList = card.run?.stages ?? [];
    if (stageList.length > 0 || card.runId) {
      const stagesSection = el("div", "tb-section");
      const stagesHead = el("div", "tb-section__head");
      stagesHead.append(el("h3", "tb-section__label", copy.stagesHeading));
      if (stageList.length > 0) {
        const doneCount = stageList.filter((stage) => stage.status === "completed").length;
        stagesHead.append(el("span", "tb-count-pill", `${doneCount}/${stageList.length}`));
      }
      stagesSection.append(stagesHead);

      if (stageList.length === 0) {
        stagesSection.append(el("div", "tb-prose-box tb-prose-box--empty", copy.lost));
      } else {
        const timeline = el("ol", "tb-timeline");
        const stageStatusLabels: Record<string, string> = {
          pending: copy.waiting,
          running: copy.runningStatus,
          awaitingApproval: copy.awaitingApproval,
          needsInput: copy.needsInput,
          completed: copy.done,
          rejected: copy.rejected,
          failed: copy.failedStatus,
          skipped: copy.skipped,
          cancelled: copy.cancelled,
        };

        for (const stage of stageList) {
          const item = el("li", "tb-stage");
          item.dataset.status = stage.status;

          const top = el("div", "tb-stage__top");
          const identity = el("div", "tb-stage__identity");
          const iconWrap = el(
            "span",
            stage.status === "running" ? "tb-state-icon tb-state-icon--spin" : "tb-state-icon",
          );
          iconWrap.dataset.state =
            stage.status === "completed"
              ? "done"
              : stage.status === "running"
                ? "running"
                : stage.status === "awaitingApproval" || stage.status === "needsInput"
                  ? "review"
                  : "pending";
          if (stage.status === "failed" || stage.status === "rejected") {
            iconWrap.style.color = "var(--tb-danger)";
          }
          iconWrap.append(createRendererSettingsIcon(stageIconName(stage.status), 15));

          identity.append(
            iconWrap,
            el("span", "tb-stage__name", stage.name),
            makeAgentChip(stage.activeHarnessId ?? stage.target.harnessId, 13),
          );

          const right = el("div", "tb-stage__right");
          const pillMod = stagePillModifier(stage.status);
          right.append(
            el(
              "span",
              pillMod ? `tb-pill ${pillMod}` : "tb-pill",
              stageStatusLabels[stage.status] ?? stage.status,
            ),
          );
          if (stage.threadId) {
            const threadId = stage.threadId;
            const linkBtn = el("button", "tb-stage__link");
            linkBtn.type = "button";
            linkBtn.append(
              el("span", undefined, copy.stageLink),
              createRendererSettingsIcon("external-link", 12),
            );
            linkBtn.onclick = () =>
              void Promise.resolve().then(openChatThread(threadId)).catch(showError);
            right.append(linkBtn);
          }

          top.append(identity, right);
          item.append(top);

          const notes = el("div", "tb-stage__notes");
          if (stage.summary) {
            const block = el("p", "tb-stage__note");
            block.append(el("span", "tb-stage__note-label", copy.summaryLabel), stage.summary);
            notes.append(block);
          }
          if (stage.changesSummary) {
            const block = el("p", "tb-stage__note tb-stage__note--changes");
            block.append(
              el("span", "tb-stage__note-label", copy.changesLabel),
              stage.changesSummary,
            );
            notes.append(block);
          }
          if (stage.fallbackReason) {
            const block = el("p", "tb-stage__note tb-stage__note--fallback");
            block.append(el("span", "tb-stage__note-label", copy.fallback), stage.fallbackReason);
            notes.append(block);
          }
          if (stage.error) {
            const block = el("p", "tb-stage__note tb-stage__note--error", stage.error);
            notes.append(block);
          }
          if (notes.childElementCount > 0) item.append(notes);
          timeline.append(item);
        }
        stagesSection.append(timeline);
      }
      body.append(stagesSection);
    }

    // Sticky Footer actions.
    const footerLeft = el("div", "tb-drawer__footer-group");
    const footerRight = el("div", "tb-drawer__footer-group");

    if (card.state === "pending") {
      footerLeft.append(
        makeButton(copy.edit, () => openTaskModal(card), { icon: "pencil" }),
        makeButton(copy.cancel, () => mutate({ action: "cancel", id: card.id }), {
          variant: "danger-ghost",
        }),
      );
      footerRight.append(
        makeButton(copy.configure, () => openConfigureDrawer(card), {
          variant: "primary",
          icon: "play",
        }),
      );
    } else if (card.state === "running") {
      footerLeft.append(
        makeButton(copy.cancel, () => mutate({ action: "cancel", id: card.id }), {
          variant: "danger-ghost",
        }),
      );
      if (card.run?.status === "awaitingApproval") {
        footerRight.append(
          makeButton(copy.approve, () => mutate({ action: "approve", id: card.id }), {
            variant: "primary",
            icon: "check",
          }),
        );
      }
      if (card.run?.status === "failed") {
        footerRight.append(
          makeButton(copy.retry, () => mutate({ action: "retry", id: card.id }), {
            variant: "primary",
            icon: "undo",
          }),
        );
      }
    } else if (card.state === "review") {
      footerRight.append(
        makeButton(
          copy.returnTask,
          () => {
            reworkOpen = true;
            reworkSlot.hidden = false;
            const box = el("div", "tb-rework-box");
            const heading = el("h3", "tb-section__label", copy.reworkHeading);
            const reason = el("textarea", "tb-textarea");
            reason.rows = 3;
            reason.placeholder = copy.feedback;
            reason.setAttribute("aria-label", copy.feedback);
            const actions = el("div", "tb-rework-box__actions");
            actions.append(
              makeButton(copy.cancelAction, () => {
                reworkOpen = false;
                reworkSlot.hidden = true;
                reworkSlot.replaceChildren();
              }),
              makeButton(
                copy.submitRework,
                () => mutate({ action: "rework", id: card.id, feedback: reason.value }),
                { variant: "primary" },
              ),
            );
            box.append(heading, reason, actions);
            reworkSlot.replaceChildren(box);
            reason.focus();
          },
          { icon: "undo" },
        ),
        makeButton(copy.accept, () => mutate({ action: "accept", id: card.id }), {
          variant: "success",
          icon: "check",
        }),
      );
    }

    if (footerLeft.childElementCount === 0 && footerRight.childElementCount === 0) {
      footer.hidden = true;
    } else {
      footer.append(footerLeft, footerRight);
    }

    drawerOverlay.replaceChildren(drawer);
  }

  function isEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (!controller || event.defaultPrevented) return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (modalOpen) closeModal();
      else if (drawerMode === "configure" && activeCardId) {
        const card = snapshot.cards.find(({ id }) => id === activeCardId);
        if (card) openDetailDrawer(card);
        else closeDrawer();
      } else if (drawerMode !== "none") {
        closeDrawer();
      } else {
        close();
      }
      return;
    }
    const composedTarget = event.composedPath()[0] ?? event.target;
    if (
      (event.key === "n" || event.key === "N") &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !modalOpen &&
      drawerMode === "none" &&
      !isEditableTarget(composedTarget)
    ) {
      event.preventDefault();
      openTaskModal();
    }
  };

  function close() {
    controller?.abort();
    controller = undefined;
    if (timer !== undefined) {
      win.clearInterval(timer);
      timer = undefined;
    }
    if (attached) attached.dispose();
    attached = undefined;
    doc.removeEventListener("keydown", onKeyDown, true);
    page.hidden = true;
    button.removeAttribute("aria-current");
    renderTriggerEmphasis();
    closeModal();
    activeCardId = undefined;
    drawerMode = "none";
    reworkOpen = false;
    drawerOverlay.hidden = true;
    drawerOverlay.replaceChildren();
    clearError();
  }

  function openPage() {
    if (controller) return;
    beforeOpen();
    controller = new AbortController();
    page.hidden = false;
    button.setAttribute("aria-current", "page");
    renderTriggerEmphasis();
    attached = attachRendererSettingsRailPage({
      ownerDocument: doc,
      surface: page,
      onNavigateAway: presentation === "window" ? () => undefined : close,
    });
    doc.addEventListener("keydown", onKeyDown, true);
    clearError();
    renderBoard();
    void refresh().catch(showError);
    timer = win.setInterval(() => void refresh().catch(showError), 2500);
  }

  button.onclick = openPage;

  search.oninput = renderBoard;
  projects.onchange = renderBoard;
  sortSelect.onchange = () => {
    sortMode = sortSelect.value === "created" ? "created" : "updated";
    renderBoard();
  };
  cancelledToggle.onclick = () => {
    showCancelled = !showCancelled;
    renderBoard();
  };
  newTaskBtn.onclick = () => openTaskModal();
  closePageBtn.onclick = () => {
    if (presentation === "window") {
      win.close();
      return;
    }
    close();
  };

  let disposed = false;
  let railTimer: number | undefined;
  let windowRememberTimer: number | undefined;
  let boardWindow: Window | null = null;
  let windowBoard: { dispose(): void } | null = null;
  const railStatus =
    presentation === "rail"
      ? installTaskBoardRailStatus({
          button,
          ownerDocument: doc,
          copy,
          openWindow: openBoardWindow,
        })
      : undefined;

  function rememberBoardWindow(child: Window) {
    const next = taskBoardWindowBoundsFrom(child);
    if (!next) return;
    try {
      win.localStorage.setItem(TASK_BOARD_WINDOW_BOUNDS_KEY, JSON.stringify(next));
    } catch {
      // Storage can reject the write; the window still opens.
    }
  }

  function openBoardWindow(): string | undefined {
    if (boardWindow && !boardWindow.closed) {
      boardWindow.focus();
      return undefined;
    }
    let stored: ReturnType<typeof readTaskBoardWindowBounds>;
    try {
      stored = readTaskBoardWindowBounds(win.localStorage.getItem(TASK_BOARD_WINDOW_BOUNDS_KEY));
    } catch {
      stored = undefined;
    }
    const child = win.open("about:blank", TASK_BOARD_WINDOW_NAME, taskBoardWindowFeatures(stored));
    if (!child) return copy.windowBlocked;
    placeTaskBoardWindow(child, stored);
    let board: { dispose(): void };
    try {
      if (!child.document.body) throw new Error(copy.windowBlocked);
      boardWindow = child;
      child.document.title = copy.title;
      child.document.documentElement.lang = copy.locale === "zh-CN" ? "zh-CN" : "en";
      child.document.documentElement.style.colorScheme =
        win.getComputedStyle(doc.documentElement).colorScheme || "light dark";
      child.document.body.style.margin = "0";
      child.document.body.style.background = "Canvas";
      board = createTaskBoardPage(
        child.document,
        locale,
        request,
        openThread,
        () => undefined,
        getAgentPlugin,
        "window",
      );
    } catch (error) {
      boardWindow = null;
      if (!child.closed) child.close();
      return error instanceof Error ? error.message : copy.windowBlocked;
    }
    windowBoard = board;
    if (windowRememberTimer !== undefined) win.clearInterval(windowRememberTimer);
    let armed = false;
    win.setTimeout(() => {
      armed = true;
    }, 0);
    windowRememberTimer = win.setInterval(() => {
      if (child.closed) {
        releaseWindow();
        return;
      }
      rememberBoardWindow(child);
    }, 2000);
    const releaseWindow = () => {
      if (!armed && !child.closed) return;
      if (!child.closed) rememberBoardWindow(child);
      if (windowRememberTimer !== undefined) {
        win.clearInterval(windowRememberTimer);
        windowRememberTimer = undefined;
      }
      board.dispose();
      if (windowBoard === board) windowBoard = null;
      if (boardWindow === child) boardWindow = null;
    };
    child.addEventListener("resize", () => rememberBoardWindow(child));
    child.addEventListener("pagehide", releaseWindow);
    close();
    child.focus();
  }

  async function refreshRailCounts() {
    if (disposed || controller) return;
    try {
      const value = taskBoardSnapshotSchema.parse(await request({ action: "list" }));
      if (disposed || controller) return;
      snapshot = value;
      railStatus?.update(snapshot.cards);
    } catch {
      // The open board reports request failures. A closed rail retries on the next pass.
    }
  }

  if (presentation === "rail") {
    void refreshRailCounts();
    railTimer = win.setInterval(() => void refreshRailCounts(), 15_000);
  } else {
    openPage();
  }

  return {
    button,
    close,
    get open() {
      return Boolean(controller);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (railTimer !== undefined) win.clearInterval(railTimer);
      if (windowRememberTimer !== undefined) win.clearInterval(windowRememberTimer);
      railStatus?.dispose();
      const child = boardWindow;
      const popped = windowBoard;
      boardWindow = null;
      windowBoard = null;
      popped?.dispose();
      if (child && !child.closed) child.close();
      close();
      button.removeEventListener("pointerenter", onButtonEnter);
      button.removeEventListener("pointerleave", onButtonLeave);
      host.remove();
      button.remove();
    },
  };
}
