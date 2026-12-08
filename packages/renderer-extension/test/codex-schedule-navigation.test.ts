import { describe, expect, it } from "vitest";
import { openCodexThread } from "../src/codex-schedule-navigation.js";

const entry = "app://-/assets/entry.js";

function ownerWindow(): Window {
  return {
    location: { href: "app://-/index.html" },
    document: { querySelectorAll: () => [] },
    __codexhostLoadedModulesV1: {
      complete: true,
      documentUrl: "app://-/index.html",
      urls: [entry],
    },
  } as unknown as Window;
}

function bundled(cache: Record<string, unknown>): Record<string, unknown> {
  const runtime = Object.assign(
    () => {
      throw new Error("The bundled runtime must not be called during discovery");
    },
    { c: cache, m: {} },
  );
  return { __webpack_require__: runtime };
}

function compiledExport(name: string, value: unknown): { exports: object } {
  const exports = {};
  Object.defineProperty(exports, name, {
    enumerable: true,
    get: new Function("binding", "return ()=>binding")(value) as () => unknown,
  });
  return { exports };
}

function recordingBus(handlers: unknown) {
  const messages: unknown[] = [];
  return {
    handlers,
    dispatchHostMessage(message: unknown) {
      messages.push(message);
    },
    messages,
  };
}

describe("openCodexThread", () => {
  it("opens a thread when route listeners live in a plain object", async () => {
    const handlers = Object.create(null) as Record<string, Set<() => void>>;
    handlers["navigate-to-route"] = new Set([() => undefined]);
    const idle = recordingBus(Object.create(null));
    const live = recordingBus(handlers);
    const imported = async () =>
      bundled({
        idle: compiledExport("O1", idle),
        live: compiledExport("O1", live),
      });

    await openCodexThread("thread id", new AbortController().signal, ownerWindow(), imported);

    expect(live.messages).toEqual([{ type: "navigate-to-route", path: "/local/thread%20id" }]);
    expect(idle.messages).toEqual([]);
  });

  it("opens a thread when route listeners live in a Map", async () => {
    const live = recordingBus(new Map([["navigate-to-route", new Set()]]));
    const imported = async () => bundled({ live: compiledExport("O1", live) });

    await openCodexThread("thread-1", new AbortController().signal, ownerWindow(), imported);

    expect(live.messages).toEqual([{ type: "navigate-to-route", path: "/local/thread-1" }]);
  });

  it("reports unavailable navigation when no route listener is registered", async () => {
    const idle = recordingBus(Object.create(null));
    const imported = async () => bundled({ idle: compiledExport("O1", idle) });

    await expect(
      openCodexThread("thread-1", new AbortController().signal, ownerWindow(), imported),
    ).rejects.toThrow("Codex navigation is unavailable");
    expect(idle.messages).toEqual([]);
  });
});
