import { describe, expect, it } from "vitest";
import { targetPath } from "@codexplus/harness-discovery";
import {
  cliConfiguredModelIds,
  findAppSnapshot,
  probeStableSnapshot,
} from "../src/product-snapshot.js";

interface FakeEntry {
  kind: "directory" | "file";
  mode?: number;
  size?: number;
  uid?: number;
  mtimeMs?: number;
  content?: string;
}

function fakeFs(entries: Record<string, FakeEntry>) {
  return {
    lstat: (candidate: string) => {
      const entry = entries[candidate];
      if (!entry) throw new Error(`ENOENT: ${candidate}`);
      return {
        isDirectory: () => entry.kind === "directory",
        isFile: () => entry.kind === "file",
        isSymbolicLink: () => false,
        mode: entry.mode ?? (entry.kind === "directory" ? 0o40700 : 0o100600),
        size: entry.size ?? entry.content?.length ?? 0,
        uid: entry.uid ?? 501,
        mtimeMs: entry.mtimeMs ?? 0,
      };
    },
    listDirectory: (directory: string) => {
      const prefix = `${directory}/`;
      return Object.keys(entries)
        .filter(
          (candidate) =>
            candidate.startsWith(prefix) && !candidate.slice(prefix.length).includes("/"),
        )
        .map((candidate) => candidate.slice(prefix.length));
    },
    readFile: (candidate: string) => {
      const entry = entries[candidate];
      if (!entry || entry.content === undefined) throw new Error(`ENOENT: ${candidate}`);
      return entry.content;
    },
    getuid: () => 501,
  };
}

const snapshot = (ids: readonly string[]) =>
  JSON.stringify({
    agents: [{ name: "cli", models: ids }],
    models: ids.map((id) => ({ id, name: id })),
  });

const ROOT = "/Users/test/.workbuddy";
const CACHE = `${ROOT}/cache`;
const STABLE = `${CACHE}/acc-product-config-v3.json`;

