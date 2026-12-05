import { randomBytes } from "node:crypto";

import type { ChatPart } from "./events.js";

export interface ChatTool {
  readonly name: string;
  readonly description?: string;
  readonly parameters?: unknown;
}

export interface ChatMessage {
  readonly role: "system" | "user" | "assistant";
  readonly content: string;
}

export interface ChatRequest {
  readonly model: string;
  readonly messages: readonly ChatMessage[];
  readonly tools: readonly ChatTool[];
  readonly maxTokens?: number;
  /** False when the client asked for one JSON message. Otherwise the reply is SSE. */
  readonly stream: boolean;
}

const TOOL_INSTRUCTION = [
  "When a tool is required, call it by writing exactly one block and no other text around that block:",
  '<tool_call>{"name":"TOOL_NAME","arguments":{}}</tool_call>',
  "The arguments object must match the tool's parameters. Do not use markdown fences.",
].join("\n");

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function blockText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .map((block) => {
      const record = asRecord(block);
      if (!record) return "";
      if (
        (record.type === "text" || record.type === "input_text" || record.type === "output_text") &&
        typeof record.text === "string"
      ) {
        return record.text;
      }
      return "";
    })
    .filter(Boolean)
    .join("");
}

/** Turn one Anthropic Messages body into the chat the Trae client sends. */
export function anthropicToChat(body: unknown): ChatRequest {
  const record = asRecord(body);
  if (!record) throw new Error("请求体不是 JSON 对象");
  const model = typeof record.model === "string" ? record.model.trim() : "";
  if (!model) throw new Error("请求缺少模型");
  const tools = readTools(record.tools);
  const messages: ChatMessage[] = [];
  const system = blockText(record.system);
  const preface = [system, tools.length > 0 ? TOOL_INSTRUCTION : ""].filter(Boolean).join("\n\n");
  if (preface) messages.push({ role: "system", content: preface });
  const rawMessages = Array.isArray(record.messages) ? record.messages : [];
  for (const message of rawMessages) {
    const item = asRecord(message);
    if (!item) continue;
    const role = item.role === "assistant" ? "assistant" : "user";
    messages.push({ role, content: messageContent(item.content) });
  }
  if (messages.every((message) => message.role === "system")) {
    throw new Error("请求没有用户消息");
  }
  const maxTokens = typeof record.max_tokens === "number" ? record.max_tokens : undefined;
  return {
    model,
    messages,
    tools,
    stream: record.stream !== false,
    ...(maxTokens && maxTokens > 0 ? { maxTokens } : {}),
  };
}

function readTools(value: unknown): ChatTool[] {
  if (!Array.isArray(value)) return [];
  const tools: ChatTool[] = [];
  for (const item of value) {
    const record = asRecord(item);
    if (!record || typeof record.name !== "string" || !record.name.trim()) continue;
    tools.push({
      name: record.name,
      ...(typeof record.description === "string" ? { description: record.description } : {}),
      ...(record.input_schema !== undefined ? { parameters: record.input_schema } : {}),
    });
  }
  return tools;
}

function messageContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const lines: string[] = [];
  for (const block of content) {
    const record = asRecord(block);
    if (!record) continue;
    if (record.type === "text" && typeof record.text === "string") {
      lines.push(record.text);
    } else if (record.type === "tool_use" && typeof record.name === "string") {
      lines.push(
        `<tool_call>${JSON.stringify({
          name: record.name,
          arguments: record.input ?? {},
        })}</tool_call>`,
      );
    } else if (record.type === "tool_result") {
      lines.push(`Tool result: ${blockText(record.content) || String(record.content ?? "")}`);
    }
  }
  return lines.join("\n");
}

/** OpenAI chat-completions body, used by clients that speak that protocol. */
export function openAiToChat(body: unknown): ChatRequest {
  const record = asRecord(body);
  if (!record) throw new Error("请求体不是 JSON 对象");
  const model = typeof record.model === "string" ? record.model.trim() : "";
  if (!model) throw new Error("请求缺少模型");
  const tools = openAiTools(record.tools);
  const messages: ChatMessage[] = [];
  const rawMessages = Array.isArray(record.messages) ? record.messages : [];
  for (const message of rawMessages) {
    const item = asRecord(message);
    if (!item) continue;
    const rawRole = item.role;
    const role: ChatMessage["role"] =
      rawRole === "assistant"
        ? "assistant"
        : rawRole === "system" || rawRole === "developer"
          ? "system"
          : "user";
    const content = blockText(item.content);
    if (rawRole === "tool") {
      const toolName = typeof item.name === "string" ? item.name.trim() : "";
      const prefix = toolName ? `Tool result (${toolName}): ` : "Tool result: ";
      messages.push({ role: "user", content: `${prefix}${content || "(empty output)"}` });
      continue;
    }
    const calls = Array.isArray(item.tool_calls)
      ? item.tool_calls
          .map((call) => {
            const tool = asRecord(asRecord(call)?.function);
            if (!tool || typeof tool.name !== "string") return "";
            return `<tool_call>${JSON.stringify({
              name: tool.name,
              arguments: parseToolArguments(tool.arguments),
            })}</tool_call>`;
          })
          .filter(Boolean)
          .join("\n")
      : "";
    messages.push({ role, content: [content, calls].filter(Boolean).join("\n") });
  }
  if (tools.length > 0) {
    messages.unshift({ role: "system", content: TOOL_INSTRUCTION });
  }
  const maxTokens =
    typeof record.max_tokens === "number"
      ? record.max_tokens
      : typeof record.max_completion_tokens === "number"
        ? record.max_completion_tokens
        : undefined;
  return {
    model,
    messages,
    tools,
    stream: record.stream !== false,
    ...(maxTokens && maxTokens > 0 ? { maxTokens } : {}),
  };
}

