import { PassThrough } from "node:stream";

import { describe, expect, it, vi } from "vitest";

import { startDelegationControlServer } from "../src/delegation-control-server.js";
import { runDelegationCli } from "../src/delegation-cli.js";
import {
  DELEGATION_RUNTIME_ENDPOINT_ENV,
  DELEGATION_RUNTIME_TOKEN_ENV,
  type DelegationControlApi,
} from "../src/delegation-types.js";
import { UsageLimitResumeService } from "../src/usage-limit-resume.js";

const TOKEN = "synthetic-token";
const LIMIT_ERROR = "usage limit reached, quota exhausted";

function authorized(body: unknown): RequestInit {
  return {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

const api = {
  listHarnesses: vi.fn(),
  inspect: vi.fn(),
  start: vi.fn(),
  send: vi.fn(),
  cancel: vi.fn(),
  read: vi.fn(),
  wait: vi.fn(),
  answer: vi.fn(),
  list: vi.fn(),
} as unknown as DelegationControlApi;

describe("usage limit resume control routes", () => {
  it("lists and cancels a queued resume over HTTP", async () => {
    const resume = new UsageLimitResumeService({
      read: async () => ({ activeTurnId: null }),
      send: async () => {},
    });
    expect(
      await resume.noteFailure({
        threadId: "thread-1",
        source: "schedule",
        errorMessage: LIMIT_ERROR,
      }),
    ).toBe(true);
    const server = await startDelegationControlServer({
      token: TOKEN,
      api,
      resumeApi: resume,
    });
    try {
      const post = (route: string, body: unknown) =>
        fetch(`${server.endpoint}${route}`, authorized(body));
      const listed = await (await post("/v1/resume/list", {})).json();
      expect(listed.resumes).toEqual([
        expect.objectContaining({ threadId: "thread-1", source: "schedule", attempts: 0 }),
      ]);
      expect(await (await post("/v1/resume/cancel", { threadId: "thread-1" })).json()).toEqual({
        cancelled: true,
      });
      expect(await (await post("/v1/resume/cancel", { threadId: "thread-1" })).json()).toEqual({
        cancelled: false,
      });
      expect(await (await post("/v1/resume/list", {})).json()).toEqual({ resumes: [] });
      const invalid = await post("/v1/resume/cancel", {});
      expect(invalid.status).toBe(400);
      expect(await invalid.json()).toMatchObject({ error: { code: "INVALID_ARGUMENT" } });
    } finally {
      await server.close();
      resume.stop();
    }
  });

  it("routes resume CLI commands to the control server", async () => {
    const environment = {
      [DELEGATION_RUNTIME_ENDPOINT_ENV]: "http://127.0.0.1:4321",
      [DELEGATION_RUNTIME_TOKEN_ENV]: TOKEN,
    };
    const seen: Array<{ path: string; body: unknown }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ path: new URL(String(url)).pathname, body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ cancelled: true }), { status: 200 });
    }) as typeof fetch;
    const run = async (arguments_: string[]) => {
      const output = new PassThrough();
      const code = await runDelegationCli({
        arguments: ["resume", ...arguments_],
        environment,
        output,
        diagnosticOutput: new PassThrough(),
        fetchImpl,
      });
      return { code, body: output.read()?.toString() ?? "" };
    };
    expect((await run(["list"])).code).toBe(0);
    expect((await run(["cancel", "codex://threads/thread-1"])).code).toBe(0);
    expect(seen).toEqual([
      { path: "/v1/resume/list", body: {} },
      { path: "/v1/resume/cancel", body: { threadId: "thread-1" } },
    ]);
    expect((await run(["cancel"])).code).toBe(1);
  });
});
