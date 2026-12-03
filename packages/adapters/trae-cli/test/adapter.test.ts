import type { SessionNotification } from "@agentclientprotocol/sdk";
import { describe, expect, it } from "vitest";
import { harnessModelRefSchema } from "@codexhost/shared-contracts";

import { TraeAdapter } from "../src/adapter.js";
import type { TraeSessionInfo } from "../src/models.js";
import type { TraeTransport, TraeTransportOptions } from "../src/transport.js";

function info(mode = "default"): TraeSessionInfo {
  return {
    sessionId: "session-1",
    modes: {
      currentModeId: mode,
      availableModes: [
        { id: "default", name: "Workspace Edit" },
        { id: "plan", name: "Plan" },
        { id: "auto", name: "Auto" },
        { id: "bypass_permissions", name: "Full Access" },
      ],
    },
    configOptions: [
      {
        id: "mode",
        name: "Mode",
        category: "mode",
        type: "select",
        currentValue: mode,
        options: [
          { value: "default", name: "Workspace Edit" },
          { value: "plan", name: "Plan" },
          { value: "auto", name: "Auto" },
          { value: "bypass_permissions", name: "Full Access" },
        ],
      },
      {
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue: "doubao",
        options: [{ value: "doubao", name: "Doubao" }],
      },
    ],
  };
}

class FakeTransport {
  sessionId = "";
  replay: SessionNotification[] = [];
  closed = false;
  prompts: string[] = [];
  configured: Array<[string, string]> = [];
  constructor(
    readonly options: TraeTransportOptions,
    readonly initial = info(),
  ) {}

  async open(): Promise<TraeSessionInfo> {
    this.sessionId = this.initial.sessionId;
    return this.initial;
  }

  async configure(configId: string, value: string): Promise<TraeSessionInfo> {
    this.configured.push([configId, value]);
    if (configId === "mode" && this.initial.modes) this.initial.modes.currentModeId = value;
    const option = this.initial.configOptions?.find((entry) => entry.id === configId);
    if (option?.type === "select") option.currentValue = value;
    return this.initial;
  }

  async prompt(text: string): Promise<unknown> {
    this.prompts.push(text);
    return {
      stopReason: "end_turn",
      usage: { totalTokens: 3, inputTokens: 2, outputTokens: 1, thoughtTokens: 0 },
    };
  }

  async cancel(): Promise<void> {}

  async close(): Promise<void> {
    this.closed = true;
  }
}

function adapter(transports: FakeTransport[] = []) {
  return new TraeAdapter(
    {},
    {
      resolveExecutable: () => "traecli",
      version: async () => "0.218.0",
      signedIn: async () => true,
      createTransport: (options) => {
        const transport = new FakeTransport(options);
        transports.push(transport);
        return transport as unknown as TraeTransport;
      },
    },
  );
}

describe("TRAE adapter", () => {
  it("tells an unsigned CLI to use the personal login command", async () => {
    const subject = new TraeAdapter(
      {},
      {
        resolveExecutable: () => "traecli",
        version: async () => "0.218.0",
        signedIn: async () => false,
      },
    );
    await expect(subject.inspect()).resolves.toMatchObject({
      status: "unavailable",
      error: {
        code: "authenticationRequired",
        message:
          "Sign in with a personal account: traecli --enable personal_user_login login --personal",
      },
    });
  });

  it("rejects CLI 1.0 and missing binaries before opening ACP", async () => {
    const old = new TraeAdapter(
      {},
      {
        resolveExecutable: () => "traecli",
        version: async () => "0.1.0",
        signedIn: async () => true,
      },
    );
    await expect(old.inspect()).resolves.toMatchObject({ status: "unavailable" });
    const missing = new TraeAdapter(
      {},
      {
        resolveExecutable: () => {
          throw new Error("missing");
        },
      },
    );
    await expect(missing.inspect()).resolves.toMatchObject({
      status: "notInstalled",
      error: { code: "notInstalled" },
    });
  });

  it("opens an ACP session and selects bypass for unattended access", async () => {
    const transports: FakeTransport[] = [];
    const subject = adapter(transports);
    const opened = await subject.open({
      kind: "create",
      cwd: process.cwd(),
      executionPolicy: "unattended-full-access",
    });
    expect(opened.ok).toBe(true);
    expect(transports[0]?.configured).toEqual([["mode", "bypass_permissions"]]);
    if (!opened.ok) return;
    const started = await opened.value.execute({
      type: "turn.start",
      turnId: "turn-1" as never,
      input: [{ type: "text", text: "hello" }],
    });
    expect(started.ok).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(transports[0]?.prompts).toEqual(["hello"]);
    await opened.value.close();
    expect(transports[0]?.closed).toBe(true);
  });

  it("does not fork", async () => {
    const subject = adapter();
    const result = await subject.open({
      kind: "fork",
      sourceRef: {
        harnessId: "trae-cli",
        nativeSessionId: "session-1",
        formatVersion: 1,
      },
      checkpoint: {
        harnessId: "trae-cli",
        nativeSessionId: "session-1",
        checkpointId: "checkpoint",
        formatVersion: 1,
      },
      cwd: process.cwd(),
    } as never);
    expect(result).toMatchObject({ ok: false, error: { code: "unsupported" } });
  });

  it("selects a model from the native catalog", async () => {
    const transports: FakeTransport[] = [];
    const subject = adapter(transports);
    const opened = await subject.open({ kind: "create", cwd: process.cwd() });
    if (!opened.ok) throw new Error(opened.error.message);
    const selected = await opened.value.execute({
      type: "model.select",
      model: harnessModelRefSchema.parse({ id: "doubao" }),
    });
    expect(selected.ok).toBe(true);
    expect(transports[0]?.configured).toEqual([["model", "doubao"]]);
    await opened.value.close();
  });
});
