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
  type DelegationControlApi,
  type DelegationStartInput,
} from "../src/delegation-types.js";
import { SourceService } from "../src/sources/source-service.js";
import { SourceStore } from "../src/sources/source-store.js";

const TOKEN = "synthetic-token";
const COMMENT_URL = "https://github.com/acme/cnc/issues/12#issuecomment-1";

function authorized(body: unknown): RequestInit {
  return {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

function issuePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    number: 12,
    title: "Crash on startup",
    body: "It crashes immediately after launch.",
    html_url: "https://github.com/acme/cnc/issues/12",
    labels: [{ name: "bug" }],
    user: { login: "reporter" },
    created_at: "2026-12-12T00:00:00Z",
    updated_at: "2026-12-12T00:00:00Z",
    ...overrides,
  };
}

interface GithubCall {
  url: string;
  method: string;
  body?: string;
}

function githubFetch(calls: GithubCall[], issues: Record<string, unknown>[]): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url: String(url), method, ...(init?.body ? { body: String(init.body) } : {}) });
    return new Response(JSON.stringify(method === "POST" ? { html_url: COMMENT_URL } : issues), {
      status: 200,
    });
  }) as typeof fetch;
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

describe("source control routes", () => {
  it("runs the add -> poll -> inbox -> writeback chain without exposing the token", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "codexhost-sources-"));
    const calls: GithubCall[] = [];
    const started: DelegationStartInput[] = [];
    const api = stubApi(async (input) => {
      started.push(input);
      return { threadId: "review-thread" };
    });
    const sources = new SourceService({
      store: new SourceStore(path.join(directory, "sources.json")),
      start: api.start,
      fetchImpl: githubFetch(calls, [issuePayload()]),
    });
    const server = await startDelegationControlServer({ token: TOKEN, api, sourceApi: sources });
    try {
      const post = (route: string, body: unknown) =>
        fetch(`${server.endpoint}${route}`, authorized(body));

      const added = await (
        await post("/v1/source/add", {
          id: "gh-main",
          provider: "github",
          repo: "acme/cnc",
          token: "secret-token",
          labels: ["bug"],
          cwd: "/repos/cnc",
          permissionModeId: "read-only",
        })
      ).json();
      expect(added).toEqual({ id: "gh-main", repo: "acme/cnc", hasToken: true });

      const listed = await (await post("/v1/source/list", {})).json();
      expect(listed).toEqual({
        sources: [
          {
            id: "gh-main",
            provider: "github",
            repo: "acme/cnc",
            labels: ["bug"],
            cwd: "/repos/cnc",
            permissionModeId: "read-only",
            hasToken: true,
          },
        ],
      });
      expect(JSON.stringify(listed)).not.toContain("secret-token");

      const polled = await (await post("/v1/source/poll", {})).json();
      expect(polled).toEqual({ polled: 1, imported: 1, skipped: 0, failures: [] });
      expect(started).toHaveLength(1);
      expect(started[0]).toMatchObject({
        harnessId: "codex",
        taskName: "Review acme/cnc#12",
        cwd: "/repos/cnc",
        refs: ["https://github.com/acme/cnc/issues/12"],
      });
      expect(started[0]?.task).toContain("Review this issue read-only");
      expect(started[0]?.task).toContain("Crash on startup");

      // A second poll sees the same issue as already imported, so no new Thread is opened.
      expect(await (await post("/v1/source/poll", {})).json()).toEqual({
        polled: 1,
        imported: 0,
        skipped: 1,
        failures: [],
      });
      expect(started).toHaveLength(1);

      expect(await (await post("/v1/source/inbox", {})).json()).toEqual({
        imports: [
          expect.objectContaining({
            key: "acme/cnc#12",
            repo: "acme/cnc",
            number: 12,
            status: "reviewing",
            threadId: "review-thread",
          }),
        ],
      });

      const written = await (
        await post("/v1/source/writeback", {
          key: "acme/cnc#12",
          body: "Cause: null dereference in main.ts.",
        })
      ).json();
      expect(written).toEqual({ url: COMMENT_URL });
      expect(
        calls.some(
          (call) =>
            call.url.includes("/repos/acme/cnc/issues/12/comments") &&
            call.method === "POST" &&
            JSON.parse(call.body ?? "{}").body === "Cause: null dereference in main.ts.",
        ),
      ).toBe(true);
      expect(await (await post("/v1/source/inbox", {})).json()).toEqual({
        imports: [expect.objectContaining({ status: "reviewed" })],
      });
    } finally {
      await server.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects invalid source settings and unknown writeback keys at the Runtime boundary", async () => {
    const api = stubApi(async () => ({ threadId: "unused" }));
    const server = await startDelegationControlServer({ token: TOKEN, api });
    try {
      const post = (route: string, body: unknown) =>
        fetch(`${server.endpoint}${route}`, authorized(body));
      for (const settings of [
        { id: "Bad Id", provider: "github", repo: "acme/cnc", token: "t" },
        { id: "gh", provider: "gitlab", repo: "acme/cnc", token: "t" },
        { id: "gh", provider: "github", repo: "acme", token: "t" },
        { id: "gh", provider: "github", repo: "acme/cnc" },
        { id: "gh", provider: "github", repo: "acme/cnc", token: "t", limit: 500 },
        { id: "gh", provider: "github", repo: "acme/cnc", token: "t", extra: true },
      ]) {
        const response = await post("/v1/source/add", settings);
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({ error: { code: "INVALID_ARGUMENT" } });
      }
      // The local control server has no sourceApi, so a well-formed route is still unsupported.
      const unsupported = await post("/v1/source/list", {});
      expect(unsupported.status).toBe(400);
      expect(await unsupported.json()).toMatchObject({ error: { code: "UNSUPPORTED" } });
    } finally {
      await server.close();
    }
  });
});

