/** One piece of a model reply after Trae's SSE has been read. */
export type ChatPart =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "reasoning"; readonly text: string }
  | { readonly type: "tool"; readonly name: string; readonly arguments: string }
  | { readonly type: "error"; readonly message: string }
  | { readonly type: "usage"; readonly inputTokens: number; readonly outputTokens: number };

const ANSWER_EVENTS = new Set([
  "",
  "output",
  "message",
  "delta",
  "content",
  "text",
  "answer",
  "chunk",
  "output_delta",
  "message_delta",
]);

const FINISH_EVENTS = new Set(["done", "response_done", "stream_done"]);

/** The pieces of an indexed tool call carried by Trae's function_call frames. */
interface PendingToolCall {
  name: string;
  arguments: string;
}

function eventName(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/gu, "$1_$2")
    .replace(/[^A-Za-z0-9]+/gu, "_")
    .toLowerCase()
    .replace(/^_|_$/gu, "");
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function textField(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === "string" ? value : "";
}

/** Read Trae SSE frames from decoded text chunks. */
export async function* parseTraeSse(chunks: AsyncIterable<string>): AsyncGenerator<ChatPart> {
  let buffer = "";
  let event = "";
  let data: string[] = [];
  const nativeTools = new Map<number, PendingToolCall>();
  const flush = function* (): Generator<ChatPart> {
    if (data.length === 0) return;
    const raw = data.join("\n");
    data = [];
    const name = eventName(event);
    event = "";
    if (raw === "[DONE]") {
      yield* finishNativeTools(nativeTools);
      return;
    }
    let parsed: unknown = raw;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      parsed = raw;
    }
    yield* partsFromEvent(name, parsed, nativeTools);
    if (FINISH_EVENTS.has(name)) yield* finishNativeTools(nativeTools);
  };
  for await (const chunk of chunks) {
    buffer += chunk;
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const line = buffer.slice(0, newline).replace(/\r$/u, "");
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
      if (!line) {
        yield* flush();
        continue;
      }
      if (line.startsWith(":")) continue;
      if (line.startsWith("event:")) {
        yield* flush();
        event = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        data.push(line.slice(5).trimStart());
      }
    }
  }
  if (buffer.startsWith("data:")) data.push(buffer.slice(5).trimStart());
  yield* flush();
  yield* finishNativeTools(nativeTools);
}

/** Decodes one Trae SSE frame and accumulates any native tool deltas. */
function* partsFromEvent(
  name: string,
  data: unknown,
  nativeTools: Map<number, PendingToolCall>,
): Generator<ChatPart> {
  const record = asRecord(data) ?? {};
  if (
    name === "error" ||
    (name !== "output" && record.code && record.message && !record.response)
  ) {
    const nestedError = asRecord(record.error);
    const message =
      textField(record, "message") ||
      textField(record, "msg") ||
      (nestedError ? textField(nestedError, "message") : "") ||
      (typeof data === "string" && data.trim() ? data.trim() : "") ||
      "Trae 返回了错误";
    yield {
      type: "error",
      message,
    };
    return;
  }
  if (name === "token_usage" || FINISH_EVENTS.has(name)) {
    const usage = usageOf(asRecord(record.usage) ?? record);
    if (usage) yield usage;
    return;
  }
  if (!ANSWER_EVENTS.has(name)) return;
  const delta = asRecord(record.delta);
  const reasoning =
    textField(record, "reasoning_content") ||
    textField(record, "reasoning") ||
    (delta ? textField(delta, "reasoning_content") || textField(delta, "reasoning") : "");
  if (reasoning) yield { type: "reasoning", text: reasoning };
  let text = textField(record, "response") || textField(record, "content");
  if (!text && delta) text = textField(delta, "content");
  if (!text && typeof record.delta === "string") text = record.delta;
  if (/^(Building prompt:|Completed building prompt)/u.test(text)) text = "";
  if (text) yield { type: "text", text };
  const calls = record.tool_calls ?? delta?.tool_calls;
  if (Array.isArray(calls)) {
    for (const call of calls) {
      const item = asRecord(call);
      const fn = asRecord(item?.function_call) ?? asRecord(item?.function);
      if (fn && typeof item?.index === "number") {
        appendNativeTool(nativeTools, item.index, fn);
        continue;
      }
      const tool = toolFromNative(call);
      if (tool) yield tool;
    }
  }
  const usage = usageOf(asRecord(record.usage));
  if (usage) yield usage;
}