function parseToolArguments(value: unknown): unknown {
  if (typeof value !== "string") return value ?? {};
  const trimmed = value.trim();
  if (!trimmed) return {};
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return value;
  }
}

function openAiTools(value: unknown): ChatTool[] {
  if (!Array.isArray(value)) return [];
  const tools: ChatTool[] = [];
  for (const item of value) {
    const record = asRecord(item);
    const fn = asRecord(record?.function) ?? record;
    if (!fn || typeof fn.name !== "string" || !fn.name.trim()) continue;
    tools.push({
      name: fn.name,
      ...(typeof fn.description === "string" ? { description: fn.description } : {}),
      ...(fn.parameters !== undefined ? { parameters: fn.parameters } : {}),
    });
  }
  return tools;
}

export function anthropicError(message: string, status = 502): string {
  return JSON.stringify({
    type: "error",
    error: { type: status === 401 ? "authentication_error" : "api_error", message },
  });
}

/** One Anthropic Messages JSON body, used when the client set `stream` to false. */
export async function collectAnthropicMessage(
  model: string,
  parts: AsyncIterable<ChatPart>,
): Promise<unknown> {
  const runId = randomBytes(4).toString("hex");
  const content: unknown[] = [];
  let text = "";
  let thinking = "";
  let inputTokens = 0;
  let outputTokens = 0;
  let stop = "end_turn";
  const flush = (kind: "text" | "thinking"): void => {
    if (kind === "text" && text) {
      content.push({ type: "text", text });
      text = "";
    }
    if (kind === "thinking" && thinking) {
      content.push({ type: "thinking", thinking });
      thinking = "";
    }
  };
  for await (const part of parts) {
    if (part.type === "error") throw new Error(part.message);
    if (part.type === "usage") {
      inputTokens = part.inputTokens;
      outputTokens = part.outputTokens;
      continue;
    }
    if (part.type === "reasoning") {
      flush("text");
      thinking += part.text;
      continue;
    }
    if (part.type === "text") {
      flush("thinking");
      text += part.text;
      continue;
    }
    flush("thinking");
    flush("text");
    stop = "tool_use";
    let input: unknown = {};
    try {
      input = JSON.parse(part.arguments) as unknown;
    } catch {
      input = {};
    }
    content.push({
      type: "tool_use",
      id: `toolu_${runId}_${content.length.toString(36)}`,
      name: part.name,
      input,
    });
  }
  flush("thinking");
  flush("text");
  return {
    id: `msg_${Date.now().toString(36)}_${runId}`,
    type: "message",
    role: "assistant",
    model,
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage: { input_tokens: inputTokens, output_tokens: outputTokens },
  };
}

/** Write one Anthropic Messages SSE response from already-split parts. */
export async function writeAnthropicStream(
  write: (chunk: string) => void,
  model: string,
  parts: AsyncIterable<ChatPart>,
): Promise<void> {
  const runId = randomBytes(4).toString("hex");
  const id = `msg_${Date.now().toString(36)}_${runId}`;
  write(
    event("message_start", {
      type: "message_start",
      message: {
        id,
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    }),
  );
  let index = -1;
  let open: "text" | "tool" | "thinking" | null = null;
  let inputTokens = 0;
  let outputTokens = 0;
  let stop = "end_turn";
  const stopBlock = (): void => {
    if (open === null) return;
    write(event("content_block_stop", { type: "content_block_stop", index }));
    open = null;
  };
  for await (const part of parts) {
    if (part.type === "error") throw new Error(part.message);
    if (part.type === "usage") {
      inputTokens = part.inputTokens;
      outputTokens = part.outputTokens;
      continue;
    }
    if (part.type === "reasoning") {
      if (open !== "thinking") {
        stopBlock();
        index += 1;
        open = "thinking";
        write(
          event("content_block_start", {
            type: "content_block_start",
            index,
            content_block: { type: "thinking", thinking: "" },
          }),
        );
      }
      write(
        event("content_block_delta", {
          type: "content_block_delta",
          index,
          delta: { type: "thinking_delta", thinking: part.text },
        }),
      );
      continue;
    }
    if (part.type === "text") {
      if (!part.text) continue;
      if (open !== "text") {
        stopBlock();
        index += 1;
        open = "text";
        write(
          event("content_block_start", {
            type: "content_block_start",
            index,
            content_block: { type: "text", text: "" },
          }),
        );
      }
      write(
        event("content_block_delta", {
          type: "content_block_delta",
          index,
          delta: { type: "text_delta", text: part.text },
        }),
      );
      continue;
    }
    stop = "tool_use";
    stopBlock();
    index += 1;
    const toolId = `toolu_${runId}_${index.toString(36)}`;
    write(
      event("content_block_start", {
        type: "content_block_start",
        index,
        content_block: { type: "tool_use", id: toolId, name: part.name, input: {} },
      }),
    );
    write(
      event("content_block_delta", {
        type: "content_block_delta",
        index,
        delta: { type: "input_json_delta", partial_json: part.arguments },
      }),
    );
    write(event("content_block_stop", { type: "content_block_stop", index }));
    open = null;
  }
  stopBlock();
  write(
    event("message_delta", {
      type: "message_delta",
      delta: { stop_reason: stop, stop_sequence: null },
      usage: { input_tokens: inputTokens, output_tokens: outputTokens },
    }),
  );
  write(event("message_stop", { type: "message_stop" }));
}

function event(name: string, data: unknown): string {
  return `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
}
