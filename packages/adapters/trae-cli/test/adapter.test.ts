import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { SessionNotification } from "@agentclientprotocol/sdk";
import { describe, expect, it } from "vitest";
import {
  harnessModelRefSchema,
  harnessPermissionModeIdSchema,
  nativeSessionRefSchema,
  nativeTurnRefSchema,
} from "@codexplus/shared-contracts";

import { TraeAdapter } from "../src/adapter.js";
import { applyConfiguredSelection, traeState, type TraeSessionInfo } from "../src/models.js";
import {
  traeProcessExitMessage,
  type TraePromptHandlers,
  type TraeTransport,
  type TraeTransportOptions,
} from "../src/transport.js";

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

  async prompt(text: string, _handlers?: TraePromptHandlers): Promise<unknown> {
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
  it("restores scheduled turn results from the native rollout when ACP omits them", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "codexplus-trae-history-"));
    const directory = path.join(home, "cli", "sessions", "2026", "12", "04");
    const sessionId = "01a23ca2-c94b-7642-aeec-7383e5eb86ba";
    const transport = new FakeTransport(
      { cwd: home, environment: { TRAE_HOME: home } },
      {
        ...info(),
        sessionId,
      },
    );
    const nativeTurns = [
      { id: "native-interrupted", key: "msg_prompt_1", terminal: "turn_aborted" },
      { id: "native-completed", key: "msg_prompt_2", terminal: "task_complete" },
      { id: "native-unconfirmed", key: "msg_prompt_3" },
    ];
    const rollout: unknown[] = [{ type: "session_meta", payload: { id: sessionId } }];
    for (const { id, key, terminal } of nativeTurns) {
      rollout.push(
        { type: "event_msg", payload: { type: "task_started", turn_id: id } },
        {
          type: "event_msg",
          payload: {
            type: "item_completed",
            turn_id: id,
            item: {
              type: "UserMessage",
              id: key,
              content: [{ type: "text", text: "Inspect the repository." }],
            },
          },
        },
      );
      if (terminal) {
        rollout.push({
          type: "event_msg",
          payload: {
            type: terminal,
            turn_id: id,
            ...(terminal === "turn_aborted" ? { reason: "interrupted" } : {}),
          },
        });
      }
      transport.replay.push(
        {
          sessionId,
          update: {
            sessionUpdate: "user_message_chunk",
            content: { type: "text", text: "Inspect the repository." },
            messageId: key,
            ...(key === "msg_prompt_1" ? {} : { rawInput: { turnId: key } }),
          } as SessionNotification["update"],
        },
        {
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Checking repository state." },
          },
        },
      );
    }
    const subject = new TraeAdapter(
      { ...(transport.options.environment ? { environment: transport.options.environment } : {}) },
      {
        createTransport: () => transport as unknown as TraeTransport,
      },
    );
    try {
      await mkdir(directory, { recursive: true });
      await writeFile(
        path.join(directory, `rollout-2026-12-04T00-00-52-${sessionId}.jsonl`),
        rollout.map((entry) => JSON.stringify(entry)).join("\n"),
        "utf8",
      );
      const opened = await subject.open({
        kind: "resume",
        cwd: home,
        nativeRef: nativeSessionRefSchema.parse({
          harnessId: "trae-cli",
          nativeSessionId: sessionId,
          formatVersion: 1,
        }),
      });
      if (!opened.ok) throw new Error(opened.error.message);
      await expect(opened.value.readSnapshot()).resolves.toMatchObject({
        ok: true,
        value: {
          turns: [
            {
              nativeTurnRef: { nativeTurnKey: "msg_prompt_1" },
              input: [{ type: "text", text: "Inspect the repository." }],
              outcome: { status: "cancelled", reason: "interrupted" },
            },
            { nativeTurnRef: { nativeTurnKey: "msg_prompt_2" }, outcome: { status: "succeeded" } },
            {
              nativeTurnRef: { nativeTurnKey: "msg_prompt_3" },
              outcome: { status: "unknown", expectsTerminalRecord: true },
            },
          ],
        },
      });
    } finally {
      await subject.close();
      await rm(home, { recursive: true, force: true });
    }
  });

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

  it("keeps a session when the config response does not echo the selected model or mode", async () => {
    const transports: Array<{ configured: Array<[string, string]>; closed: boolean }> = [];
    const subject = new TraeAdapter(
      {},
      {
        resolveExecutable: () => "traecli",
        version: async () => "0.218.0",
        signedIn: async () => true,
        createTransport: (options) => {
          let info: TraeSessionInfo = {
            sessionId: "session-new",
            configOptions: [
              {
                id: "model",
                name: "Model",
                category: "model",
                type: "select",
                currentValue: "other",
                options: [{ value: "other", name: "Other" }],
              },
            ],
          };
          const transport = {
            sessionId: "",
            replay: [],
            options,
            configured: [] as Array<[string, string]>,
            closed: false,
            async open() {
              this.sessionId = info.sessionId;
              return info;
            },
            async configure(configId: string, value: string) {
              this.configured.push([configId, value]);
              if (configId === "model" || configId === "mode")
                info = applyConfiguredSelection(info, configId, value);
              return info;
            },
            async prompt() {
              return { stopReason: "end_turn" };
            },
            async cancel() {},
            async close() {
              this.closed = true;
            },
          };
          transports.push(transport);
          return transport as unknown as TraeTransport;
        },
      },
    );
    const opened = await subject.open({
      kind: "create",
      cwd: process.cwd(),
      model: harnessModelRefSchema.parse({ id: "DeepSeek-V4.1-Flash" }),
      permissionModeId: harnessPermissionModeIdSchema.parse("bypass_permissions"),
    });
    expect(opened.ok).toBe(true);
    expect(transports[0]?.configured).toEqual([
      ["model", "DeepSeek-V4.1-Flash"],
      ["mode", "bypass_permissions"],
    ]);
    expect(transports[0]?.closed).toBe(false);
    if (!opened.ok) return;
    const snapshot = await opened.value.readSnapshot();
    expect(snapshot.ok && snapshot.value.state?.effectiveModel?.id).toBe("DeepSeek-V4.1-Flash");
    expect(snapshot.ok && snapshot.value.state?.effectivePermissionModeId).toBe(
      "bypass_permissions",
    );
    await opened.value.close();
  });

  it("keeps a path-free process exit reason", () => {
    expect(traeProcessExitMessage(1, "startup failed D:\\secret\\trae.log")).toBe(
      "TRAE CLI process exited (1): startup failed",
    );
    expect(traeProcessExitMessage(null, "   ")).toBe("TRAE CLI process exited (signal)");
    expect(
      traeState(
        applyConfiguredSelection(
          {
            sessionId: "session-1",
            configOptions: [
              {
                id: "model",
                name: "Model",
                category: "model",
                type: "select",
                currentValue: "other",
                options: [{ value: "other", name: "Other" }],
              },
            ],
          },
          "model",
          "DeepSeek-V4.1-Flash",
        ),
      ).effectiveModel?.id,
    ).toBe("DeepSeek-V4.1-Flash");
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

  it("resumes saved live agent message IDs and splits multi-turn replay by user_message_chunk", async () => {
    const sessionId = "019441c8-cd22-7603-a812-2b945f1ca51a";
    const createTransport = (options: TraeTransportOptions) => {
      const transport = new FakeTransport(options, { ...info(), sessionId });
      transport.replay.push(
        {
          sessionId,
          update: {
            sessionUpdate: "user_message_chunk",
            content: { type: "text", text: "First prompt" },
            messageId: "msg_user_1",
          } as SessionNotification["update"],
        },
        {
          sessionId,
          update: {
            sessionUpdate: "agent_thought_chunk",
            content: { type: "text", text: "Thinking 1" },
            messageId: "rs_1",
          } as SessionNotification["update"],
        },
        {
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Reply 1" },
            messageId: "msg_0",
          } as SessionNotification["update"],
        },
        {
          sessionId,
          update: {
            sessionUpdate: "user_message_chunk",
            content: { type: "text", text: "Second prompt" },
            messageId: "msg_user_2",
          } as SessionNotification["update"],
        },
        {
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Reply 2" },
            messageId: "msg_2",
          } as SessionNotification["update"],
        },
      );
      return transport as unknown as TraeTransport;
    };
    const subject = new TraeAdapter(
      { environment: { TRAE_HOME: path.join(tmpdir(), "codexplus-trae-nonexistent") } },
      { createTransport },
    );
    const nativeRef = nativeSessionRefSchema.parse({
      harnessId: "trae-cli",
      nativeSessionId: sessionId,
      formatVersion: 1,
    });
    try {
      const resumed = await subject.open({
        kind: "resume",
        cwd: process.cwd(),
        nativeRef,
        knownTurnRefs: [
          nativeTurnRefSchema.parse({
            harnessId: "trae-cli",
            nativeSessionId: sessionId,
            nativeTurnKey: "rs_1",
            formatVersion: 1,
          }),
          nativeTurnRefSchema.parse({
            harnessId: "trae-cli",
            nativeSessionId: sessionId,
            nativeTurnKey: "msg_user_2",
            formatVersion: 1,
          }),
        ],
      });
      if (!resumed.ok) throw new Error(resumed.error.message);
      await expect(resumed.value.readSnapshot()).resolves.toMatchObject({
        ok: true,
        value: {
          turns: [
            {
              nativeTurnRef: { nativeTurnKey: "rs_1" },
              input: [{ type: "text", text: "First prompt" }],
            },
            {
              nativeTurnRef: { nativeTurnKey: "msg_user_2" },
              input: [{ type: "text", text: "Second prompt" }],
            },
          ],
        },
      });
      await resumed.value.close();

      const missing = await subject.open({
        kind: "resume",
        cwd: process.cwd(),
        nativeRef,
        knownTurnRefs: [
          nativeTurnRefSchema.parse({
            harnessId: "trae-cli",
            nativeSessionId: sessionId,
            nativeTurnKey: "missing-turn",
            formatVersion: 1,
          }),
        ],
      });
      expect(missing).toMatchObject({
        ok: false,
        error: { message: "Saved TRAE turn identity no longer exists in native history" },
      });
    } finally {
      await subject.close();
    }
  });

  it("persists the rollout UserMessage ID for live turns when ACP omits rawInput.turnId", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "codexplus-trae-live-"));
    const directory = path.join(home, "cli", "sessions", "2026", "12", "05");
    const sessionId = "01a241c8-cd22-7603-a812-2b945f1ca51b";
    class LiveTransport extends FakeTransport {
      override async prompt(text: string, handlers?: TraePromptHandlers): Promise<unknown> {
        this.prompts.push(text);
        handlers?.update({
          sessionId,
          update: {
            sessionUpdate: "agent_thought_chunk",
            content: { type: "text", text: "Thinking" },
            messageId: "rs_1",
          } as SessionNotification["update"],
        });
        handlers?.update({
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Done" },
            messageId: "msg_0",
          } as SessionNotification["update"],
        });
        return { stopReason: "end_turn" };
      }
    }
    const rollout = [
      { type: "session_meta", payload: { id: sessionId } },
      { type: "event_msg", payload: { type: "task_started", turn_id: "native-turn-1" } },
      {
        type: "event_msg",
        payload: {
          type: "item_completed",
          turn_id: "native-turn-1",
          item: {
            type: "UserMessage",
            id: "msg_01a241c8-f6a4-7462-a331-8a7fdddd7370",
            content: [{ type: "text", text: "Run scan" }],
          },
        },
      },
      {
        type: "event_msg",
        payload: {
          type: "item_completed",
          turn_id: "native-turn-1",
          item: { type: "Reasoning", id: "rs_1" },
        },
      },
      { type: "event_msg", payload: { type: "task_complete", turn_id: "native-turn-1" } },
    ];
    const subject = new TraeAdapter(
      { environment: { TRAE_HOME: home } },
      {
        createTransport: (options) =>
          new LiveTransport(options, { ...info(), sessionId }) as unknown as TraeTransport,
      },
    );
    try {
      await mkdir(directory, { recursive: true });
      await writeFile(
        path.join(directory, `rollout-2026-12-05T00-00-13-${sessionId}.jsonl`),
        rollout.map((entry) => JSON.stringify(entry)).join("\n"),
        "utf8",
      );
      const opened = await subject.open({ kind: "create", cwd: home });
      if (!opened.ok) throw new Error(opened.error.message);
      const outputs: unknown[] = [];
      const reading = (async () => {
        for await (const output of opened.value.outputs) {
          outputs.push(output);
          if (output.kind === "event" && output.event.type === "turn.completed") break;
        }
      })();
      const started = await opened.value.execute({
        type: "turn.start",
        turnId: "turn-1" as never,
        input: [{ type: "text", text: "Run scan" }],
      });
      expect(started.ok).toBe(true);
      await reading;
      expect(outputs).toContainEqual(
        expect.objectContaining({
          kind: "event",
          event: expect.objectContaining({
            type: "turn.completed",
            nativeTurnRef: expect.objectContaining({
              nativeTurnKey: "msg_01a241c8-f6a4-7462-a331-8a7fdddd7370",
            }),
          }),
        }),
      );
      await opened.value.close();
    } finally {
      await subject.close();
      await rm(home, { recursive: true, force: true });
    }
  });
});
