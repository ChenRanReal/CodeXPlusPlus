import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";

import { describe, expect, it, vi } from "vitest";

import { startDelegationControlServer } from "../src/delegation-control-server.js";
import { runDelegationCli } from "../src/delegation-cli.js";
import {
  DELEGATION_RUNTIME_ENDPOINT_ENV,
  DELEGATION_RUNTIME_TOKEN_ENV,
  DELEGATION_THREAD_ID_ENV,
  type DelegationControlApi,
  type DelegationStartInput,
} from "../src/delegation-types.js";
import { AgentService } from "../src/agents/agent-service.js";
import { AgentStore } from "../src/agents/agent-store.js";

const TOKEN = "synthetic-token";

function authorized(body: unknown): RequestInit {
  return {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

function stubApi(start: (input: DelegationStartInput) => Promise<{ threadId: string }>) {
  return {
    listHarnesses: vi.fn(),
    inspect: vi.fn(),
    start,
    send: vi.fn(),
    cancel: vi.fn(),
    read: vi.fn(),
    wait: vi.fn(),
    answer: vi.fn(),
    list: vi.fn(),
  } as unknown as DelegationControlApi;
}

async function agentService(directory: string): Promise<AgentService> {
  return new AgentService({
    store: new AgentStore(path.join(directory, "agents.json")),
    projectKey: async (cwd) => `/main${path.resolve(cwd)}`,
  });
}

describe("agent control routes", () => {
  it("runs the add -> start -> pending memory -> accept chain through HTTP", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "codexhost-agents-"));
    const started: DelegationStartInput[] = [];
    const api = stubApi(async (input) => {
      started.push(input);
      return { threadId: `thread-${started.length}` };
    });
    const agents = await agentService(directory);
    const server = await startDelegationControlServer({ token: TOKEN, api, agentApi: agents });
    try {
      const post = (route: string, body: unknown) =>
        fetch(`${server.endpoint}${route}`, authorized(body));

      const added = await (
        await post("/v1/agent/add", {
          id: "reviewer",
          name: "Reviewer",
          harnessId: "codex",
          description: "Reviews changes.",
          instructions: "Report findings as a list.",
          permissionModeId: "read-only",
        })
      ).json();
      expect(added).toMatchObject({
        agent: { id: "reviewer", harnessId: "codex", memoryEnabled: true },
      });

      expect(await (await post("/v1/agent/list", {})).json()).toEqual({
        agents: [expect.objectContaining({ id: "reviewer", permissionModeId: "read-only" })],
      });

      // delegate start with an agent supplies the Harness and composes instructions and memory.
      const first = await (
        await post("/v1/delegate/start", {
          agent: "reviewer",
          task: "Review the parser",
        })
      ).json();
      expect(first).toEqual({ threadId: "thread-1" });
      expect(started[0]).toMatchObject({
        harnessId: "codex",
        taskPermissionMode: "read-only",
      });
      expect(started[0]?.task).toContain("Report findings as a list.");
      expect(started[0]?.task.endsWith("Task:\nReview the parser")).toBe(true);

      // The started Thread writes its own agent's memory, and that write waits for the user.
      const saved = await (
        await post("/v1/agent/memory/save", {
          agentId: "reviewer",
          text: "The parser tests need NODE_OPTIONS",
          callerThreadId: "thread-1",
        })
      ).json();
      expect(saved).toMatchObject({ outcome: "saved", memory: { status: "pending" } });
      const entryId = (saved as { memory: { id: string } }).memory.id;

      // A Thread that runs as no agent cannot write agent memory at all.
      const foreign = await post("/v1/agent/memory/save", {
        agentId: "reviewer",
        text: "From an unbound thread",
        callerThreadId: "thread-9",
      });
      expect(foreign.status).toBe(400);
      expect(await foreign.json()).toMatchObject({ error: { code: "INVALID_ARGUMENT" } });

      // Pending entries are not given to the next start.
      const second = await (
        await post("/v1/delegate/start", {
          agent: "reviewer",
          task: "Review again",
        })
      ).json();
      expect(second).toEqual({ threadId: "thread-2" });
      expect(started[1]?.task).not.toContain("NODE_OPTIONS");

      const accepted = await (
        await post("/v1/agent/memory/accept", {
          agentId: "reviewer",
          entryId,
        })
      ).json();
      expect(accepted).toMatchObject({ memory: { status: "active" } });

      const third = await (
        await post("/v1/delegate/start", {
          agent: "reviewer",
          task: "Review once more",
        })
      ).json();
      expect(third).toEqual({ threadId: "thread-3" });
      expect(started[2]?.task).toContain(
        `[${entryId}] (everywhere) The parser tests need NODE_OPTIONS`,
      );

      const listed = await (await post("/v1/agent/memory/list", { agentId: "reviewer" })).json();
      expect(listed).toMatchObject({ enabled: true });
      expect((listed as { memories: unknown[] }).memories).toHaveLength(1);

      expect(
        await (await post("/v1/agent/memory/forget", { agentId: "reviewer", entryId })).json(),
      ).toEqual({ forgotten: true });
      expect(await (await post("/v1/agent/memory/clear", { agentId: "reviewer" })).json()).toEqual({
        cleared: 0,
      });
      expect(await (await post("/v1/agent/remove", { id: "reviewer" })).json()).toEqual({
        removed: true,
      });
    } finally {
      await server.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects invalid agent profiles and unknown options at the Runtime boundary", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "codexhost-agents-"));
    const api = stubApi(async () => ({ threadId: "unused" }));
    const agents = await agentService(directory);
    const server = await startDelegationControlServer({ token: TOKEN, api, agentApi: agents });
    try {
      const post = (route: string, body: unknown) =>
        fetch(`${server.endpoint}${route}`, authorized(body));
      for (const profile of [
        { id: "Bad Id", name: "n", harnessId: "codex" },
        { id: "ok", name: "", harnessId: "codex" },
        { id: "ok", name: "n" },
        { id: "ok", name: "n", harnessId: "codex", memoryEnabled: "yes" },
        { id: "ok", name: "n", harnessId: "codex", permissionModeId: "read only" },
        { id: "ok", name: "n", harnessId: "codex", instructions: "x".repeat(20_001) },
        { id: "ok", name: "n", harnessId: "codex", extra: true },
      ]) {
        const response = await post("/v1/agent/add", profile);
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({ error: { code: "INVALID_ARGUMENT" } });
      }
      const badScope = await post("/v1/agent/memory/save", {
        agentId: "ok",
        text: "Note",
        scope: "galaxy",
      });
      expect(badScope.status).toBe(400);
      // A local control server without an agent API reports the capability as unsupported.
      const bare = await startDelegationControlServer({ token: TOKEN, api });
      try {
        const response = await fetch(`${bare.endpoint}/v1/agent/list`, authorized({}));
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({ error: { code: "UNSUPPORTED" } });
      } finally {
        await bare.close();
      }
    } finally {
      await server.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("agent CLI commands", () => {
  const environment = {
    [DELEGATION_RUNTIME_ENDPOINT_ENV]: "http://127.0.0.1:4321",
    [DELEGATION_RUNTIME_TOKEN_ENV]: TOKEN,
  };

  async function run(
    arguments_: string[],
    fetchImpl: typeof fetch,
    overrides: NodeJS.ProcessEnv = {},
  ) {
    const output = new PassThrough();
    const diagnosticOutput = new PassThrough();
    const code = await runDelegationCli({
      arguments: arguments_,
      environment: { ...environment, ...overrides },
      output,
      diagnosticOutput,
      fetchImpl,
    });
    return {
      code,
      body: (output.read()?.toString() ?? "") as string,
      error: (diagnosticOutput.read()?.toString() ?? "") as string,
    };
  }

  it("maps agent and memory commands to their Runtime routes", async () => {
    const seen: Array<{ path: string; body: unknown }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ path: new URL(String(url)).pathname, body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    expect((await run(["agent", "list"], fetchImpl)).code).toBe(0);
    expect(
      (
        await run(
          [
            "agent",
            "add",
            "--id",
            "reviewer",
            "--name",
            "Reviewer",
            "--harness",
            "codex",
            "--instructions",
            "--report findings",
            "--permission-mode",
            "read-only",
            "--memory",
            "false",
          ],
          fetchImpl,
        )
      ).code,
    ).toBe(0);
    expect((await run(["agent", "remove", "--id", "reviewer"], fetchImpl)).code).toBe(0);
    expect((await run(["memory", "list", "--agent", "reviewer"], fetchImpl)).code).toBe(0);
    expect(
      (await run(["memory", "accept", "--agent", "reviewer", "--entry", "m1"], fetchImpl)).code,
    ).toBe(0);
    expect(
      (await run(["memory", "forget", "--agent", "reviewer", "--entry", "m1"], fetchImpl)).code,
    ).toBe(0);
    expect((await run(["memory", "clear", "--agent", "reviewer"], fetchImpl)).code).toBe(0);

    expect(seen.map((entry) => entry.path)).toEqual([
      "/v1/agent/list",
      "/v1/agent/add",
      "/v1/agent/remove",
      "/v1/agent/memory/list",
      "/v1/agent/memory/accept",
      "/v1/agent/memory/forget",
      "/v1/agent/memory/clear",
    ]);
    // --instructions is free text: a dash-leading value is not taken for another option.
    expect(seen[1]?.body).toEqual({
      id: "reviewer",
      name: "Reviewer",
      harnessId: "codex",
      instructions: "--report findings",
      permissionModeId: "read-only",
      memoryEnabled: false,
    });
  });

  it("sends the calling Thread with a memory save and reads --text-file", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "codexhost-agent-cli-"));
    const file = path.join(directory, "note.txt");
    await writeFile(file, "The user wants findings ordered by severity\n");
    const seen: Array<{ path: string; body: unknown }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ path: new URL(String(url)).pathname, body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ memory: { id: "m1" }, outcome: "saved" }), {
        status: 200,
      });
    }) as typeof fetch;
    try {
      const fromThread = await run(
        ["memory", "save", "--agent", "reviewer", "--text-file", file],
        fetchImpl,
        { [DELEGATION_THREAD_ID_ENV]: "thread-1" },
      );
      expect(fromThread.code).toBe(0);
      expect(seen[0]?.body).toEqual({
        agentId: "reviewer",
        text: "The user wants findings ordered by severity",
        callerThreadId: "thread-1",
      });

      // With no calling Thread, the save is the user's and takes effect at once.
      const fromUser = await run(
        [
          "memory",
          "save",
          "--agent",
          "reviewer",
          "--text",
          "Keep this",
          "--scope",
          "project",
          "--cwd",
          "/repos/cnc",
        ],
        fetchImpl,
      );
      expect(fromUser.code).toBe(0);
      expect(seen[1]?.body).toEqual({
        agentId: "reviewer",
        text: "Keep this",
        scope: "project",
        cwd: path.resolve(process.cwd(), "/repos/cnc"),
      });

      const invalid = await run(["memory", "save", "--agent", "reviewer"], fetchImpl);
      expect(invalid.code).toBe(1);
      expect(JSON.parse(invalid.error)).toMatchObject({ error: { code: "INVALID_ARGUMENT" } });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("starts a delegation as an agent without --harness", async () => {
    const seen: Array<{ path: string; body: unknown }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ path: new URL(String(url)).pathname, body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ threadId: "thread-1" }), { status: 200 });
    }) as typeof fetch;

    expect(
      (await run(["delegate", "start", "--agent", "reviewer", "--task", "Review"], fetchImpl)).code,
    ).toBe(0);
    expect(seen[0]).toEqual({
      path: "/v1/delegate/start",
      body: { agent: "reviewer", task: "Review" },
    });

    const missing = await run(["delegate", "start", "--task", "Review"], fetchImpl);
    expect(missing.code).toBe(1);
    expect(JSON.parse(missing.error)).toMatchObject({ error: { code: "INVALID_ARGUMENT" } });
  });
});
