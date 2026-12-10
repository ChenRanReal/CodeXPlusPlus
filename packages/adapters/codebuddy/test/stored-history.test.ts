import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CodeBuddyAdapter } from "../src/codebuddy-adapter.js";
import { CODEBUDDY_ID } from "../src/common.js";
import { codeBuddyPrimaryHistoryPath } from "../src/history.js";
import type { CodeBuddyClientFactory } from "../src/acp-client.js";

const temporary: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("CodeBuddy stored history", () => {
  it("projects the native transcript without starting ACP", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "codexhost-codebuddy-stored-"));
    temporary.push(root);
    const cwd = root;
    const environment = { CODEBUDDY_CONFIG_DIR: path.join(root, "config") };
    const nativeRef = {
      harnessId: CODEBUDDY_ID,
      nativeSessionId: "session1",
      formatVersion: 1 as const,
    };
    const file = codeBuddyPrimaryHistoryPath(cwd, nativeRef, environment);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(
      file,
      `${JSON.stringify({
        type: "message",
        role: "user",
        id: "user",
        sessionId: "session1",
        cwd,
        content: [{ type: "input_text", text: "hi" }],
      })}\n`,
    );
    const clientFactory = vi.fn(() => {
      throw new Error("native process started");
    }) as unknown as CodeBuddyClientFactory;
    const adapter = new CodeBuddyAdapter({ environment, clientFactory });
    try {
      const result = await adapter.readStoredHistory({ cwd, nativeRef, environment });
      expect(clientFactory).not.toHaveBeenCalled();
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.snapshot.turns).toHaveLength(1);
      expect(JSON.stringify(result.value.snapshot)).toContain("hi");
      expect(result.value.capabilities.history.fork).toBe(true);
    } finally {
      await adapter.close();
    }
  });
});
