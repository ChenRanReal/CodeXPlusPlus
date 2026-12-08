import { describe, expect, it } from "vitest";
import { summarizeTaskBoard } from "../../src/settings/task-board-summary.js";
import {
  placeTaskBoardWindow,
  readTaskBoardWindowBounds,
  TASK_BOARD_WINDOW_NAME,
  taskBoardWindowBoundsFrom,
  taskBoardWindowFeatures,
} from "../../src/settings/task-board-window.js";

describe("summarizeTaskBoard", () => {
  it("counts attention separately from ordinary running work", () => {
    const summary = summarizeTaskBoard([
      { state: "pending" },
      { state: "pending" },
      { state: "running", run: { status: "running" } },
      { state: "running", run: { status: "failed" } },
      { state: "running", run: { status: "needsInput" } },
      { state: "running", run: { status: "awaitingApproval" } },
      { state: "running" },
      { state: "review", run: { status: "completed" } },
      { state: "done" },
      { state: "cancelled", run: { status: "cancelled" } },
    ]);

    expect(summary).toEqual({
      pending: 2,
      running: 5,
      review: 1,
      done: 1,
      attention: 5,
      quietRunning: 1,
    });
  });

  it("hides the attention count when nothing needs a person", () => {
    expect(
      summarizeTaskBoard([{ state: "running", run: { status: "running" } }, { state: "done" }]),
    ).toMatchObject({ attention: 0, quietRunning: 1, running: 1, done: 1 });
  });
});

describe("task board window bounds", () => {
  it("uses the auxiliary window name Desktop allows", () => {
    expect(TASK_BOARD_WINDOW_NAME).toBe(
      "codex-renderer-window:presentationAudience:codexhost-task-board",
    );
  });

  it("moves a reopened window back to the saved bounds", () => {
    const calls: string[] = [];
    placeTaskBoardWindow(
      {
        moveTo: (x, y) => calls.push(`move ${x},${y}`),
        resizeTo: (width, height) => calls.push(`resize ${width}x${height}`),
      },
      { left: -1920, top: 40, width: 1200, height: 800 },
    );
    expect(calls).toEqual(["move -1920,40", "resize 1200x800"]);
    placeTaskBoardWindow({ moveTo: () => calls.push("move") }, undefined);
    expect(calls).toEqual(["move -1920,40", "resize 1200x800"]);
  });

  it("restores a window placed on a monitor left of the primary screen", () => {
    const raw = JSON.stringify({ left: -1920, top: 40, width: 1200, height: 800 });
    expect(readTaskBoardWindowBounds(raw)).toEqual({
      left: -1920,
      top: 40,
      width: 1200,
      height: 800,
    });
    expect(taskBoardWindowFeatures(readTaskBoardWindowBounds(raw))).toBe(
      "popup=yes,resizable=yes,width=1200,height=800,left=-1920,top=40",
    );
  });

  it("drops incomplete or oversized bounds", () => {
    expect(readTaskBoardWindowBounds("{")).toBeUndefined();
    expect(
      readTaskBoardWindowBounds(JSON.stringify({ left: 0, top: 0, width: 100, height: 800 })),
    ).toBeUndefined();
    expect(
      taskBoardWindowBoundsFrom({ screenX: 10, screenY: 20, outerWidth: 900, outerHeight: 700 }),
    ).toEqual({ left: 10, top: 20, width: 900, height: 700 });
  });
});