describe("WorkBuddy product snapshot discovery", () => {
  it("reads only the CLI Agent's configured Model IDs", () => {
    expect(
      cliConfiguredModelIds({
        agents: [
          { name: "general-purpose", models: ["hidden"] },
          { name: " cli ", models: ["glm-5.2", "glm-5.2", "", 7, "deepseek-v4.1-flash"] },
        ],
      }),
    ).toEqual(["glm-5.2", "deepseek-v4.1-flash"]);
    expect(cliConfiguredModelIds({ agents: [{ name: "cli" }] })).toEqual([]);
    expect(cliConfiguredModelIds({})).toEqual([]);
  });

  it("accepts the stable snapshot from an isolated root", () => {
    const dependencies = fakeFs({
      [ROOT]: { kind: "directory" },
      [CACHE]: { kind: "directory" },
      [STABLE]: { kind: "file", content: snapshot(["glm-5.2"]) },
    });

    expect(probeStableSnapshot(ROOT, "darwin", dependencies)).toEqual({
      kind: "accepted",
      file: STABLE,
    });
  });

  it.each([
    ["a missing root", {}],
    [
      "a missing cache directory",
      { [ROOT]: { kind: "directory" } } satisfies Record<string, FakeEntry>,
    ],
  ])("reports %s as absent so the App folder can answer", (_description, entries) => {
    expect(probeStableSnapshot(ROOT, "darwin", fakeFs(entries))).toEqual({ kind: "absent" });
  });

  it.each([
    ["a group-writable root", { [ROOT]: { kind: "directory", mode: 0o40720 } }],
    ["a cache owned by another user", { [CACHE]: { kind: "directory", uid: 502 } }],
  ])("rejects %s instead of substituting another file", (_description, overrides) => {
    const dependencies = fakeFs({
      [ROOT]: { kind: "directory" },
      [CACHE]: { kind: "directory" },
      [STABLE]: { kind: "file", content: snapshot(["glm-5.2"]) },
      ...overrides,
    });

    expect(probeStableSnapshot(ROOT, "darwin", dependencies)).toEqual({ kind: "rejected" });
  });

  it.each([
    ["a broadly readable snapshot", { kind: "file", mode: 0o100644, size: 1 }],
    ["an empty snapshot", { kind: "file", size: 0 }],
  ] as const)("rejects %s", (_description, entry) => {
    const dependencies = fakeFs({
      [ROOT]: { kind: "directory" },
      [CACHE]: { kind: "directory" },
      [STABLE]: { ...entry, content: snapshot(["glm-5.2"]) },
    });

    expect(probeStableSnapshot(ROOT, "darwin", dependencies)).toEqual({ kind: "rejected" });
  });

  it("relies on directory ACLs for Windows snapshots instead of POSIX modes", () => {
    const paths = targetPath("win32");
    const root = paths.join("C:\\Users\\test", ".workbuddy");
    const cache = paths.join(root, "cache");
    const file = paths.join(cache, "acc-product-config-v3.json");
    const dependencies = fakeFs({
      [root]: { kind: "directory", mode: 0o40777 },
      [cache]: { kind: "directory", mode: 0o40777 },
      [file]: { kind: "file", mode: 0o100666, content: snapshot(["glm-5.2"]) },
    });

    expect(probeStableSnapshot(root, "win32", dependencies)).toEqual({ kind: "accepted", file });
  });

  it("prefers the widest CLI catalog when WorkBuddy spills both snapshots", () => {
    const narrower = `${CACHE}/acc-product-config-v3-5824-6aa7c398.json`;
    const widest = `${CACHE}/acc-product-config-v3-24560-619ae307.json`;
    const dependencies = fakeFs({
      [ROOT]: { kind: "directory" },
      [CACHE]: { kind: "directory" },
      [narrower]: {
        kind: "file",
        mtimeMs: 2_000,
        content: snapshot(["glm-5.1", "kimi-k2.5"]),
      },
      [widest]: {
        kind: "file",
        mtimeMs: 1_000,
        content: snapshot(["glm-5.4", "deepseek-v4.1-flash", "kimi-k3.1-pro"]),
      },
    });

    expect(findAppSnapshot([ROOT], "darwin", dependencies)).toBe(widest);
  });

  it("prefers the newest snapshot of equal width", () => {
    const older = `${CACHE}/acc-product-config-v3-1-old.json`;
    const newer = `${CACHE}/acc-product-config-v3-2-new.json`;
    const dependencies = fakeFs({
      [ROOT]: { kind: "directory" },
      [CACHE]: { kind: "directory" },
      [older]: { kind: "file", mtimeMs: 1_000, content: snapshot(["glm-5.4"]) },
      [newer]: { kind: "file", mtimeMs: 2_000, content: snapshot(["glm-5.4"]) },
    });

    expect(findAppSnapshot([ROOT], "darwin", dependencies)).toBe(newer);
  });

  it("ignores files that are not product snapshots and snapshots without a CLI Agent", () => {
    const unrelated = `${CACHE}/update-endpoint.json`;
    const noCli = `${CACHE}/acc-product-config-v3-3-nocli.json`;
    const usable = `${CACHE}/acc-product-config-v3-4-usable.json`;
    const dependencies = fakeFs({
      [ROOT]: { kind: "directory" },
      [CACHE]: { kind: "directory" },
      [unrelated]: { kind: "file", content: snapshot(["noise"]) },
      [noCli]: {
        kind: "file",
        mtimeMs: 9_000,
        content: JSON.stringify({ agents: [{ name: "general-purpose", models: ["hidden"] }] }),
      },
      [usable]: { kind: "file", mtimeMs: 1_000, content: snapshot(["glm-5.4"]) },
    });

    expect(findAppSnapshot([ROOT], "darwin", dependencies)).toBe(usable);
  });

  it("stays empty when the App's cache is unavailable or untrusted", () => {
    expect(findAppSnapshot([ROOT], "darwin", fakeFs({ [ROOT]: { kind: "directory" } }))).toBe(
      undefined,
    );
    expect(
      findAppSnapshot(
        [ROOT],
        "darwin",
        fakeFs({
          [ROOT]: { kind: "directory" },
          [CACHE]: { kind: "directory", mode: 0o40720 },
          [STABLE]: { kind: "file", content: snapshot(["glm-5.4"]) },
        }),
      ),
    ).toBeUndefined();
  });
});