describe("source CLI commands", () => {
  const environment = {
    [DELEGATION_RUNTIME_ENDPOINT_ENV]: "http://127.0.0.1:4321",
    [DELEGATION_RUNTIME_TOKEN_ENV]: TOKEN,
  };

  async function run(arguments_: string[], fetchImpl: typeof fetch) {
    const output = new PassThrough();
    const diagnosticOutput = new PassThrough();
    const code = await runDelegationCli({
      arguments: ["source", ...arguments_],
      environment,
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

  it("maps add, poll, list and inbox to their Runtime routes", async () => {
    const seen: Array<{ path: string; body: unknown }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ path: new URL(String(url)).pathname, body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    expect((await run(["list"], fetchImpl)).code).toBe(0);
    expect(
      (
        await run(
          [
            "add",
            "--id",
            "gh-main",
            "--repo",
            "acme/cnc",
            "--token",
            "ghp_secret",
            "--labels",
            "bug,triage",
            "--limit",
            "10",
            "--harness",
            "codex",
            "--permission-mode",
            "read-only",
            "--cwd",
            "/repos/cnc",
          ],
          fetchImpl,
        )
      ).code,
    ).toBe(0);
    expect((await run(["poll", "--id", "gh-main"], fetchImpl)).code).toBe(0);
    expect((await run(["inbox"], fetchImpl)).code).toBe(0);

    expect(seen.map((entry) => entry.path)).toEqual([
      "/v1/source/list",
      "/v1/source/add",
      "/v1/source/poll",
      "/v1/source/inbox",
    ]);
    expect(seen[1]?.body).toEqual({
      id: "gh-main",
      provider: "github",
      repo: "acme/cnc",
      token: "ghp_secret",
      labels: ["bug", "triage"],
      limit: 10,
      harnessId: "codex",
      permissionModeId: "read-only",
      cwd: path.resolve(process.cwd(), "/repos/cnc"),
    });
    expect(seen[2]?.body).toEqual({ id: "gh-main" });
  });

  it("sends a review body from --body-file and rejects unknown options", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "codexhost-source-cli-"));
    const file = path.join(directory, "analysis.md");
    await writeFile(file, "Cause: null dereference\n");
    const seen: Array<{ path: string; body: unknown }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ path: new URL(String(url)).pathname, body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ url: COMMENT_URL }), { status: 200 });
    }) as typeof fetch;
    try {
      const result = await run(
        ["writeback", "--key", "acme/cnc#12", "--body-file", file],
        fetchImpl,
      );
      expect(result.code).toBe(0);
      expect(JSON.parse(result.body)).toEqual({ url: COMMENT_URL });
      expect(seen[0]?.body).toEqual({
        key: "acme/cnc#12",
        body: "Cause: null dereference",
      });
      const invalid = await run(["poll", "--unknown", "x"], fetchImpl);
      expect(invalid.code).toBe(1);
      expect(JSON.parse(invalid.error)).toMatchObject({ error: { code: "INVALID_ARGUMENT" } });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
