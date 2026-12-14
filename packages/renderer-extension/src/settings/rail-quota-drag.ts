const DRAG_THRESHOLD_PX = 5;
const FALLBACK_STEP_PX = 40;
const EDGE_OVERSCROLL_PX = 6;
const RAIL_BUTTON_SELECTOR = "button[data-rail-quota-harness]";
const RAIL_ICON_HOVER_COLOR = "var(--color-text-secondary-ghost-hover, #1a1c1f)";
const RAIL_ICON_HOVER_BACKGROUND =
  "var(--color-background-secondary-ghost-hover, rgba(26, 28, 31, 0.08))";

export interface RailQuotaDragResult {
  readonly draggedId: string;
  readonly fromIndex: number;
  readonly targetIndex: number;
}

export interface RailQuotaDragOptions {
  readonly root: HTMLElement;
  readonly ownerWindow: Window;
  readonly onDragStart: () => void;
  readonly onDragEnd: (result: RailQuotaDragResult | null) => void;
}

export interface RailQuotaDragController {
  readonly isDragging: boolean;
  consumeSuppressedClick(): boolean;
  dispose(): void;
}

type DragAxis = "x" | "y";

interface DragSession {
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly axis: DragAxis;
  readonly draggedButton: HTMLButtonElement;
  readonly draggedId: string;
  readonly buttons: readonly HTMLButtonElement[];
  readonly fromIndex: number;
  readonly initialCenters: readonly number[];
  readonly stepPx: number;
  active: boolean;
  targetIndex: number;
  previousBodyUserSelect: string;
}

function dragAxis(root: HTMLElement): DragAxis {
  return root.style.flexDirection === "row" ? "x" : "y";
}

function measureLayout(
  buttons: readonly HTMLButtonElement[],
  axis: DragAxis,
): {
  readonly initialCenters: number[];
  readonly stepPx: number;
} {
  const rects = buttons.map((button) =>
    typeof button.getBoundingClientRect === "function"
      ? button.getBoundingClientRect()
      : { top: 0, left: 0, width: 0, height: 0 },
  );
  const start = (rect: { top: number; left: number }) => (axis === "x" ? rect.left : rect.top);
  const size = (rect: { width: number; height: number }) =>
    axis === "x" ? rect.width : rect.height;
  const firstRect = rects[0];
  const lastRect = rects.at(-1);
  const measured =
    rects.length >= 2 &&
    rects.every((rect) => size(rect) > 0) &&
    firstRect !== undefined &&
    lastRect !== undefined &&
    start(lastRect) > start(firstRect);

  if (measured) {
    const initialCenters = rects.map((rect) => start(rect) + size(rect) / 2);
    const firstCenter = initialCenters[0];
    const lastCenter = initialCenters.at(-1);
    if (firstCenter !== undefined && lastCenter !== undefined) {
      const stepPx = Math.max(1, (lastCenter - firstCenter) / (initialCenters.length - 1));
      return { initialCenters, stepPx };
    }
  }

  return {
    initialCenters: buttons.map((_, index) => index * FALLBACK_STEP_PX + FALLBACK_STEP_PX / 2),
    stepPx: FALLBACK_STEP_PX,
  };
}

function computeTargetIndex(
  initialCenters: readonly number[],
  fromIndex: number,
  draggedCenterY: number,
): number {
  let targetIndex = 0;
  for (let index = 0; index < initialCenters.length; index += 1) {
    if (index === fromIndex) continue;
    const center = initialCenters[index];
    if (center !== undefined && draggedCenterY > center) {
      targetIndex += 1;
    }
  }
  return targetIndex;
}

function eventPointerId(event: PointerEvent): number {
  return typeof event.pointerId === "number" ? event.pointerId : 1;
}

