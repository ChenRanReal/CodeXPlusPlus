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

import type { TraeRolloutTurn } from "./rollout-outcomes.js";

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
  readonly #outcomes = new Map<string, HostItemOutcome>();
  readonly #settled = new Set<string>();
  readonly #observedIds = new Set<string>();
  readonly #turnId: HostTurnId;
  #textId: string | undefined;
  #explicitTurnId: string | undefined;
  #key: string | undefined;

  constructor(
    turnId: string,
    readonly emit: (event: HostEvent) => void,
  ) {
    this.#turnId = hostTurnIdSchema.parse(turnId);
  }

  get explicitTurnId(): string | undefined {
    return this.#explicitTurnId;
  }

  get observedIds(): ReadonlySet<string> {
    return this.#observedIds;
  }

  get nativeTurnKey(): string | undefined {
    return this.#explicitTurnId ?? this.#key;
  }

  observe(notification: SessionNotification): void {
    const update = notification.update as unknown as Record<string, unknown>;
    const rawInput = isRecord(update.rawInput) ? update.rawInput : undefined;
    const rawOutput = isRecord(update.rawOutput) ? update.rawOutput : undefined;
    if (typeof rawInput?.turnId === "string" && rawInput.turnId.trim()) {
      this.#explicitTurnId ??= rawInput.turnId;
      this.#observedIds.add(rawInput.turnId);
    }
    if (typeof rawOutput?.turn_id === "string" && rawOutput.turn_id.trim()) {
      this.#observedIds.add(rawOutput.turn_id);
    }
    if (typeof update.messageId === "string" && update.messageId.trim()) {
      this.#observedIds.add(update.messageId);
    }
    if (typeof update.toolCallId === "string" && update.toolCallId.trim()) {
      this.#observedIds.add(update.toolCallId);
    }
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
    const reported = reportedToolOutcome(update.status);
    if (reported) this.#completeStored(toolCallId, item, reported);
  }

  finish(outcome: HostItemOutcome = { status: "succeeded" }): void {
    this.#finishText(outcome);
    this.#settleOpenTools(outcome);
  }

  snapshots(outcome: HostItemOutcome): HostItemSnapshot[] {
    this.finish(outcome);
    return [...this.#items.entries()].map(([key, item]) => ({
      item: { ...item },
      outcome: this.#outcomes.get(key) ?? outcome,
    }));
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
    const key = this.#textId;
    const item = key ? this.#items.get(key) : undefined;
    if (!key || !item) return;
    this.#completeStored(key, item, outcome);
    this.#textId = undefined;
  }

  /**
   * TRAE can return from a prompt while a command is still open. The host
   * rejects that turn and closes the session, so a scheduled run dies on the
   * generic execution failure. Close the card here and keep TRAE's own turn result.
   */
  #settleOpenTools(turnOutcome: HostItemOutcome): void {
    for (const [key, item] of this.#items) {
      if (item.type !== "commandExecution" && item.type !== "toolExecution") continue;
      this.#completeStored(key, item, unfinishedToolOutcome(item, turnOutcome));
    }
  }

  #completeStored(key: string, item: HostItem, outcome: HostItemOutcome): void {
    if (this.#settled.has(key)) return;
    this.#settled.add(key);
    this.#outcomes.set(key, outcome);
    this.emit({
      type: "item.completed",
      turnId: this.#turnId,
      snapshot: { item: { ...item }, outcome },
    });
  }
}

function reportedToolOutcome(status: unknown): HostItemOutcome | undefined {
  if (status === "completed") return { status: "succeeded" };
  if (status === "failed") {
    return {
      status: "failed",
      error: { code: "nativeFailure", message: "TRAE tool failed", retryable: false },
    };
  }
  if (status === "cancelled" || status === "canceled") {
    return { status: "cancelled", reason: "TRAE tool cancelled" };
  }
  return undefined;
}

function unfinishedToolOutcome(item: HostItem, turnOutcome: HostItemOutcome): HostItemOutcome {
  if (turnOutcome.status !== "succeeded") return { status: "cancelled", reason: "TRAE turn ended" };
  const exitCode = item.type === "commandExecution" ? item.exitCode : undefined;
  if (exitCode === 0) return { status: "succeeded" };
  if (typeof exitCode === "number") {
    return {
      status: "failed",
      error: { code: "nativeFailure", message: "TRAE tool failed", retryable: false },
    };
  }
  return { status: "cancelled", reason: "TRAE ended the turn before this tool finished" };
}

/** Restores ACP items, using the latest correlated native turn as the source of terminal status. */
export function traeHistory(
  sessionId: string,
  notifications: readonly SessionNotification[],
  rolloutTurns?: ReadonlyMap<string, TraeRolloutTurn | null>,
  knownTurnRefs?: readonly NativeTurnRef[],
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
    else if (update.sessionUpdate === "user_message_chunk" && messageId) current = messageId;
    else if (!current && messageId) current = messageId;
    if (!current) continue;
    const group = groups.get(current);
    if (group) group.push(notification);
    else {
      groups.set(current, [notification]);
      order.push(current);
    }
  }
  const availableKnownKeys = new Set(
    (knownTurnRefs ?? [])
      .filter((ref) => ref.harnessId === "trae-cli" && ref.nativeSessionId === sessionId)
      .map((ref) => ref.nativeTurnKey),
  );
  const usedKeys = new Set<string>();
  return order.map((key) => {
    const output = new TraeTurnOutput(key, () => undefined);
    let latest = rolloutTurns?.get(key);
    let initial = latest;
    let liveKey: string | undefined;
    let userText = "";
    for (const notification of groups.get(key) ?? []) {
      output.observe(notification);
      const update = notification.update as unknown as Record<string, unknown>;
      if (update.sessionUpdate === "user_message_chunk") {
        const content = isRecord(update.content) ? update.content : undefined;
        if (typeof content?.text === "string") userText += content.text;
      } else {
        const candidate = traeTurnKey(update);
        if (candidate) liveKey ??= candidate;
      }
      const rawOutput = isRecord(update.rawOutput) ? update.rawOutput : undefined;
      for (const id of [
        traeTurnKey(update),
        rawOutput?.turn_id,
        update.messageId,
        update.toolCallId,
      ]) {
        const turn = typeof id === "string" ? rolloutTurns?.get(id) : undefined;
        if (turn && (!latest || turn.order > latest.order)) latest = turn;
        if (turn && (!initial || turn.order < initial.order)) initial = turn;
      }
    }
    let resolvedKey = key;
    if (availableKnownKeys.has(key) && !usedKeys.has(key)) {
      resolvedKey = key;
    } else if (liveKey && availableKnownKeys.has(liveKey) && !usedKeys.has(liveKey)) {
      resolvedKey = liveKey;
    }
    usedKeys.add(resolvedKey);
    const nativeTurnRef: NativeTurnRef = nativeTurnRefSchema.parse({
      harnessId: "trae-cli",
      nativeSessionId: sessionId,
      nativeTurnKey: resolvedKey,
      formatVersion: 1,
    });
    const inputText = initial?.input ?? (userText || undefined);
    return {
      nativeTurnRef,
      input: inputText ? [{ type: "text", text: inputText }] : [],
      items: output.snapshots({ status: "succeeded" }),
      outcome: latest?.outcome ?? {
        status: "unknown" as const,
        reason: "TRAE native rollout did not confirm how the turn ended",
        expectsTerminalRecord: true,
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
