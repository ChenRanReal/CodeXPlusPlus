import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, expect, it } from "vitest";

import type { HarnessAdapter } from "@codexhost/harness-adapter";

import { DELEGATION_THREAD_ID_ENV } from "../src/delegation-types.js";
import {
  HarnessModelSourceStore,
  type LocalModelSourceView,
} from "../src/harness-model-sources.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

function provider(signedIn: boolean): LocalModelSourceView {
  return {
    id: "trae-cn",
    signedIn,
    ...(signedIn ? { baseUrl: "http://127.0.0.1:8792", apiKey: "chm_test" } : {}),
    models: signedIn ? [{ id: "DeepSeek-V4-Flash", name: "DeepSeek V4 Flash" }] : [],
  };
}

async function store(sources: () => { providers: readonly LocalModelSourceView[] }) {
  const directory = await mkdtemp(path.join(tmpdir(), "harness-source-"));
  directories.push(directory);
  return new HarnessModelSourceStore({ directory, sources });
}

it("keeps other agents on the official source", async () => {
  const selections = await store(() => ({ providers: [provider(true)] }));
  await expect(selections.get("pi")).resolves.toEqual({
    sourceId: "official",
    options: [{ id: "official" }],
  });
  await expect(selections.set("pi", "trae-cn")).rejects.toThrow("不能使用");
});

it("offers the local proxy to Claude Code after sign-in and applies it to new threads", async () => {
  const selections = await store(() => ({ providers: [provider(true)] }));
  expect((await selections.get("claude-code")).options.map((option) => option.id)).toEqual([
    "official",
    "trae-cn",
  ]);
  await selections.set("claude-code", "trae-cn");
  const created = await selections.choiceForOpen("claude-code", {
    kind: "create",
    cwd: "D:\\work",
    environment: {
      [DELEGATION_THREAD_ID_ENV]: "thread-1",
      ANTHROPIC_BASE_URL: "https://shell.example",
    },
  });
  expect(created.env.ANTHROPIC_BASE_URL).toBe("http://127.0.0.1:8792");
  expect(created.env.ANTHROPIC_API_KEY).toBe("chm_test");
  expect(created.env.ANTHROPIC_AUTH_TOKEN).toBe("chm_test");
  expect(created.catalog?.models.map((model) => model.ref.id)).toEqual(["DeepSeek-V4-Flash"]);

  await selections.set("claude-code", "official");
  const resumed = await selections.choiceForOpen("claude-code", {
    kind: "resume",
    cwd: "D:\\work",
    nativeRef: { harnessId: "claude-code", nativeSessionId: "native-1" },
    environment: { [DELEGATION_THREAD_ID_ENV]: "thread-1" },
  });
  expect(resumed.env.ANTHROPIC_BASE_URL).toBe("http://127.0.0.1:8792");

  const next = await selections.choiceForOpen("claude-code", {
    kind: "create",
    cwd: "D:\\work",
    environment: { [DELEGATION_THREAD_ID_ENV]: "thread-2" },
  });
  expect(next.env).toEqual({
    ANTHROPIC_BASE_URL: "",
    ANTHROPIC_API_KEY: "",
    ANTHROPIC_AUTH_TOKEN: "",
  });
});

it("writes Claude Code settings for Trae CN and restores them for official", async () => {
  const selections = await store(() => ({ providers: [provider(true)] }));
  const applied: Array<Readonly<Record<string, string>> | null> = [];
  const adapter = {
    harnessId: "claude-code",
    inspect: async () => ({ status: "missing" }),
    open: async () => ({ ok: false, error: { code: "unavailable", message: "unused" } }),
    close: async () => {},
    applyModelSourceEnv: async (env: Readonly<Record<string, string>> | null) => {
      applied.push(env);
    },
  } as unknown as HarnessAdapter;
  selections.bind("claude-code", adapter);
  await selections.set("claude-code", "trae-cn");
  expect(applied[0]).toMatchObject({
    ANTHROPIC_BASE_URL: "http://127.0.0.1:8792",
    ANTHROPIC_API_KEY: "chm_test",
  });
  await selections.set("claude-code", "official");
  expect(applied[1]).toBeNull();
});

it("leaves Claude Code untouched until a source is chosen", async () => {
  const selections = await store(() => ({ providers: [provider(true)] }));
  const choice = await selections.choiceForOpen("claude-code", {
    kind: "create",
    cwd: "D:\\work",
    environment: { [DELEGATION_THREAD_ID_ENV]: "thread-3" },
  });
  expect(choice.env).toEqual({});
});
