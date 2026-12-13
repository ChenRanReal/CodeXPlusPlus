import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  commentOnGithubIssue,
  listOpenGithubIssues,
  type GithubIssueItem,
  type GithubSourceSettings,
} from "../src/sources/github-source.js";
import { SourceService } from "../src/sources/source-service.js";
import { SourceStore } from "../src/sources/source-store.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

async function temporaryStore(): Promise<SourceStore> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "sources-"));
  temporaryDirectories.push(directory);
  return new SourceStore(path.join(directory, "sources.json"));
}

const SETTINGS: GithubSourceSettings = {
  id: "cnc",
  provider: "github",
  repo: "acme/cnc",
  token: "secret-token",
  harnessId: "codex",
  cwd: "D:/work/cnc",
};

function issuePayload(overrides: Record<string, unknown> = {}) {
  return {
    number: 12,
    title: "Spindle stops on tool change",
    body: "After a tool change the spindle stays idle.",
    html_url: "https://github.com/acme/cnc/issues/12",
    labels: [{ name: "bug" }, { name: "cnc" }],
    user: { login: "operator" },
    created_at: "2026-12-11T09:00:00Z",
    updated_at: "2026-12-11T10:00:00Z",
    ...overrides,
  };
}

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

describe("listOpenGithubIssues", () => {
  it("drops pull requests and issues missing a required label", async () => {
    const calls: string[] = [];
    const issues = await listOpenGithubIssues(
      { ...SETTINGS, labels: ["bug", "cnc"] },
      {
        fetchImpl: (async (url: string | URL | Request) => {
          calls.push(String(url));
          return jsonResponse([
            issuePayload(),
            issuePayload({ number: 13, title: "Bump deps", pull_request: { url: "x" } }),
            issuePayload({ number: 14, title: "Docs", labels: [{ name: "docs" }] }),
          ]);
        }) as typeof fetch,
      },
    );
    expect(issues.map((issue) => issue.key)).toEqual(["acme/cnc#12"]);
    expect(calls[0]).toContain("/repos/acme/cnc/issues");
  });
});

