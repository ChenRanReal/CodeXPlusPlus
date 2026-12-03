import type { SessionNotification, ToolCallContent } from "@agentclientprotocol/sdk";
import { createTwoFilesPatch } from "diff";
import type {
  HostEvent,
  HostFileChange,
  HostItem,
  HostItemOutcome,
  HostItemSnapshot,
  HostTurnSnapshot,
} from "@codexhost/harness-adapter";
import {
  hostItemIdSchema,
  hostTurnIdSchema,
  jsonValueSchema,
  nativeTurnRefSchema,
  type HostTurnId,
  type NativeTurnRef,
} from "@codexhost/shared-contracts";

const OUTPUT_LIMIT = 100_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function traeTurnKey(update: Record<string, unknown>): string | undefined {
  const raw = isRecord(update.rawInput) ? update.rawInput : undefined;
  if (typeof raw?.turnId === "string" && raw.turnId.trim()) return raw.turnId;
  if (typeof update.messageId === "string" && update.messageId.trim()) return update.messageId;
  return undefined;
}

function commandText(update: Record<string, unknown>): string | undefined {
  const raw = isRecord(update.rawInput) ? update.rawInput : undefined;
  return typeof raw?.command === "string" ? raw.command : undefined;
}

function commandOutput(update: Record<string, unknown>): { text: string; exitCode: number | null } {
  const raw = isRecord(update.rawOutput) ? update.rawOutput : {};
  const text =
    (typeof raw.aggregated_output === "string" && raw.aggregated_output) ||
    (typeof raw.formatted_output === "string" && raw.formatted_output) ||
    (typeof raw.stderr === "string" && raw.stderr) ||
    "";
  const exitCode = typeof raw.exit_code === "number" ? raw.exit_code : null;
  return { text: text.slice(0, OUTPUT_LIMIT), exitCode };
}

function fileChanges(content: ToolCallContent[] | null | undefined): HostFileChange[] {
  if (!content) return [];
  const changes: HostFileChange[] = [];
  for (const entry of content) {
    if (entry.type !== "diff" || entry.oldText === entry.newText) continue;
    const kind = entry.oldText == null ? "add" : "update";
    const unifiedDiff = createTwoFilesPatch(
      kind === "add" ? "/dev/null" : entry.path,
      entry.path,
      entry.oldText ?? "",
      entry.newText,
      undefined,
      undefined,
      { timeout: 100 },
    );
    if (unifiedDiff) changes.push({ path: entry.path, kind, unifiedDiff });
  }
  return changes;
}

export class TraeTurnOutput {
  readonly #items = new Map<string, HostItem>();
  readonly #turnId: HostTurnId;
  #textId: string | undefined;
  #key: string | undefined;

  constructor(
    turnId: string,
    readonly emit: (event: HostEvent) => void,
  ) {
    this.#turnId = hostTurnIdSchema.parse(turnId);
  }

  get nativeTurnKey(): string | undefined {
    return this.#key;
  }

