import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { SESSION_TODOS_METHOD, SESSION_TODO_INSTRUCTIONS_ENV } from "@codexhost/shared-contracts";
import { DelegationControlRegistry } from "../src/delegation-control-registry.js";
import { startDelegationControlServer } from "../src/delegation-control-server.js";
import { runDelegationCli } from "../src/delegation-cli.js";
import { SessionTodos } from "../src/session-todos.js";
import {
  createFixture,
  readJsonLine,
  startPiThread,
  stopFixture,
  writeRequest,
} from "./app-server-host-fixture.js";

const folders: string[] = [];
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});
async function store(resolveTitle = async (_id: string): Promise<string | null> => "Thread") {
  const folder = await mkdtemp(path.join(tmpdir(), "codexhost-todos-"));
  folders.push(folder);
  return new SessionTodos(path.join(folder, "session-todos.json"), resolveTitle);
}

it("merges open groups and deduplicates trimmed text regardless of case across concurrent calls and restart", async () => {
  const todos = await store();
  await Promise.all([
    todos.request({ action: "add", title: " Deploy ", items: [" Verify build "] }, "root"),
    todos.request(
      {
        action: "add",
        title: "dEpLoY",
        note: "Before release",
        items: ["verify BUILD", { text: "Update notes", owner: "agent" }],
      },
      "root",
    ),
  ]);
  const reopened = new SessionTodos(todos.file, todos.threadTitle);
  const listed = await reopened.request({ action: "list" }, "root");
  expect(listed.threads[0]?.groups).toEqual([
    {
      id: expect.any(String),
      title: "Deploy",
      note: "Before release",
      items: [
        { id: expect.any(String), text: "Verify build", owner: "user", done: false },
        { id: expect.any(String), text: "Update notes", owner: "agent", done: false },
      ],
    },
  ]);
  const group = listed.threads[0]?.groups[0];
  expect(group).toBeDefined();
  await reopened.request({ action: "check", group: group?.id }, "root");
  await reopened.request({ action: "add", title: "deploy", items: ["Follow up"] }, "root");
  expect(
    (await reopened.request({ action: "overview" })).threads[0]?.groups.map(({ title }) => title),
  ).toEqual(["deploy"]);
  await expect(
    reopened.request(
      { action: "add", group: randomUUID(), title: "deploy", items: ["Another"] },
      "root",
    ),
  ).rejects.toThrow("Todo group does not exist");
});

it("applies limits to the persisted group and validates each field before writing", async () => {
  const todos = await store();
  const add = (title: string, items: string[] = ["first"], note?: string) =>
    todos.request({ action: "add", title, items, ...(note ? { note } : {}) }, "root");
  const items = Array.from({ length: 30 }, (_, index) => `item ${index}`);
  await add("Deployment", items);
  await add("Deployment", ["ITEM 1"]);
  await expect(add("Deployment", ["overflow"])).rejects.toThrow("30 items");
  await expect(add("x".repeat(121))).rejects.toThrow();
  await expect(add("long item", ["x".repeat(501)])).rejects.toThrow();
  await expect(add("long note", ["first"], "x".repeat(121))).rejects.toThrow();
  for (let index = 1; index < 50; index += 1) await add(`group ${index}`);
  await expect(add("overflow")).rejects.toThrow("50 todo groups");
  const groups = (await todos.request({ action: "list" }, "root")).threads[0]?.groups;
  expect(groups).toHaveLength(50);
  expect(groups?.[0]?.items).toHaveLength(30);
});