describe("SourceService", () => {
  it("imports a new issue once and starts a read-only review Thread", async () => {
    const store = await temporaryStore();
    await store.addSource(SETTINGS);
    const started: Array<{ task: string; taskName: string; cwd?: string; refs: string[] }> = [];
    const service = new SourceService({
      store,
      start: async (input) => {
        started.push(input);
        return { threadId: "thread-1" };
      },
      fetchImpl: (async () => jsonResponse([issuePayload()])) as typeof fetch,
    });

    const first = await service.poll();
    expect(first).toEqual({ polled: 1, imported: 1, skipped: 0, failures: [] });
    expect(started).toHaveLength(1);
    expect(started[0]?.taskName).toBe("Review acme/cnc#12");
    expect(started[0]?.task).toContain("Spindle stops on tool change");
    expect(started[0]?.task).toContain("Do not modify files");
    expect(started[0]?.refs).toEqual(["https://github.com/acme/cnc/issues/12"]);
    expect(started[0]?.cwd).toBe("D:/work/cnc");

    const second = await service.poll();
    expect(second).toEqual({ polled: 1, imported: 0, skipped: 1, failures: [] });
    expect(started).toHaveLength(1);
    expect((await service.inbox())[0]).toMatchObject({
      key: "acme/cnc#12",
      threadId: "thread-1",
      status: "reviewing",
    });
  });

  it("records a failed review without losing the issue", async () => {
    const store = await temporaryStore();
    await store.addSource(SETTINGS);
    const service = new SourceService({
      store,
      start: async () => {
        throw new Error("harness unavailable");
      },
      fetchImpl: (async () => jsonResponse([issuePayload()])) as typeof fetch,
    });
    const summary = await service.poll();
    expect(summary.imported).toBe(0);
    expect(summary.failures).toEqual([{ sourceId: "cnc", message: "harness unavailable" }]);
    expect((await service.inbox())[0]).toMatchObject({ key: "acme/cnc#12", status: "failed" });
  });

  it("writes a comment back on the imported issue", async () => {
    const store = await temporaryStore();
    await store.addSource(SETTINGS);
    const requests: Array<{ url: string; body: string | undefined }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      const target = String(url);
      if (target.includes("/comments")) {
        requests.push({ url: target, body: init?.body ? String(init.body) : undefined });
        return jsonResponse({ html_url: "https://github.com/acme/cnc/issues/12#comment-1" });
      }
      return jsonResponse([issuePayload()]);
    }) as typeof fetch;
    const service = new SourceService({
      store,
      start: async () => ({ threadId: "thread-1" }),
      fetchImpl,
    });
    await service.poll();
    const result = await service.writeback({ key: "acme/cnc#12", body: "Root cause: ..." });
    expect(result.url).toBe("https://github.com/acme/cnc/issues/12#comment-1");
    const comment = requests.at(-1);
    expect(comment?.url).toContain("/repos/acme/cnc/issues/12/comments");
    expect(comment?.body).toContain("Root cause");
  });

  it("injects only new issue comments into the review Thread", async () => {
    const store = await temporaryStore();
    await store.addSource(SETTINGS);
    const sent: string[] = [];
    const fetchImpl = (async (url: string | URL | Request) => {
      const target = String(url);
      if (target.includes("/comments")) {
        return jsonResponse([
          {
            id: 1,
            body: "Can you check the spindle PLC?",
            html_url: "https://github.com/acme/cnc/issues/12#issuecomment-1",
            created_at: "2026-12-12T11:00:00Z",
            user: { login: "reporter" },
          },
          {
            id: 2,
            body: "Also happens on cold start.",
            html_url: "https://github.com/acme/cnc/issues/12#issuecomment-2",
            created_at: "2026-12-12T12:00:00Z",
            user: { login: "reporter" },
          },
        ]);
      }
      return jsonResponse([issuePayload()]);
    }) as typeof fetch;
    const service = new SourceService({
      store,
      start: async () => ({ threadId: "thread-1" }),
      send: async (_threadId, text) => {
        sent.push(text);
      },
      fetchImpl,
    });
    await service.poll();
    const first = await service.sync();
    expect(first.injected).toBe(2);
    expect(sent[0]).toContain("Can you check the spindle PLC?");
    const second = await service.sync();
    expect(second.injected).toBe(0);
    expect(sent).toHaveLength(1);
  });

  it("stops a reviewing Thread when the issue closes or loses the assignee", async () => {
    const store = await temporaryStore();
    await store.addSource({ ...SETTINGS, assignee: "codexhost" });
    const cancelled: string[] = [];
    const fetchImpl = (async (url: string | URL | Request) => {
      const target = String(url);
      if (target.endsWith("/issues/12")) {
        return jsonResponse({
          number: 12,
          state: "open",
          title: "Spindle stops",
          html_url: "https://github.com/acme/cnc/issues/12",
          updated_at: "2026-12-12T12:00:00Z",
          assignees: [{ login: "someone-else" }],
        });
      }
      return jsonResponse([issuePayload()]);
    }) as typeof fetch;
    const service = new SourceService({
      store,
      start: async () => ({ threadId: "thread-1" }),
      cancel: async (threadId) => {
        cancelled.push(threadId);
      },
      fetchImpl,
    });
    await service.poll();
    const summary = await service.reconcile();
    expect(summary.stopped).toBe(1);
    expect(cancelled).toEqual(["thread-1"]);
    expect((await service.inbox())[0]).toMatchObject({
      status: "stopped",
      stopReason: expect.stringContaining("codexhost"),
    });
  });
});

describe("commentOnGithubIssue", () => {
  it("reports the GitHub status without echoing the token", async () => {
    const fetchImpl = (async () =>
      new Response("{}", { status: 403, statusText: "Forbidden" })) as typeof fetch;
    await expect(commentOnGithubIssue(SETTINGS, 12, "hi", { fetchImpl })).rejects.toThrow(
      /403 Forbidden/u,
    );
    await expect(commentOnGithubIssue(SETTINGS, 12, "hi", { fetchImpl })).rejects.not.toThrow(
      /secret-token/u,
    );
  });
});

describe("SourceStore", () => {
  it("round-trips settings and import history on disk", async () => {
    const store = await temporaryStore();
    await store.addSource(SETTINGS);
    await store.recordImport({
      key: "acme/cnc#12",
      provider: "github",
      repo: "acme/cnc",
      number: 12,
      title: "Spindle stops",
      url: "https://github.com/acme/cnc/issues/12",
      importedAt: "2026-12-12T00:00:00.000Z",
      threadId: "thread-1",
      status: "reviewing",
    });
    expect(await store.listSources()).toHaveLength(1);
    expect(await store.hasImported("acme/cnc#12")).toBe(true);
  });
});
