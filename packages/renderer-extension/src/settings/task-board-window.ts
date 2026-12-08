export interface TaskBoardWindowBounds {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export const TASK_BOARD_WINDOW_BOUNDS_KEY = "codexhost.task-board-window";

/**
 * Desktop denies `window.open` unless the target name is an auxiliary renderer
 * window. The task board reuses the presentation-audience name with a fixed session.
 */
export const TASK_BOARD_WINDOW_NAME =
  "codex-renderer-window:presentationAudience:" + encodeURIComponent("codexhost-task-board");

function inRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

/** Accept virtual-desktop coordinates, including a monitor to the left of the primary screen. */
export function readTaskBoardWindowBounds(raw: string | null): TaskBoardWindowBounds | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as Partial<TaskBoardWindowBounds>;
    if (
      !inRange(parsed.left, -16_000, 32_000) ||
      !inRange(parsed.top, -16_000, 32_000) ||
      !inRange(parsed.width, 640, 3840) ||
      !inRange(parsed.height, 480, 2160)
    )
      return undefined;
    return { left: parsed.left, top: parsed.top, width: parsed.width, height: parsed.height };
  } catch {
    return undefined;
  }
}

export function taskBoardWindowBoundsFrom(view: {
  screenX: number;
  screenY: number;
  outerWidth: number;
  outerHeight: number;
}): TaskBoardWindowBounds | undefined {
  return readTaskBoardWindowBounds(
    JSON.stringify({
      left: view.screenX,
      top: view.screenY,
      width: view.outerWidth,
      height: view.outerHeight,
    }),
  );
}

export function placeTaskBoardWindow(
  view: { moveTo?(x: number, y: number): void; resizeTo?(width: number, height: number): void },
  bounds: TaskBoardWindowBounds | undefined,
): void {
  if (!bounds) return;
  try {
    view.moveTo?.(bounds.left, bounds.top);
    view.resizeTo?.(bounds.width, bounds.height);
  } catch {
    // Desktop can reject the move. The window stays where it was created.
  }
}

export function taskBoardWindowFeatures(bounds?: TaskBoardWindowBounds): string {
  const width = bounds?.width ?? 1180;
  const height = bounds?.height ?? 760;
  const placement = bounds ? `,left=${bounds.left},top=${bounds.top}` : "";
  return `popup=yes,resizable=yes,width=${width},height=${height}${placement}`;
}
