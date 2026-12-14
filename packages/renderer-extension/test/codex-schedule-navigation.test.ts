import { describe, expect, it } from "vitest";
import { openCodexThread } from "../src/codex-schedule-navigation.js";

function ownerWindow(): {
  window: Window;
  posts: { message: unknown; targetOrigin: string }[];
} {
  const posts: { message: unknown; targetOrigin: string }[] = [];
  return {
    posts,
    window: {
      location: { href: "app://-/index.html" },
      postMessage(message: unknown, targetOrigin: string) {
        posts.push({ message, targetOrigin });
      },
    } as unknown as Window,
  };
}

describe("openCodexThread", () => {
  it("opens a Thread through the Desktop route message", async () => {
    const { window, posts } = ownerWindow();

    await openCodexThread("thread id", new AbortController().signal, window);

    expect(posts).toEqual([
      {
        message: { type: "navigate-to-route", path: "/local/thread%20id" },
        targetOrigin: "*",
      },
    ]);
  });

  it("does not navigate when the request is already aborted", async () => {
    const { window, posts } = ownerWindow();
    const controller = new AbortController();
    controller.abort();

    await expect(openCodexThread("thread-1", controller.signal, window)).rejects.toThrow();

    expect(posts).toEqual([]);
  });
});