/** Reads a tool call that arrives as one complete frame. */
function toolFromNative(value: unknown): ChatPart | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const fn = asRecord(record.function_call) ?? asRecord(record.function) ?? record;
  const name = textField(fn, "name");
  if (!name) return undefined;
  const args = fn.arguments ?? fn.input;
  return {
    type: "tool",
    name,
    arguments: typeof args === "string" ? args : JSON.stringify(args ?? {}),
  };
}

/** Trae can carry argument deltas or cumulative arguments under the same index. */
function appendNativeTool(
  nativeTools: Map<number, PendingToolCall>,
  index: number,
  fn: Record<string, unknown>,
): void {
  const pending = nativeTools.get(index) ?? { name: "", arguments: "" };
  pending.name = textField(fn, "name") || pending.name;
  const partial = textField(fn, "partial_arguments");
  const args = textField(fn, "arguments");
  if (partial) {
    pending.arguments += partial;
  } else if (args.trimStart().startsWith("{") && args.startsWith(pending.arguments)) {
    pending.arguments = args;
  } else {
    pending.arguments += args;
  }
  nativeTools.set(index, pending);
}

/** Emits each native call once, after all of its argument deltas have arrived. */
function* finishNativeTools(nativeTools: Map<number, PendingToolCall>): Generator<ChatPart> {
  for (const pending of nativeTools.values()) {
    if (pending.name) {
      yield { type: "tool", name: pending.name, arguments: pending.arguments || "{}" };
    }
  }
  nativeTools.clear();
}

function usageOf(record: Record<string, unknown> | undefined): ChatPart | undefined {
  if (!record) return undefined;
  const input = numberField(record, "prompt_tokens", "input_tokens");
  const output = numberField(record, "completion_tokens", "output_tokens");
  if (!input && !output) return undefined;
  return { type: "usage", inputTokens: input, outputTokens: output };
}

function numberField(record: Record<string, unknown>, ...keys: readonly string[]): number {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return 0;
}

const TOOL_OPEN = "<tool_call>";
const TOOL_CLOSE = "</tool_call>";

/**
 * Hold back a partial `<tool_call>` tag and emit completed calls separately
 * from the surrounding answer text.
 */
export async function* splitToolCalls(parts: AsyncIterable<ChatPart>): AsyncGenerator<ChatPart> {
  let pending = "";
  for await (const part of parts) {
    if (part.type !== "text") {
      yield* flushPending(pending, false);
      pending = "";
      yield part;
      continue;
    }
    pending += part.text;
    const emitted = drainTools(pending, false);
    pending = emitted.rest;
    yield* emitted.parts;
  }
  yield* flushPending(pending, true);
}

function* flushPending(pending: string, end: boolean): Generator<ChatPart> {
  const emitted = drainTools(pending, end);
  yield* emitted.parts;
  if (emitted.rest) yield { type: "text", text: emitted.rest };
}

function drainTools(input: string, end: boolean): { parts: ChatPart[]; rest: string } {
  const parts: ChatPart[] = [];
  let rest = input;
  for (;;) {
    const open = rest.indexOf(TOOL_OPEN);
    if (open < 0) {
      const keep = end ? 0 : tailLength(rest);
      if (rest.length > keep) {
        parts.push({ type: "text", text: rest.slice(0, rest.length - keep) });
        rest = rest.slice(rest.length - keep);
      }
      return { parts, rest };
    }
    if (open > 0) parts.push({ type: "text", text: rest.slice(0, open) });
    const close = rest.indexOf(TOOL_CLOSE, open + TOOL_OPEN.length);
    if (close < 0) return { parts, rest: rest.slice(open) };
    const raw = rest.slice(open + TOOL_OPEN.length, close).trim();
    const tool = toolFromMarkup(raw);
    if (tool) parts.push(tool);
    else parts.push({ type: "text", text: rest.slice(open, close + TOOL_CLOSE.length) });
    rest = rest.slice(close + TOOL_CLOSE.length);
  }
}

function tailLength(value: string): number {
  const max = Math.min(value.length, TOOL_OPEN.length - 1);
  for (let size = max; size > 0; size -= 1) {
    if (TOOL_OPEN.startsWith(value.slice(value.length - size))) return size;
  }
  return 0;
}

function toolFromMarkup(raw: string): ChatPart | undefined {
  try {
    const parsed = JSON.parse(raw) as unknown;
    const record = asRecord(parsed);
    if (!record) return undefined;
    const name = textField(record, "name");
    if (!name) return undefined;
    const args = record.arguments ?? record.input ?? {};
    return {
      type: "tool",
      name,
      arguments: typeof args === "string" ? args : JSON.stringify(args),
    };
  } catch {
    return undefined;
  }
}