it("checks the current setting and main-Thread eligibility through the Host CLI and deletes stored todos with their Thread", async () => {
  const registry = new DelegationControlRegistry();
  const todos = await store((id) => registry.sessionTodoThreadTitle(id));
  const fixture = createFixture({
    sessionTodos: todos,
    onDelegationApi: (api) => registry.register(api),
  });
  const server = await startDelegationControlServer({
    token: "fixture",
    api: registry,
    sessionTodos: todos,
  });
  const call = async (id: number, method: string, params: Record<string, unknown>) => {
    writeRequest(fixture.desktopInput, { id, method, params });
    return fixture.collector.waitFor((message) => message.id === id);
  };
  const cli = async (threadId: string, arguments_: string[], value?: unknown) => {
    const output = new PassThrough();
    const diagnosticOutput = new PassThrough();
    const code = await runDelegationCli({
      arguments: arguments_,
      output,
      diagnosticOutput,
      environment: {
        CODEXHOST_RUNTIME_ENDPOINT: server.endpoint,
        CODEXHOST_RUNTIME_TOKEN: "fixture",
        CODEXHOST_THREAD_ID: threadId,
      },
      ...(value ? { stdin: Readable.from([JSON.stringify(value)]) } : {}),
    });
    return { code, response: JSON.parse(String((code === 0 ? output : diagnosticOutput).read())) };
  };
  try {
    const nativeOpen = vi.spyOn(fixture.adapter, "open");
    const threadId = await startPiThread(fixture);
    const child = await registry.start({
      parentThreadId: threadId,
      harnessId: "pi",
      task: "Draft a summary",
      requestId: "child-todos-test",
    });
    expect(await cli(child.threadId, ["user_todo_list"])).toMatchObject({
      code: 1,
      response: { error: { code: "UNSUPPORTED", message: expect.stringContaining("main Thread") } },
    });
    const childLaunch = nativeOpen.mock.calls.find(
      ([input]) => input.environment?.CODEXHOST_THREAD_ID === child.threadId,
    )?.[0];
    expect(childLaunch?.environment?.CODEXHOST_THREAD_ID).toBe(child.threadId);
    expect(childLaunch?.environment).not.toHaveProperty(SESSION_TODO_INSTRUCTIONS_ENV);

    expect(
      await cli(threadId, ["user_todo_add", "--input-file", "-"], {
        title: "上线前",
        items: ["核对配置"],
      }),
    ).toMatchObject({
      code: 0,
      response: { groups: [{ title: "上线前", items: [{ text: "核对配置" }] }] },
    });
    await call(21, SESSION_TODOS_METHOD, { action: "setting", enabled: false });
    expect(await cli(threadId, ["user_todo_list"])).toMatchObject({
      code: 1,
      response: { error: { code: "UNSUPPORTED", message: expect.stringContaining("disabled") } },
    });
    expect(await call(22, SESSION_TODOS_METHOD, { action: "overview" })).toMatchObject({
      result: { enabled: false, threads: [] },
    });
    await call(23, SESSION_TODOS_METHOD, { action: "setting", enabled: true });
    expect(await cli(threadId, ["user_todo_list"])).toMatchObject({
      code: 0,
      response: { groups: [{ title: "上线前" }] },
    });

    await todos.request({ action: "setting", enabled: false });
    expect(await call(24, "thread/delete", { threadId })).toEqual({ id: 24, result: {} });
    const reopened = new SessionTodos(todos.file, todos.threadTitle);
    await reopened.request({ action: "setting", enabled: true });
    expect(await reopened.request({ action: "overview" })).toEqual({ enabled: true, threads: [] });
  } finally {
    await server.close();
    await stopFixture(fixture);
    registry.close();
  }
});

it("only appends native Codex startup instructions while recording is enabled and cleans up after confirmed native deletion", async () => {
  const todos = await store();
  const fixture = createFixture({ sessionTodos: todos });
  const threadId = "native-main";
  try {
    await fixture.ready;
    const params = { developerInstructions: "Existing developer instructions" };
    writeRequest(fixture.desktopInput, { id: 31, method: "thread/start", params });
    const start = await readJsonLine(fixture.official.stdin);
    expect(start.params).toMatchObject({
      developerInstructions: expect.stringMatching(
        /^Existing developer instructions[\s\S]*user_todo_list/u,
      ),
    });
    fixture.official.stdout.write(
      JSON.stringify({ id: 31, result: { thread: { id: threadId } } }) + "\n",
    );
    await fixture.collector.waitFor((message) => message.id === 31);
    await todos.request(
      { action: "add", title: "Confirm launch", items: ["Verify the result"] },
      threadId,
    );
    await todos.request({ action: "setting", enabled: false });
    writeRequest(fixture.desktopInput, { id: 32, method: "thread/start", params: start.params });
    expect(await readJsonLine(fixture.official.stdin)).toEqual({
      id: 32,
      method: "thread/start",
      params,
    });
    fixture.official.stdout.write(
      JSON.stringify({ id: 32, result: { thread: { id: "another-main" } } }) + "\n",
    );
    await fixture.collector.waitFor((message) => message.id === 32);
    writeRequest(fixture.desktopInput, { id: 33, method: "thread/delete", params: { threadId } });
    expect(await readJsonLine(fixture.official.stdin)).toEqual({
      id: 33,
      method: "thread/delete",
      params: { threadId },
    });
    fixture.official.stdout.write('{"id":33,"result":{}}\n');
    await fixture.collector.waitFor((message) => message.id === 33);
    await todos.request({ action: "setting", enabled: true });
    expect(await todos.request({ action: "overview" })).toEqual({ enabled: true, threads: [] });
  } finally {
    await stopFixture(fixture);
  }
});
