import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { anthropicToChat } from "../src/anthropic.js";
import { parseTraeSse, splitToolCalls } from "../src/events.js";
import { startModelProxy } from "../src/proxy.js";
import { ModelSourceService } from "../src/service.js";
import { isEnterpriseAccount, TraeCnClient, type TraeAccount } from "../src/trae-cn.js";

const closers: Array<() => Promise<void>> = [];
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function* textChunks(text: string): AsyncGenerator<string> {
  yield text;
}

describe("Trae CN model source", () => {
  it("reads answer text from Trae SSE", async () => {
    const parts = [];
    for await (const part of parseTraeSse(
      textChunks('event: output\ndata: {"response":"你好"}\n\n'),
    )) {
      parts.push(part);
    }
    expect(parts).toEqual([{ type: "text", text: "你好" }]);
  });

  it("keeps a tool call out of the answer text", async () => {
    const parts = [];
    for await (const part of splitToolCalls(
      (async function* () {
        yield {
          type: "text" as const,
          text: '先看一下<tool_call>{"name":"Read","arguments":{"path":"a.ts"}}</tool_call>',
        };
      })(),
    )) {
      parts.push(part);
    }
    expect(parts).toEqual([
      { type: "text", text: "先看一下" },
      { type: "tool", name: "Read", arguments: JSON.stringify({ path: "a.ts" }) },
    ]);
  });

  it("turns an Anthropic tool result into chat text", () => {
    const chat = anthropicToChat({
      model: "DeepSeek-V4-Flash",
      max_tokens: 32,
      system: "be brief",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "看文件" },
            { type: "tool_result", content: "export const n = 1" },
          ],
        },
      ],
      tools: [{ name: "Read", input_schema: { type: "object" } }],
    });
    expect(chat.model).toBe("DeepSeek-V4-Flash");
    expect(chat.messages[0]).toMatchObject({ role: "system" });
    expect(chat.messages[1]?.content).toContain("看文件");
    expect(chat.messages[1]?.content).toContain("export const n = 1");
    expect(chat.tools.map((tool) => tool.name)).toEqual(["Read"]);
  });

  it("uses the model id when the display name is empty", async () => {
    const client = new TraeCnClient({
      fetch: async () =>
        new Response(
          JSON.stringify({
            function_configs: [
              {
                function: "chat_v3",
                config_info_list: [
                  { config_name: "DeepSeek-V4-Flash", display_config: { display_name: "" } },
                ],
              },
            ],
          }),
          { status: 200 },
        ),
    });
    const account: TraeAccount = {
      token: "t",
      refresh: "r",
      expires: 0,
      uid: "u",
      name: "n",
      clientId: "c",
      deviceId: "1",
      machineId: "m",
      devicePublicKey: "pub",
      devicePrivateKey: "priv",
    };
    await expect(client.listModels(account)).resolves.toEqual([
      { id: "DeepSeek-V4-Flash", name: "DeepSeek-V4-Flash", functionName: "chat_v3" },
    ]);
  });

  it("rejects an enterprise sign-in payload", () => {
    expect(isEnterpriseAccount({ AccountType: "enterprise" })).toBe(true);
    expect(isEnterpriseAccount({ scope: "saas" })).toBe(true);
    expect(isEnterpriseAccount({ TenantInfoBase: { TenantID: "t1" } })).toBe(true);
    expect(isEnterpriseAccount({ ScreenName: "me", TenantID: "7o2d894p7dr0o4" })).toBe(false);
  });

  it("sends Trae content parts and JSON strings for tool schemas", async () => {
    let sent = "";
    const client = new TraeCnClient({
      fetch: async (url, init) => {
        if (String(url).endsWith("/batch_get_detail_param")) {
          return Response.json({
            function_configs: [
              {
                function: "solo_agent",
                config_info_list: [{ config_name: "deepseek-v4.1-flash" }],
              },
              {
                function: "chat_v3",
                config_info_list: [
                  {
                    config_name: "deepseek-v4.1-flash",
                    config_source: 1,
                    model_detail_list: [{ model_name: "deepseek-v4.1-flash__dev" }],
                  },
                ],
              },
            ],
          });
        }
        sent = String(init?.body ?? "");
        return new Response('event: output\ndata: {"response":"好"}\n\n', {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      },
    });
    const account: TraeAccount = {
      token: "t",
      refresh: "r",
      expires: 0,
      uid: "u",
      name: "n",
      clientId: "c",
      deviceId: "1",
      machineId: "m",
      devicePublicKey: "pub",
      devicePrivateKey: "priv",
    };
    const schema = { type: "object", properties: { path: { type: "string" } }, required: ["path"] };
    const chat = anthropicToChat({
      model: "deepseek-v4.1-flash",
      messages: [{ role: "user", content: "你是什么模型" }],
      tools: [
        { name: "Read", input_schema: schema },
        { name: "Write", input_schema: JSON.stringify(schema) },
        { name: "List" },
      ],
    });
    const [model] = await client.listModels(account);
    const parts = [];
    for await (const part of client.chat(account, chat, model)) {
      parts.push(part);
    }
    const body = JSON.parse(sent) as {
      messages: { role: string; content: unknown }[];
      tools: { function: { parameters: unknown } }[];
    };
    expect(body).toMatchObject({
      function: "chat_v3",
      config_name: "deepseek-v4.1-flash",
      model: "deepseek-v4.1-flash__dev",
      model_name: "deepseek-v4.1-flash__dev",
      config_source: 1,
      is_custom_model: false,
      provider: "",
    });
    expect(body.messages.find((message) => message.role === "user")?.content).toEqual([
      { type: "text", text: "你是什么模型" },
    ]);
    expect(body.tools.map((tool) => tool.function.parameters)).toEqual([
      JSON.stringify(schema),
      JSON.stringify(schema),
      JSON.stringify({ type: "object", properties: {} }),
    ]);
    expect(parts).toEqual([{ type: "text", text: "好" }]);
  });

  it("reassembles Trae function_call deltas before emitting a tool call", async () => {
    const frames = [
      { name: "read", arguments: "", partial_arguments: "" },
      { name: "", arguments: '{"file', partial_arguments: "" },
      { name: "", arguments: "", partial_arguments: 'Path":"probe.txt"}' },
      { name: "", arguments: '{"filePath":"probe.txt"}', partial_arguments: "" },
    ];
    const stream = frames
      .map((functionCall) => {
        const data = { tool_calls: [{ index: 0, type: "function", function_call: functionCall }] };
        return `event: output\ndata: ${JSON.stringify(data)}\n\n`;
      })
      .join("");
    const parts = [];
    for await (const part of parseTraeSse(textChunks(`${stream}event: done\ndata: {}\n\n`))) {
      parts.push(part);
    }
    expect(parts).toEqual([{ type: "tool", name: "read", arguments: '{"filePath":"probe.txt"}' }]);
  });

  it("serves Anthropic messages on the local proxy", async () => {
    const proxy = await startModelProxy(
      "secret",
      {
        listModels: async () => [{ id: "DeepSeek-V4-Flash", name: "DeepSeek V4 Flash" }],
        chat: async () =>
          (async function* () {
            yield { type: "text" as const, text: "好" };
          })(),
      },
      0,
    );
    closers.push(() => proxy.close());
    const unauthorized = await fetch(`${proxy.baseUrl}/v1/messages`, { method: "POST" });
    expect(unauthorized.status).toBe(401);
    const response = await fetch(`${proxy.baseUrl}/v1/messages`, {
      method: "POST",
      headers: { "x-api-key": "secret", "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "DeepSeek-V4-Flash",
        max_tokens: 16,
        messages: [{ role: "user", content: "hi" }],
      }),
    });
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain("好");
    expect(body).toContain("message_stop");
    const once = await fetch(`${proxy.baseUrl}/v1/messages`, {
      method: "POST",
      headers: { "x-api-key": "secret", "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "DeepSeek-V4-Flash",
        max_tokens: 16,
        stream: false,
        messages: [{ role: "user", content: "hi" }],
      }),
    });
    expect(once.headers.get("content-type")).toContain("application/json");
    const message = (await once.json()) as { content: { text: string }[] };
    expect(message.content[0]?.text).toBe("好");
    const models = await fetch(`${proxy.baseUrl}/v1/models`, {
      headers: { Authorization: "Bearer secret" },
    });
    const listed = (await models.json()) as { data: { id: string }[] };
    expect(listed.data.map((model) => model.id)).toEqual(["DeepSeek-V4-Flash"]);
  });

  it("stores a personal sign-in and shows the local address", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "model-source-"));
    directories.push(directory);
    let opened = "";
    const service = new ModelSourceService({
      directory,
      openBrowser: (url) => {
        opened = url;
      },
      fetch: async () => new Response(JSON.stringify({ function_configs: [] }), { status: 200 }),
    });
    closers.push(() => service.stop());
    await service.start();
    expect(service.status().providers[0]?.signedIn).toBe(false);
    const login = await service.startLogin();
    expect(opened).toBe(login.authorizationUrl);
    const callback = new URL(login.authorizationUrl).searchParams.get("auth_callback_url");
    expect(callback).toBeTruthy();
    const token = [
      "e30",
      Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString(
        "base64url",
      ),
      "sig",
    ].join(".");
    const done = await fetch(
      `${callback}?scope=solo&userJwt=${encodeURIComponent(JSON.stringify({ Token: token, RefreshToken: "refresh-1" }))}&userInfo=${encodeURIComponent(JSON.stringify({ UserID: "u1", ScreenName: "小明", TenantID: "7o2d894p7dr0o4" }))}`,
    );
    expect(await done.text()).toContain("已登录");
    const provider = service.status().providers[0];
    expect(provider?.signedIn).toBe(true);
    expect(provider?.accountLabel).toBe("小明");
    expect(provider?.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
    expect(provider?.apiKey?.startsWith("chm_")).toBe(true);
  });
});
