import { describe, expect, it } from "vitest";

import { replaceFile } from "../src/atomic-replace.js";

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

describe("replaceFile", () => {
  it.each(["EPERM", "EBUSY", "EACCES"])(
    "retries transient Windows %s lock errors with exponential backoff until rename succeeds",
    async (code) => {
      const delays: number[] = [];
      let attempts = 0;
      await replaceFile("tmp", "target", {
        platform: "win32",
        baseDelayMs: 10,
        delayImpl: async (ms) => {
          delays.push(ms);
        },
        renameImpl: async () => {
          attempts += 1;
          if (attempts < 3) throw errno(code);
        },
      });
      expect(attempts).toBe(3);
      expect(delays).toEqual([10, 20]);
    },
  );

  it("rethrows after exhausting Windows retry attempts", async () => {
    const delays: number[] = [];
    await expect(
      replaceFile("tmp", "target", {
        platform: "win32",
        maxAttempts: 4,
        baseDelayMs: 5,
        delayImpl: async (ms) => {
          delays.push(ms);
        },
        renameImpl: async () => {
          throw errno("EPERM");
        },
      }),
    ).rejects.toMatchObject({ code: "EPERM" });
    expect(delays).toEqual([5, 10, 20]);
  });

  it("does not retry non-transient errors on Windows or EPERM on POSIX", async () => {
    const delays: number[] = [];
    await expect(
      replaceFile("tmp", "target", {
        platform: "win32",
        delayImpl: async (ms) => {
          delays.push(ms);
        },
        renameImpl: async () => {
          throw errno("ENOENT");
        },
      }),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      replaceFile("tmp", "target", {
        platform: "linux",
        delayImpl: async (ms) => {
          delays.push(ms);
        },
        renameImpl: async () => {
          throw errno("EPERM");
        },
      }),
    ).rejects.toMatchObject({ code: "EPERM" });
    expect(delays).toEqual([]);
  });
});
