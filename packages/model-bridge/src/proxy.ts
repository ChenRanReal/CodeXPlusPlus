import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import {
  anthropicError,
  anthropicToChat,
  collectAnthropicMessage,
  openAiToChat,
  writeAnthropicStream,
} from "./anthropic.js";
import type { ChatRequest } from "./anthropic.js";
import { splitToolCalls, type ChatPart } from "./events.js";

export interface ProxyModel {
  readonly id: string;
  readonly name: string;
}

export interface ModelProxyHandlers {
  listModels(): Promise<readonly ProxyModel[]>;
  chat(request: ChatRequest, signal: AbortSignal): Promise<AsyncIterable<ChatPart>>;
}

export interface ModelProxy {
  readonly port: number;
  readonly baseUrl: string;
  close(): Promise<void>;
}

const BODY_LIMIT = 8 * 1024 * 1024;

export async function startModelProxy(
  apiKey: string,
  handlers: ModelProxyHandlers,
  preferredPort = 8792,
): Promise<ModelProxy> {
  const server = createServer((request, response) => {
    void handle(request, response, apiKey, handlers).catch((error: unknown) => {
      if (response.headersSent) {
        if (!response.writableEnded) {
          response.destroy(error instanceof Error ? error : undefined);
        }
        return;
      }
      const message = error instanceof Error ? error.message : "模型来源请求失败";
      const pathname = requestPathname(request);
      sendError(
        response,
        502,
        message,
        pathname === "/v1/chat/completions" ? "openai" : "anthropic",
      );
    });
  });
  const port = await listen(server, preferredPort);
  return {
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

function listen(server: Server, preferredPort: number): Promise<number> {
  const attempt = (port: number): Promise<number> =>
    new Promise((resolve, reject) => {
      const fail = (error: NodeJS.ErrnoException): void => {
        server.removeListener("listening", ready);
        if (error.code === "EADDRINUSE" && port < preferredPort + 20) {
          resolve(attempt(port + 1));
          return;
        }
        reject(error);
      };
      const ready = (): void => {
        server.removeListener("error", fail);
        const address = server.address();
        resolve(typeof address === "object" && address ? address.port : port);
      };
      server.once("error", fail);
      server.once("listening", ready);
      server.listen(port, "127.0.0.1");
    });
  return attempt(preferredPort);
}

async function handle(
  request: IncomingMessage,
  response: ServerResponse,
  apiKey: string,
  handlers: ModelProxyHandlers,
): Promise<void> {
  if (request.method === "GET" && request.url === "/health") {
    sendJson(response, 200, { ok: true });
    return;
  }
  const pathname = requestPathname(request);
  const errorFormat = pathname === "/v1/chat/completions" ? "openai" : "anthropic";
  if (!authorized(request, apiKey)) {
    sendError(response, 401, "API Key 不正确", errorFormat);
    return;
  }
  if (request.method === "GET" && pathname === "/v1/models") {
    const models = await handlers.listModels();
    sendJson(response, 200, {
      object: "list",
      data: models.map((model) => ({
        id: model.id,
        object: "model",
        owned_by: "trae-cn",
        name: model.name,
      })),
    });
    return;
  }
  if (request.method !== "POST") {
    sendError(response, 404, "没有这个接口", errorFormat);
    return;
  }
  const body = JSON.parse(await readBody(request)) as unknown;
  const signal = abortOnClose(response);
  if (pathname === "/v1/messages") {
    const chat = anthropicToChat(body);
    const stream = await handlers.chat(chat, signal);
    const parts = await primeParts(splitToolCalls(stream));
    if (!chat.stream) {
      sendJson(response, 200, await collectAnthropicMessage(chat.model, parts));
      return;
    }
    response.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    try {
      await writeAnthropicStream((chunk) => response.write(chunk), chat.model, parts);
    } catch (error) {
      const message = error instanceof Error ? error.message : "模型来源请求失败";
      response.write(`event: error\ndata: ${anthropicError(message)}\n\n`);
    }
    response.end();
    return;
  }
  if (pathname === "/v1/chat/completions") {
    const chat = openAiToChat(body);
    const stream = await handlers.chat(chat, signal);
    const parts = await primeParts(splitToolCalls(stream));
    if (!chat.stream) {
      sendJson(response, 200, await collectOpenAiCompletion(chat.model, parts));
      return;
    }
    await writeOpenAi(response, chat.model, parts);
    return;
  }
  sendError(response, 404, "没有这个接口", errorFormat);
}

function requestPathname(request: IncomingMessage): string {
  try {
    return new URL(request.url ?? "/", "http://127.0.0.1").pathname;
  } catch {
    return "/";
  }
}

function authorized(request: IncomingMessage, apiKey: string): boolean {
  const header = request.headers.authorization ?? "";
  const bearer = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const apiHeader = request.headers["x-api-key"];
  const presented = bearer || (Array.isArray(apiHeader) ? apiHeader[0] : apiHeader) || "";
  return presented.length > 0 && presented === apiKey;
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > BODY_LIMIT) {
        reject(new Error("请求体过大"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

function abortOnClose(response: ServerResponse): AbortSignal {
  const controller = new AbortController();
  response.on("close", () => {
    if (!response.writableFinished) controller.abort();
  });
  return controller.signal;
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

function sendError(
  response: ServerResponse,
  status: number,
  message: string,
  format: "openai" | "anthropic",
): void {
  if (format === "openai") {
    sendJson(response, status, {
      error: {
        message,
        type: status === 401 ? "authentication_error" : "api_error",
        code: status === 401 ? "invalid_api_key" : "upstream_error",
      },
    });
    return;
  }
  sendJson(response, status, {
    type: "error",
    error: { type: status === 401 ? "authentication_error" : "api_error", message },
  });
}

/**
 * Pulls from upstream until the first non-empty output part arrives so upstream
 * connection/empty-stream failures return an HTTP error instead of an empty 200 SSE stream.
 */
async function primeParts(parts: AsyncIterable<ChatPart>): Promise<AsyncIterable<ChatPart>> {
  const iterator = parts[Symbol.asyncIterator]();
  const buffered: ChatPart[] = [];
  let produced = false;
  try {
    while (!produced) {
      const next = await iterator.next();
      if (next.done) break;
      const part = next.value;
      if (part.type === "error") throw new Error(part.message);
      buffered.push(part);
      if (
        part.type === "tool" ||
        (part.type === "text" && part.text.length > 0) ||
        (part.type === "reasoning" && part.text.length > 0)
      ) {
        produced = true;
      }
    }
    if (!produced) throw new Error("Trae CN 没有返回模型结果");
  } catch (error) {
    await iterator.return?.().catch(() => undefined);
    throw error;
  }
  return (async function* () {
    try {
      for (const part of buffered) yield part;
      for (;;) {
        const next = await iterator.next();
        if (next.done) break;
        yield next.value;
      }
    } finally {
      await iterator.return?.().catch(() => undefined);
    }
  })();
}

async function collectOpenAiCompletion(
  model: string,
  parts: AsyncIterable<ChatPart>,
): Promise<unknown> {
  const runId = randomBytes(4).toString("hex");
  const id = `chatcmpl_${Date.now().toString(36)}_${runId}`;
  const created = Math.floor(Date.now() / 1000);
  let content = "";
  let reasoning = "";
  const toolCalls: {
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }[] = [];
  let inputTokens = 0;
  let outputTokens = 0;
  for await (const part of parts) {
    if (part.type === "error") throw new Error(part.message);
    if (part.type === "usage") {
      inputTokens = part.inputTokens;
      outputTokens = part.outputTokens;
    } else if (part.type === "text") {
      content += part.text;
    } else if (part.type === "reasoning") {
      reasoning += part.text;
    } else if (part.type === "tool") {
      toolCalls.push({
        id: `call_${runId}_${toolCalls.length.toString(36)}`,
        type: "function",
        function: { name: part.name, arguments: part.arguments },
      });
    }
  }
  return {
    id,
    object: "chat.completion",
    created,
    model,
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: content || (toolCalls.length > 0 ? null : ""),
          ...(reasoning ? { reasoning_content: reasoning } : {}),
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        },
        finish_reason: toolCalls.length > 0 ? "tool_calls" : "stop",
      },
    ],
    usage: {
      prompt_tokens: inputTokens,
      completion_tokens: outputTokens,
      total_tokens: inputTokens + outputTokens,
    },
  };
}

async function writeOpenAi(
  response: ServerResponse,
  model: string,
  parts: AsyncIterable<ChatPart>,
): Promise<void> {
  response.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  const runId = randomBytes(4).toString("hex");
  const id = `chatcmpl_${Date.now().toString(36)}_${runId}`;
  const created = Math.floor(Date.now() / 1000);
  let toolIndex = 0;
  let sawTool = false;
  let inputTokens = 0;
  let outputTokens = 0;
  for await (const part of parts) {
    if (part.type === "error") throw new Error(part.message);
    if (part.type === "usage") {
      inputTokens = part.inputTokens;
      outputTokens = part.outputTokens;
      continue;
    }
    if (part.type === "text" && part.text) {
      response.write(openAiChunk(id, created, model, { content: part.text }));
    } else if (part.type === "reasoning" && part.text) {
      response.write(openAiChunk(id, created, model, { reasoning_content: part.text }));
    } else if (part.type === "tool") {
      sawTool = true;
      response.write(
        openAiChunk(id, created, model, {
          tool_calls: [
            {
              index: toolIndex,
              id: `call_${runId}_${toolIndex.toString(36)}`,
              type: "function",
              function: { name: part.name, arguments: part.arguments },
            },
          ],
        }),
      );
      toolIndex += 1;
    }
  }
  const usage =
    inputTokens > 0 || outputTokens > 0
      ? {
          prompt_tokens: inputTokens,
          completion_tokens: outputTokens,
          total_tokens: inputTokens + outputTokens,
        }
      : undefined;
  response.write(openAiChunk(id, created, model, {}, sawTool ? "tool_calls" : "stop", usage));
  response.write("data: [DONE]\n\n");
  response.end();
}

function openAiChunk(
  id: string,
  created: number,
  model: string,
  delta: unknown,
  finish: string | null = null,
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number },
): string {
  return `data: ${JSON.stringify({
    id,
    object: "chat.completion.chunk",
    created,
    model,
    choices: [{ index: 0, delta, finish_reason: finish }],
    ...(usage ? { usage } : {}),
  })}\n\n`;
}
