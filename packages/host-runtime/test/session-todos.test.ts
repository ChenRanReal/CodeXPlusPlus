import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { expect, it, vi } from "vitest";
import {
  SESSION_TODOS_CHANGED,
  SESSION_TODOS_METHOD,
  hostThreadIdSchema,
  type JsonObject,
} from "@codexplus/shared-contracts";

import { runDelegationCli } from "../src/delegation-cli.js";
import { startDelegationControlServer } from "../src/delegation-control-server.js";
import { DelegationControlRegistry } from "../src/delegation-control-registry.js";
import { SESSION_TODO_INSTRUCTIONS } from "../src/delegation-skill.js";
import { SESSION_TODOS_UNAVAILABLE } from "../src/native-session-todo-replay.js";
import { SessionTodos } from "../src/session-todos.js";
import {
  createFixture,
  completePiTurn,
  JsonLineCollector,
  requestId,
  startExternalThread,
  stopFixture,
  turnEvent,
  writeRequest,
} from "./app-server-host-fixture.js";

/** Create a durable store for a known main Thread and isolate writes from the working tree. */
async function withStore(test: (todos: SessionTodos, file: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(tmpdir(), "session-todos-"));
  const file = path.join(dir, "session-todos.json");
  const todos = new SessionTodos(file, async (id) =>
    id === "main" ? { title: "Main" } : undefined,
  );
  try {
    await test(todos, file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

it("merges only open groups, deduplicates case-insensitively and retains stable item IDs on disk", () =>
  withStore(async (todos, file) => {
    const [initial] = await todos.tool("main", {
      action: "add",
      title: " Release ",
      note: "Before Friday",
      items: [" Smoke Test "],
    });
    const [merged] = await todos.tool("main", {
      action: "add",
      title: "release",
      items: ["smoke test", { text: "Review logs", owner: "agent" }, " review LOGS "],
    });
    expect(merged).toMatchObject({
      id: initial!.id,
      title: " Release ",
      note: "Before Friday",
      items: [
        { id: initial!.items[0]!.id, text: " Smoke Test ", owner: "user", done: false },
        { text: "Review logs", owner: "agent", done: false },
      ],
    });
    await expect(
      todos.tool("main", {
        action: "add",
        title: "release",
        group: randomUUID(),
        items: ["new"],
      }),
    ).rejects.toThrow("group was not found");
    await todos.tool("main", { action: "check", group: initial!.id });
    const groups = await todos.tool("main", {
      action: "add",
      title: "release",
      items: ["Smoke test"],
    });
    expect(groups).toHaveLength(2);
    expect(groups[0]?.items.every((item) => item.done)).toBe(true);
    expect(groups[1]?.id).not.toBe(initial!.id);
    await todos.tool("main", {
      action: "check",
      group: initial!.id,
      item: initial!.items[0]!.id,
      done: false,
    });
    const restored = new SessionTodos(file, async () => ({ title: "Main after restart" }));
    expect(
      (await restored.tool("main", { action: "list" }))[0]?.items.map(({ done }) => done),
    ).toEqual([false, true]);
  }));

it("rejects group, item and text limits atomically", () =>
  withStore(async (todos, file) => {
    const titles = Array.from({ length: 50 }, (_, index) => `Group ${index + 1}`);
    const thirtyItems = [
      "a".repeat(500),
      ...Array.from({ length: 29 }, (_, index) => `Item ${index}`),
    ];
    const first = "t".repeat(120);
    const initial = await todos.tool("main", {
      action: "add",
      title: first,
      note: "n".repeat(120),
      items: thirtyItems,
    });
    for (const title of titles.slice(1))
      await todos.tool("main", { action: "add", title, items: ["one"] });
    const current = await readFile(file, "utf8");
    for (const input of [
      { title: "One too many", items: ["one"] },
      { title: first, items: [thirtyItems[0], "spills over"] },
      { title: `${first}t`, items: ["one"] },
      { title: first, items: ["a".repeat(501)] },
      { title: first, items: [thirtyItems[0]], note: "n".repeat(121) },
    ])
      await expect(todos.tool("main", { action: "add", ...input })).rejects.toMatchObject({
        code: "INVALID_ARGUMENT",
      });
    expect(await readFile(file, "utf8")).toBe(current);
    expect((await todos.tool("main", { action: "list" }))[0]).toEqual(initial[0]);
  }));

it.each(["thread/resume", "thread/fork"])(
  "revokes disabled guidance for native %s without changing a shared rollout",
  async (method) => {
    const dir = await mkdtemp(path.join(tmpdir(), "session-todos-replay-"));
    const sessions = path.join(dir, "sessions");
    await mkdir(sessions);
    const sourceId = randomUUID();
    const childId = randomUUID();
    const targetId = method === "thread/fork" ? randomUUID() : childId;
    const sourcePath = path.join(sessions, "source.jsonl.zst");
    const childPath = path.join(sessions, "child.jsonl");
    const originalText = 'User-supplied developer instructions: 保留 "原文".';
    const part = (text: string) => ({ type: "input_text", text });
    const responseItem = (role: string, text: string) => ({
      type: "response_item",
      payload: { type: "message", id: randomUUID(), role, content: [part(text)] },
    });
    const original = [
      { type: "session_meta", payload: { id: sourceId } },
      responseItem("developer", `${originalText}\n\n${SESSION_TODO_INSTRUCTIONS}`),
      responseItem("user", "Preserve this message mentioning user_todo_list."),
    ]
      .map((row) => JSON.stringify(row) + "\n")
      .join("");
    const child =
      JSON.stringify({
        type: "session_meta",
        payload: {
          id: childId,
          history_base: { thread_id: sourceId, end_byte_offset: Buffer.byteLength(original) },
        },
      }) + "\n";
    const originalBytes = zstdCompressSync(original);
    await writeFile(sourcePath, originalBytes);
    await writeFile(childPath, child);
    const todos = new SessionTodos(path.join(dir, "session-todos.json"), async () => undefined);
    await todos.request({ action: "setEnabled", enabled: false });
    const fixture = createFixture({
      mappingStoreDirectory: dir,
      sessionTodos: todos,
      environment: { CODEX_HOME: dir },
    });
    const nativeRequests = new JsonLineCollector(fixture.official.stdin);
    const replayed: ReturnType<typeof responseItem>[][] = [];
    const injected: unknown[] = [];
    fixture.official.stdin.on("data", () => {
      for (const request of nativeRequests.messages.splice(0)) {
        if (request.id === undefined) continue;
        const respond = (result: JsonObject) =>
          fixture.official.stdout.write(JSON.stringify({ id: request.id, result }) + "\n");
        if (request.method === "thread/read") {
          const id = (request.params as JsonObject).threadId;
          if (typeof id !== "string") return;
          respond({ thread: { id, path: id === childId ? childPath : sourcePath, cwd: dir } });
        } else if (request.method === method) {
          // The real server reads the shared source bytes before returning this reply.
          void readFile(sourcePath).then((raw) => {
            const rows = zstdDecompressSync(raw).toString().trimEnd().split("\n");
            replayed.push(
              rows.slice(1).map((line) => JSON.parse(line) as ReturnType<typeof responseItem>),
            );
            respond({ thread: { id: targetId } });
          });
        } else if (request.method === "thread/inject_items") {
          const params = request.params as JsonObject;
          expect(params.threadId).toBe(targetId);
          injected.push(...(params.items as unknown[]));
          respond({});
        } else if (request.method === "turn/start") {
          respond({ turn: { id: randomUUID(), status: "completed" } });
        } else {
          respond({ userAgent: "todo fixture", config: {} });
        }
      }
    });
    try {
      writeRequest(fixture.desktopInput, { id: 1, method, params: { threadId: childId } });
      expect(
        await fixture.collector.waitFor((message) => requestId(message, 1)),
      ).not.toHaveProperty("error");
      expect(replayed[0]?.[0]?.payload.content).toEqual([
        part(`${originalText}\n\n${SESSION_TODO_INSTRUCTIONS}`),
      ]);
      expect(replayed[0]?.[1]?.payload.content).toEqual([
        part("Preserve this message mentioning user_todo_list."),
      ]);
      expect(await readFile(sourcePath)).toEqual(originalBytes);
      expect(await readFile(childPath, "utf8")).toBe(child);

      writeRequest(fixture.desktopInput, {
        id: 2,
        method: "turn/start",
        params: { threadId: targetId, input: [{ type: "text", text: "Continue" }] },
      });
      expect(
        await fixture.collector.waitFor((message) => requestId(message, 2)),
      ).not.toHaveProperty("error");
      expect(injected).toEqual([
        { type: "message", role: "developer", content: [part(SESSION_TODOS_UNAVAILABLE)] },
      ]);
      expect(await readFile(sourcePath)).toEqual(originalBytes);
      expect(await readFile(childPath, "utf8")).toBe(child);
    } finally {
      await stopFixture(fixture);
      await rm(dir, { recursive: true, force: true });
    }
  },
);

it.each([
  ["thread/resume", "id"],
  ["thread/resume", "history"],
  ["thread/fork", "id"],
  ["thread/fork", "path"],
])("applies current developer guidance on the first Turn after %s by %s", async (method, entry) => {
  const dir = await mkdtemp(path.join(tmpdir(), "session-todos-reenable-"));
  const sessions = path.join(dir, "sessions");
  await mkdir(sessions);
  const sourceId = randomUUID();
  const targetId = method === "thread/fork" || entry === "history" ? randomUUID() : sourceId;
  const sourcePath = path.join(sessions, "source.jsonl");
  const callerInstructions = "Keep these native developer instructions.";
  const developerMessage = (text: string) => ({
    type: "message",
    role: "developer",
    content: [{ type: "input_text", text }],
  });
  let history: unknown[] = [developerMessage(callerInstructions)];
  await writeFile(
    sourcePath,
    [
      { type: "session_meta", payload: { id: sourceId } },
      { type: "response_item", payload: history[0] },
    ]
      .map((row) => `${JSON.stringify(row)}\n`)
      .join(""),
  );
  const todos = new SessionTodos(path.join(dir, "session-todos.json"), async (id) =>
    id === targetId ? { title: "Native main" } : undefined,
  );
  await todos.request({ action: "setEnabled", enabled: false });
  const fixture = createFixture({
    mappingStoreDirectory: dir,
    sessionTodos: todos,
    environment: { CODEX_HOME: dir },
  });
  const nativeRequests = new JsonLineCollector(fixture.official.stdin);
  const modelInputs: unknown[][] = [];
  const nativeThread = (id: unknown) => ({ id, cwd: dir, path: sourcePath });
  fixture.official.stdin.on("data", () => {
    for (const request of nativeRequests.messages.splice(0)) {
      if (request.id === undefined) continue;
      const params = request.params as JsonObject;
      let result: object = { userAgent: "todo fixture", config: {} };
      if (request.method === "thread/read") result = { thread: nativeThread(params.threadId) };
      if (request.method === method) {
        if (entry === "history") history = params.history as unknown[];
        if (entry === "path") expect(params.path).toBe(sourcePath);
        result = { thread: nativeThread(targetId) };
      }
      if (request.method === "thread/inject_items" && params.threadId === targetId)
        history.push(...(params.items as unknown[]));
      if (request.method === "turn/start") {
        modelInputs.push([...history]);
        result = { turn: { id: randomUUID(), status: "completed" } };
      }
      fixture.official.stdout.write(`${JSON.stringify({ id: request.id, result })}\n`);
    }
  });
  try {
    await todos.request({ action: "setEnabled", enabled: true });
    writeRequest(fixture.desktopInput, {
      id: 1,
      method,
      params: {
        threadId: sourceId,
        ...(entry === "path" ? { path: sourcePath } : {}),
        ...(entry === "history"
          ? { history: [developerMessage(`${callerInstructions}\n\n${SESSION_TODO_INSTRUCTIONS}`)] }
          : {}),
      },
    });
    expect(await fixture.collector.waitFor((message) => requestId(message, 1))).not.toHaveProperty(
      "error",
    );
    for (const id of [2, 3]) {
      writeRequest(fixture.desktopInput, {
        id,
        method: "turn/start",
        params: { threadId: targetId, input: [{ type: "text", text: "Continue" }] },
      });
      expect(
        await fixture.collector.waitFor((message) => requestId(message, id)),
      ).not.toHaveProperty("error");
    }
    const expected = [
      developerMessage(callerInstructions),
      developerMessage(SESSION_TODO_INSTRUCTIONS),
    ];
    expect(modelInputs).toEqual([expected, expected]);
  } finally {
    await stopFixture(fixture);
    await rm(dir, { recursive: true, force: true });
  }
});

it("scopes CLI capture to main Threads, rechecks the switch, and removes todos on Thread deletion", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "session-todos-host-"));
  const file = path.join(dir, "session-todos.json");
  const registry = new DelegationControlRegistry();
  const todos = new SessionTodos(file, (id) => registry.sessionTodoThread(id));
  const fixture = createFixture({
    mappingStoreDirectory: dir,
    onDelegationApi: (api) => registry.register(api),
    sessionTodos: todos,
    environment: { CODEXPLUS_CLI_PATH: "codexplus" },
  });
  const nativeRequests = new JsonLineCollector(fixture.official.stdin);
  const nativeThread = { id: randomUUID(), name: "Native main Thread", cwd: dir };
  const nativeChildThread = { id: randomUUID(), name: "Delegated native Thread", cwd: dir };
  const nativeThreads = new Map<string, typeof nativeThread>();
  const nativeStarts: unknown[] = [];
  fixture.official.stdin.on("data", () => {
    for (const request of nativeRequests.messages.splice(0)) {
      if (request.id === undefined) continue;
      let response: JsonObject = { result: { userAgent: "todo fixture" } };
      if (request.method === "thread/start") {
        nativeStarts.push(request.params);
        const thread =
          (request.params as JsonObject).approvalPolicy === "never"
            ? nativeChildThread
            : nativeThread;
        nativeThreads.set(thread.id, thread);
        response = { result: { thread } };
      } else if (request.method === "config/read") {
        response = { result: { config: { developer_instructions: "Keep this user setting." } } };
      } else if (request.method === "thread/read") {
        const thread = nativeThreads.get(String((request.params as JsonObject).threadId));
        response = thread
          ? { result: { thread } }
          : { error: { code: -32602, message: "No such native Thread" } };
      } else if (request.method === "thread/delete") {
        nativeThreads.delete(String((request.params as JsonObject).threadId));
        response = { result: {} };
      } else if (request.method === "model/list") {
        response = { result: { data: [{ model: "fixture-model", isDefault: true }] } };
      } else if (request.method === "turn/start") {
        response = { result: { turn: { id: randomUUID(), status: "completed" } } };
      }
      fixture.official.stdout.write(`${JSON.stringify({ id: request.id, ...response })}\n`);
    }
  });
  const server = await startDelegationControlServer({
    token: "fixture-token",
    api: registry,
    sessionTodos: todos,
  });
  let nextId = 100;
  /** Execute the same CLI binary entry point and loopback control request used by a Harness. */
  async function cli(threadId: string, name: string, input?: object) {
    const output = new PassThrough();
    const diagnosticOutput = new PassThrough();
    const code = await runDelegationCli({
      arguments: [name, ...(input ? ["--input-file", "-"] : [])],
      environment: {
        CODEXPLUS_THREAD_ID: threadId,
        CODEXPLUS_RUNTIME_ENDPOINT: server.endpoint,
        CODEXPLUS_RUNTIME_TOKEN: "fixture-token",
      },
      output,
      diagnosticOutput,
      ...(input ? { stdin: Readable.from([JSON.stringify(input)]) } : {}),
    });
    return { code, output: output.read()?.toString(), error: diagnosticOutput.read()?.toString() };
  }
  /** Drive the same Desktop RPC methods used for the switch, overview and native Thread deletion. */
  async function rpc(method: string, params: JsonObject) {
    const id = nextId++;
    writeRequest(fixture.desktopInput, { id, method, params });
    return fixture.collector.waitFor((message) => requestId(message, id));
  }
  try {
    expect(await rpc("thread/start", { cwd: dir })).not.toHaveProperty("error");
    expect(nativeStarts[0]).toMatchObject({
      developerInstructions: expect.stringMatching(
        /^Keep this user setting\.[\s\S]*user_todo_list/,
      ),
    });
    expect(
      await cli(nativeThread.id, "user_todo_add", { title: "Native", items: ["Verify delivery"] }),
    ).toMatchObject({ code: 0 });
    expect(await rpc("thread/delete", { threadId: nativeThread.id })).not.toHaveProperty("error");
    await vi.waitFor(async () =>
      expect(await readFile(file, "utf8")).not.toContain("Verify delivery"),
    );
    const parent = await startExternalThread(fixture, "codexplus/pi-native", 1, { cwd: dir });
    await completePiTurn(fixture, parent, nextId++);
    expect(JSON.stringify(await fixture.adapter.sessions[0]!.readSnapshot())).toContain(
      "user_todo_list",
    );
    const child = await registry.start({
      harnessId: "pi",
      task: "Read-only subtask",
      cwd: dir,
      parentThreadId: parent,
    });
    expect(await cli(child.threadId, "user_todo_list")).toMatchObject({
      code: 1,
      error: expect.stringContaining("FORBIDDEN"),
    });
    const session = fixture.adapter.sessions[1]!;
    session.succeedTurn();
    await fixture.collector.waitFor((message) =>
      turnEvent(message, "turn/completed", child.turnId),
    );
    const native = await session.readSnapshot();
    expect(JSON.stringify(native)).not.toContain("user_todo_list");
    const nativeChild = await registry.start({
      harnessId: "codex",
      task: "Read-only native subtask",
      cwd: dir,
      parentThreadId: parent,
    });
    expect(nativeChild.threadId).toBe(nativeChildThread.id);
    expect(nativeStarts[1]).not.toHaveProperty("developerInstructions");
    expect(await cli(nativeChild.threadId, "user_todo_list")).toMatchObject({
      code: 1,
      error: expect.stringContaining("FORBIDDEN"),
    });
    expect(
      await cli(parent, "user_todo_add", { title: "Before rollout", items: ["Read the logs"] }),
    ).toMatchObject({
      code: 0,
      error: undefined,
      output: expect.stringContaining("Read the logs"),
    });
    expect(await rpc(SESSION_TODOS_METHOD, { action: "overview" })).toMatchObject({
      result: {
        enabled: true,
        threads: [{ threadId: parent, groups: [{ title: "Before rollout" }] }],
      },
    });
    const invalidations = fixture.collector.messages.filter(
      (message) => message.method === SESSION_TODOS_CHANGED,
    ).length;
    expect(await rpc(SESSION_TODOS_METHOD, { action: "setEnabled", enabled: false })).toMatchObject(
      { result: { enabled: false } },
    );
    expect(
      fixture.collector.messages.filter((message) => message.method === SESSION_TODOS_CHANGED),
    ).toHaveLength(invalidations + 1);
    expect(await cli(parent, "user_todo_list")).toMatchObject({
      code: 1,
      error: expect.stringContaining("disabled"),
    });
    expect(await rpc(SESSION_TODOS_METHOD, { action: "overview" })).toMatchObject({
      result: { enabled: false, threads: [] },
    });
    expect(await rpc("thread/start", { cwd: dir })).not.toHaveProperty("error");
    expect(nativeStarts[2]).not.toHaveProperty("developerInstructions");
    const offThread = await startExternalThread(fixture, "codexplus/pi-native", nextId++, {
      cwd: dir,
    });
    await completePiTurn(fixture, offThread, nextId++, 2);
    expect(JSON.stringify(await fixture.adapter.sessions[2]!.readSnapshot())).not.toContain(
      "user_todo_list",
    );
    expect(await readFile(file, "utf8")).toContain("Read the logs");
    expect(await rpc("thread/delete", { threadId: parent })).not.toHaveProperty("error");
    await vi.waitFor(async () => {
      expect(
        await fixture.mappingStore.getDelegationByChild(
          hostThreadIdSchema.parse(nativeChild.threadId),
        ),
      ).toBeNull();
      expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
        enabled: false,
        threads: {},
        excludedNativeChildren: [nativeChild.threadId],
      });
    });
    await rpc(SESSION_TODOS_METHOD, { action: "setEnabled", enabled: true });
    expect(await rpc("thread/read", { threadId: nativeChild.threadId })).toMatchObject({
      result: { thread: { id: nativeChild.threadId } },
    });
    expect(await cli(nativeChild.threadId, "user_todo_list")).toMatchObject({
      code: 1,
      error: expect.stringContaining("FORBIDDEN"),
    });
    const reloaded = new SessionTodos(file, (id) => registry.sessionTodoThread(id));
    await expect(reloaded.tool(nativeChild.threadId, { action: "list" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(
      await cli(parent, "user_todo_add", { title: "Stale", items: ["Ignored"] }),
    ).toMatchObject({ code: 1, error: expect.stringContaining("FORBIDDEN") });
  } finally {
    await server.close();
    registry.close();
    await stopFixture(fixture);
  }
});
