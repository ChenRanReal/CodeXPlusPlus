import type { SessionNotification } from "@agentclientprotocol/sdk";
import { describe, expect, it } from "vitest";

import type { HostEvent } from "@codexhost/harness-adapter";

import { TraeTurnOutput } from "../src/projection.js";

function notification(update: Record<string, unknown>): SessionNotification {
  return { sessionId: "session-1", update } as SessionNotification;
}

function eventsFor(updates: Record<string, unknown>[]): HostEvent[] {
  const events: HostEvent[] = [];
  const output = new TraeTurnOutput("turn-1", (event) => events.push(event));
  for (const update of updates) output.observe(notification(update));
  output.finish({ status: "succeeded" });
  return events;
}

describe("TraeTurnOutput", () => {
  it("closes a command that is still open when TRAE ends the turn", () => {
    const events = eventsFor([
      {
        sessionUpdate: "tool_call",
        toolCallId: "call-1",
        status: "in_progress",
        rawInput: { command: "git status" },
      },
    ]);

    expect(events.map((event) => event.type)).toEqual(["item.started", "item.completed"]);
    expect(events[1]).toMatchObject({
      type: "item.completed",
      snapshot: {
        item: { type: "commandExecution", command: "git status" },
        outcome: {
          status: "cancelled",
          reason: "TRAE ended the turn before this tool finished",
        },
      },
    });
  });

  it("keeps a command that already reported its exit code", () => {
    const events = eventsFor([
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "call-1",
        status: "in_progress",
        rawInput: { command: "git status" },
        rawOutput: { exit_code: 0, aggregated_output: "clean\n" },
      },
    ]);

    expect(events.filter((event) => event.type === "item.completed")).toMatchObject([
      {
        snapshot: {
          item: { output: "clean\n", exitCode: 0 },
          outcome: { status: "succeeded" },
        },
      },
    ]);
  });

  it("does not complete a reported tool twice", () => {
    const events = eventsFor([
      {
        sessionUpdate: "tool_call",
        toolCallId: "call-1",
        status: "completed",
        title: "read file",
        rawInput: {},
      },
    ]);

    expect(events.filter((event) => event.type === "item.completed")).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({
      snapshot: { outcome: { status: "succeeded" } },
    });
  });

  it("records a cancelled tool without replacing it when the turn ends", () => {
    const events: HostEvent[] = [];
    const output = new TraeTurnOutput("turn-1", (event) => events.push(event));
    output.observe(
      notification({
        sessionUpdate: "tool_call",
        toolCallId: "call-1",
        status: "cancelled",
        title: "read file",
        rawInput: {},
      }),
    );
    output.finish({ status: "cancelled" });

    expect(events.filter((event) => event.type === "item.completed")).toMatchObject([
      { snapshot: { outcome: { status: "cancelled", reason: "TRAE tool cancelled" } } },
    ]);
    expect(output.snapshots({ status: "cancelled" })[0]).toMatchObject({
      outcome: { status: "cancelled", reason: "TRAE tool cancelled" },
    });
  });
});
