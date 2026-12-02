import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import {
  anthropicError,
  anthropicToChat,
  collectAnthropicMessage,
  openAiToChat,
  writeAnthropicStream,
} from "./anthropic.js";
import { splitToolCalls, type ChatPart } from "./events.js";
import type { ChatRequest } from "./anthropic.js";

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
        response.end();
        return;
      }
      const message = error instanceof Error ? error.message : "模型来源请求失败";
      sendJson(response, 502, anthropicError(message));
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
  if (!authorized(request, apiKey)) {
    sendJson(response, 401, anthropicError("API Key 不正确", 401));
    return;
  }
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  if (request.method === "GET" && url.pathname === "/v1/models") {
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
    sendJson(response, 404, anthropicError("没有这个接口", 404));
    return;
  }
  const body = JSON.parse(await readBody(request)) as unknown;
  const signal = abortOnClose(request);
  if (url.pathname === "/v1/messages") {
    const chat = anthropicToChat(body);
    const stream = await handlers.chat(chat, signal);
    const parts = splitToolCalls(stream);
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
  if (url.pathname === "/v1/chat/completions") {
    const chat = openAiToChat(body);
    const stream = await handlers.chat(chat, signal);
    await writeOpenAi(response, chat.model, splitToolCalls(stream));
    return;
  }
  sendJson(response, 404, anthropicError("没有这个接口", 404));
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

function abortOnClose(request: IncomingMessage): AbortSignal {
  const controller = new AbortController();
  request.on("close", () => controller.abort());
  return controller.signal;
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

async function writeOpenAi(
  response: ServerResponse,
  model: string,
  parts: AsyncIterable<ChatPart>,
): Promise<void> {
  response.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache",
  });
  const id = `chatcmpl_${Date.now().toString(36)}`;
  const created = Math.floor(Date.now() / 1000);
  let toolIndex = 0;
  let sawTool = false;
  for await (const part of parts) {
    if (part.type === "error") throw new Error(part.message);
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
              id: `call_${toolIndex.toString(36)}`,
              type: "function",
              function: { name: part.name, arguments: part.arguments },
            },
          ],
        }),
      );
      toolIndex += 1;
    }
  }
  response.write(openAiChunk(id, created, model, {}, sawTool ? "tool_calls" : "stop"));
  response.write("data: [DONE]\n\n");
  response.end();
}

function openAiChunk(
  id: string,
  created: number,
  model: string,
  delta: unknown,
  finish: string | null = null,
): string {
  return `data: ${JSON.stringify({
    id,
    object: "chat.completion.chunk",
    created,
    model,
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`;
}