  observe(notification: SessionNotification): void {
    const update = notification.update as unknown as Record<string, unknown>;
    const key = traeTurnKey(update);
    if (key) this.#key ??= key;
    const kind = update.sessionUpdate;
    if (kind === "agent_message_chunk" || kind === "agent_thought_chunk") {
      const content = isRecord(update.content) ? update.content : undefined;
      const text = typeof content?.text === "string" ? content.text : "";
      if (!text) return;
      this.#appendText(kind === "agent_message_chunk" ? "agentMessage" : "reasoning", text);
      return;
    }
    if (kind !== "tool_call" && kind !== "tool_call_update") return;
    const toolCallId = typeof update.toolCallId === "string" ? update.toolCallId : undefined;
    if (!toolCallId) return;
    const command = commandText(update);
    let item = this.#items.get(toolCallId);
    if (!item) {
      this.#finishText();
      item = command
        ? {
            type: "commandExecution",
            itemId: hostItemIdSchema.parse(`trae-${this.#turnId}-${toolCallId}`),
            command,
            ...(isRecord(update.rawInput) && typeof update.rawInput.cwd === "string"
              ? { cwd: update.rawInput.cwd }
              : {}),
          }
        : {
            type: "toolExecution",
            itemId: hostItemIdSchema.parse(`trae-${this.#turnId}-${toolCallId}`),
            toolName:
              (typeof update.title === "string" && update.title) ||
              (typeof update.kind === "string" && update.kind) ||
              "TRAE tool",
            arguments: jsonValueSchema.safeParse(update.rawInput ?? {}).data ?? {},
          };
      this.#items.set(toolCallId, item);
      this.emit({ type: "item.started", turnId: this.#turnId, item: { ...item } });
    }
    if (item.type === "commandExecution") {
      const output = commandOutput(update);
      if (output.text) item.output = output.text;
      if (output.exitCode !== null) item.exitCode = output.exitCode;
    }
    const changes = fileChanges(update.content as ToolCallContent[] | undefined);
    if (changes.length > 0) {
      const change = {
        type: "fileChange" as const,
        itemId: hostItemIdSchema.parse(`trae-${this.#turnId}-${toolCallId}-diff`),
        changes,
        sourceItemIds: [item.itemId],
      };
      this.emit({ type: "item.started", turnId: this.#turnId, item: change });
      this.emit({
        type: "item.completed",
        turnId: this.#turnId,
        snapshot: { item: change, outcome: { status: "succeeded" } },
      });
    }
    if (update.status === "completed" || update.status === "failed") {
      const outcome: HostItemOutcome =
        update.status === "failed"
          ? {
              status: "failed",
              error: { code: "nativeFailure", message: "TRAE tool failed", retryable: false },
            }
          : { status: "succeeded" };
      this.emit({
        type: "item.completed",
        turnId: this.#turnId,
        snapshot: { item: { ...item }, outcome },
      });
    }
  }

  finish(outcome: HostItemOutcome = { status: "succeeded" }): void {
    this.#finishText(outcome);
  }

  snapshots(outcome: HostItemOutcome): HostItemSnapshot[] {
    this.#finishText(outcome);
    return [...this.#items.values()].map((item) => ({ item: { ...item }, outcome }));
  }

  #appendText(type: "agentMessage" | "reasoning", text: string): void {
    const existing = this.#textId ? this.#items.get(this.#textId) : undefined;
    if (
      existing &&
      (existing.type === "agentMessage" || existing.type === "reasoning") &&
      existing.type === type
    ) {
      existing.text += text;
      this.emit({
        type: "item.updated",
        turnId: this.#turnId,
        itemId: existing.itemId,
        update: { type: "text.append", text },
      });
      return;
    }
    this.#finishText();
    const item: HostItem = {
      type,
      itemId: hostItemIdSchema.parse(`trae-${this.#turnId}-text-${this.#items.size}`),
      text,
    };
    this.#textId = item.itemId;
    this.#items.set(item.itemId, item);
    this.emit({ type: "item.started", turnId: this.#turnId, item: { ...item } });
  }

  #finishText(outcome: HostItemOutcome = { status: "succeeded" }): void {
    const item = this.#textId ? this.#items.get(this.#textId) : undefined;
    if (!item) return;
    this.emit({
      type: "item.completed",
      turnId: this.#turnId,
      snapshot: { item: { ...item }, outcome },
    });
    this.#textId = undefined;
  }
}

export function traeHistory(
  sessionId: string,
  notifications: readonly SessionNotification[],
): HostTurnSnapshot[] {
  const groups = new Map<string, SessionNotification[]>();
  const order: string[] = [];
  let current: string | undefined;
  for (const notification of notifications) {
    const update = notification.update as unknown as Record<string, unknown>;
    const turnId =
      isRecord(update.rawInput) && typeof update.rawInput.turnId === "string"
        ? update.rawInput.turnId
        : undefined;
    const messageId = typeof update.messageId === "string" ? update.messageId : undefined;
    if (turnId) current = turnId;
    else if (!current && messageId) current = messageId;
    if (!current) continue;
    const group = groups.get(current);
    if (group) group.push(notification);
    else {
      groups.set(current, [notification]);
      order.push(current);
    }
  }
  return order.map((key) => {
    const output = new TraeTurnOutput(key, () => undefined);
    for (const notification of groups.get(key) ?? []) output.observe(notification);
    const nativeTurnRef: NativeTurnRef = nativeTurnRefSchema.parse({
      harnessId: "trae-cli",
      nativeSessionId: sessionId,
      nativeTurnKey: key,
      formatVersion: 1,
    });
    return {
      nativeTurnRef,
      input: [],
      items: output.snapshots({ status: "succeeded" }),
      outcome: {
        status: "unknown" as const,
        reason: "TRAE replay does not include the turn result",
      },
    };
  });
}

export function traeTurnRef(sessionId: string, nativeTurnKey: string): NativeTurnRef {
  return nativeTurnRefSchema.parse({
    harnessId: "trae-cli",
    nativeSessionId: sessionId,
    nativeTurnKey,
    formatVersion: 1,
  });
}