function eventCoord(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/**
 * Drag-to-reorder for the quota icon strip. A vertical rail moves on Y; a
 * horizontal sidebar row moves on X. Clicks that do not cross the drag
 * threshold still open the popover.
 */
export function attachRailQuotaDrag(options: RailQuotaDragOptions): RailQuotaDragController {
  const { root, ownerWindow } = options;
  const ownerDocument = ownerWindow.document;

  let session: DragSession | null = null;
  let suppressClick = false;
  let suppressClickTimer: number | null = null;
  let disposed = false;

  const clearSuppressClickTimer = (): void => {
    if (suppressClickTimer === null) return;
    ownerWindow.clearTimeout(suppressClickTimer);
    suppressClickTimer = null;
  };

  const armClickSuppression = (): void => {
    clearSuppressClickTimer();
    suppressClick = true;
    suppressClickTimer = ownerWindow.setTimeout(() => {
      suppressClickTimer = null;
      suppressClick = false;
    }, 0);
  };

  const resetButtonStyles = (current: DragSession): void => {
    delete root.dataset.railQuotaDragging;
    delete current.draggedButton.dataset.railQuotaDragging;
    for (const button of current.buttons) {
      button.style.transform = "";
      button.style.transition = "";
      button.style.zIndex = "";
      button.style.boxShadow = "";
      button.style.cursor = "pointer";
    }
    if (ownerDocument.body) {
      ownerDocument.body.style.userSelect = current.previousBodyUserSelect;
    }
    try {
      if (
        typeof current.draggedButton.hasPointerCapture === "function" &&
        current.draggedButton.hasPointerCapture(current.pointerId)
      ) {
        current.draggedButton.releasePointerCapture(current.pointerId);
      }
    } catch {
      /* Ignore synthetic pointer events without an active capture. */
    }
  };

  const applyDragTransforms = (current: DragSession, clientCoord: number): void => {
    const origin = current.axis === "x" ? current.startX : current.startY;
    const rawDelta = clientCoord - origin;
    const minDelta = -current.fromIndex * current.stepPx - EDGE_OVERSCROLL_PX;
    const maxDelta =
      (current.buttons.length - 1 - current.fromIndex) * current.stepPx + EDGE_OVERSCROLL_PX;
    const clampedDelta = Math.max(minDelta, Math.min(maxDelta, rawDelta));
    const shiftName = current.axis === "x" ? "translateX" : "translateY";

    current.draggedButton.style.transform = `${shiftName}(${Math.round(clampedDelta)}px) scale(1.06)`;

    const fromCenter = current.initialCenters[current.fromIndex];
    if (fromCenter === undefined) return;
    const draggedCenterY = fromCenter + clampedDelta;
    const targetIndex = computeTargetIndex(
      current.initialCenters,
      current.fromIndex,
      draggedCenterY,
    );
    current.targetIndex = targetIndex;

    for (let index = 0; index < current.buttons.length; index += 1) {
      if (index === current.fromIndex) continue;
      let shift = 0;
      if (targetIndex > current.fromIndex && index > current.fromIndex && index <= targetIndex) {
        shift = -current.stepPx;
      } else if (
        targetIndex < current.fromIndex &&
        index >= targetIndex &&
        index < current.fromIndex
      ) {
        shift = current.stepPx;
      }
      const button = current.buttons[index];
      if (!button) continue;
      button.style.transform =
        shift === 0
          ? ""
          : `${current.axis === "x" ? "translateX" : "translateY"}(${Math.round(shift)}px)`;
    }
  };

  const detachWindowListeners = (): void => {
    ownerWindow.removeEventListener("pointermove", onPointerMove, true);
    ownerWindow.removeEventListener("pointerup", onPointerUp, true);
    ownerWindow.removeEventListener("pointercancel", onPointerCancel, true);
    ownerWindow.removeEventListener("blur", onWindowBlur);
    ownerDocument.removeEventListener("keydown", onKeyDown, true);
  };

  const finishSession = (commit: boolean): void => {
    const current = session;
    if (!current) return;
    session = null;
    detachWindowListeners();

    if (!current.active) return;

    resetButtonStyles(current);
    if (disposed) return;
    armClickSuppression();
    options.onDragEnd(
      commit
        ? {
            draggedId: current.draggedId,
            fromIndex: current.fromIndex,
            targetIndex: current.targetIndex,
          }
        : null,
    );
  };

  const activateSession = (current: DragSession): void => {
    current.active = true;
    options.onDragStart();
    root.dataset.railQuotaDragging = "true";
    current.draggedButton.dataset.railQuotaDragging = "true";
    if (ownerDocument.body) {
      current.previousBodyUserSelect = ownerDocument.body.style.userSelect;
      ownerDocument.body.style.userSelect = "none";
    }
    try {
      current.draggedButton.setPointerCapture?.(current.pointerId);
    } catch {
      /* Ignore synthetic pointer events where capture is unavailable. */
    }
    for (const button of current.buttons) {
      if (button === current.draggedButton) {
        button.style.zIndex = "2";
        button.style.cursor = "grabbing";
        button.style.background = RAIL_ICON_HOVER_BACKGROUND;
        button.style.color = RAIL_ICON_HOVER_COLOR;
        button.style.boxShadow = "0 4px 12px rgba(0, 0, 0, 0.18)";
        button.style.transition = "box-shadow 120ms ease";
      } else {
        button.style.transition = "transform 150ms cubic-bezier(0.2, 0, 0, 1)";
      }
    }
  };

  const onPointerMove = (event: PointerEvent): void => {
    const current = session;
    if (!current || eventPointerId(event) !== current.pointerId) return;
    const clientX = eventCoord(event.clientX);
    const clientY = eventCoord(event.clientY);

    if (!current.active) {
      const deltaX = Math.abs(clientX - current.startX);
      const deltaY = Math.abs(clientY - current.startY);
      const primary = current.axis === "x" ? deltaX : deltaY;
      const cross = current.axis === "x" ? deltaY : deltaX;
      if (primary < DRAG_THRESHOLD_PX || primary < cross) return;
      activateSession(current);
    }

    event.preventDefault();
    applyDragTransforms(current, current.axis === "x" ? clientX : clientY);
  };

  const onPointerUp = (event: PointerEvent): void => {
    const current = session;
    if (!current || eventPointerId(event) !== current.pointerId) return;
    finishSession(true);
  };

  const onPointerCancel = (event: PointerEvent): void => {
    const current = session;
    if (!current || eventPointerId(event) !== current.pointerId) return;
    finishSession(false);
  };

  const onWindowBlur = (): void => {
    finishSession(false);
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (!session?.active || event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    finishSession(false);
  };

  const onPointerDown = (event: PointerEvent): void => {
    if (disposed || session) return;
    if (event.isPrimary === false) return;
    if (typeof event.button === "number" && event.button !== 0) return;
    const target = event.target instanceof Element ? event.target : null;
    const button = target?.closest<HTMLButtonElement>(RAIL_BUTTON_SELECTOR);
    if (!button || !root.contains(button)) return;
    const draggedId = button.dataset.railQuotaHarness;
    if (!draggedId) return;

    const buttons = [...root.querySelectorAll<HTMLButtonElement>(RAIL_BUTTON_SELECTOR)];
    if (buttons.length < 2) return;
    const fromIndex = buttons.indexOf(button);
    if (fromIndex < 0) return;

    const axis = dragAxis(root);
    const { initialCenters, stepPx } = measureLayout(buttons, axis);
    session = {
      pointerId: eventPointerId(event),
      startX: eventCoord(event.clientX),
      startY: eventCoord(event.clientY),
      axis,
      draggedButton: button,
      draggedId,
      buttons,
      fromIndex,
      initialCenters,
      stepPx,
      active: false,
      targetIndex: fromIndex,
      previousBodyUserSelect: ownerDocument.body?.style.userSelect ?? "",
    };

    ownerWindow.addEventListener("pointermove", onPointerMove, true);
    ownerWindow.addEventListener("pointerup", onPointerUp, true);
    ownerWindow.addEventListener("pointercancel", onPointerCancel, true);
    ownerWindow.addEventListener("blur", onWindowBlur);
    ownerDocument.addEventListener("keydown", onKeyDown, true);
  };

  root.addEventListener("pointerdown", onPointerDown);

  return {
    get isDragging() {
      return Boolean(session?.active);
    },
    consumeSuppressedClick() {
      if (!suppressClick) return false;
      suppressClick = false;
      clearSuppressClickTimer();
      return true;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      finishSession(false);
      clearSuppressClickTimer();
      suppressClick = false;
      root.removeEventListener("pointerdown", onPointerDown);
    },
  };
}
