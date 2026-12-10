import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { Readable, Writable } from "node:stream";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  ClientSideConnection,
  ndJsonStream,
  type Client,
  type CreateElicitationRequest,
  type CreateElicitationResponse,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionNotification,
} from "@agentclientprotocol/sdk";

import { commandInvocation } from "@codexhost/harness-discovery";

import { traeInvocation, resolveTraeExecutable } from "./command.js";
import { applyConfiguredSelection, readTraeSession, type TraeSessionInfo } from "./models.js";

const execute = promisify(execFile);

/** Keeps the exit code and a path-free stderr tail. Filesystem text stays out of the Host error. */
export function traeProcessExitMessage(code: number | null, stderr: string): string {
  const summary = `TRAE CLI process exited (${code ?? "signal"})`;
  const text = stderr
    .replace(/[A-Za-z]:\\[^\s]+/g, "")
    .replace(/\/[^\s]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return text ? `${summary}: ${text.slice(0, 180)}` : summary;
}

export class TraeTransportError extends Error {
  constructor(
    readonly kind:
      "notInstalled" | "authenticationRequired" | "unavailable" | "protocolError" | "processExited",
    message: string,
  ) {
    super(message);
    this.name = "TraeTransportError";
  }
}

export interface TraePromptHandlers {
  update(notification: SessionNotification): void;
  permission(request: RequestPermissionRequest): Promise<RequestPermissionResponse>;
  elicitation(request: CreateElicitationRequest): Promise<CreateElicitationResponse>;
}

export interface TraeTransportOptions {
  cwd: string;
  command?: string;
  environment?: NodeJS.ProcessEnv;
}

export async function traeVersion(
  command: string,
  environment: NodeJS.ProcessEnv,
): Promise<string> {
  const invocation = commandInvocation(command, ["--version"], environment);
  const result = await execute(invocation.command, invocation.arguments, {
    env: environment,
    timeout: 10_000,
    windowsHide: true,
    windowsVerbatimArguments: invocation.windowsVerbatimArguments,
  }).catch(() => null);
  const match = result?.stdout.match(/\b\d+(?:\.\d+){1,3}\b/);
  if (!match) throw new TraeTransportError("unavailable", "TRAE CLI did not report a version");
  return match[0];
}

export async function traeSignedIn(
  command: string,
  environment: NodeJS.ProcessEnv,
): Promise<boolean> {
  const invocation = commandInvocation(command, ["login", "status"], environment);
  const result = await execute(invocation.command, invocation.arguments, {
    env: environment,
    timeout: 10_000,
    windowsHide: true,
    windowsVerbatimArguments: invocation.windowsVerbatimArguments,
  }).then(
    () => true,
    () => false,
  );
  return result;
}

export class TraeTransport {
  sessionId = "";
  info: TraeSessionInfo | undefined;
  replay: SessionNotification[] = [];
  #child: ChildProcessWithoutNullStreams | undefined;
  #connection: ClientSideConnection | undefined;
  #handlers: TraePromptHandlers | undefined;
  #collecting = false;
  #closed = false;
  #closePromise: Promise<void> | undefined;
  #fault: Error | undefined;
  #rejectFault!: (error: Error) => void;
  readonly #failed = new Promise<never>((_, reject) => {
    this.#rejectFault = reject;
  });

  constructor(readonly options: TraeTransportOptions) {
    void this.#failed.catch(() => undefined);
  }

  async open(sessionId?: string): Promise<TraeSessionInfo> {
    if (this.#closed || this.#connection)
      throw new TraeTransportError("unavailable", "TRAE transport is already open");
    const environment = this.options.environment ?? process.env;
    let command: string;
    try {
      command = resolveTraeExecutable({
        ...(this.options.command ? { command: this.options.command } : {}),
        environment,
      });
    } catch {
      throw new TraeTransportError("notInstalled", "TRAE CLI is not installed");
    }
    const invocation = traeInvocation(command, this.options.cwd, environment);
    const child = spawn(invocation.command, invocation.arguments, {
      cwd: this.options.cwd,
      env: environment,
      stdio: "pipe",
      windowsHide: true,
      windowsVerbatimArguments: invocation.windowsVerbatimArguments,
    });
    this.#child = child;
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-2000);
    });
    child.on("error", () => this.#fail("TRAE CLI process could not start"));
    child.on("exit", (code) => {
      if (!this.#closed) this.#fail(traeProcessExitMessage(code, stderr));
    });
    const client: Client = {
      sessionUpdate: async (notification) => {
        if (this.#collecting) this.replay.push(notification);
        this.#handlers?.update(notification);
      },
      requestPermission: (request) =>
        this.#handlers?.permission(request) ??
        Promise.resolve({ outcome: { outcome: "cancelled" } }),
      unstable_createElicitation: (request) =>
        this.#handlers?.elicitation(request) ?? Promise.resolve({ action: "cancel" }),
      extMethod: async (method, params) => {
        if (method === "elicitation/create") {
          return (await client.unstable_createElicitation?.(
            params as unknown as CreateElicitationRequest,
          )) as unknown as Record<string, unknown>;
        }
        throw new TraeTransportError("protocolError", `Unsupported TRAE client method: ${method}`);
      },
      extNotification: async () => undefined,
    };
    this.#connection = new ClientSideConnection(
      () => client,
      ndJsonStream(
        Writable.toWeb(child.stdin),
        Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
      ),
    );
    try {
      const initialized = await this.#race(
        this.#connection.initialize({
          protocolVersion: 1,
          clientCapabilities: { elicitation: { form: {} } },
          clientInfo: { name: "codexhost", version: "0.26.1" },
        }),
      );
      if (initialized.protocolVersion !== 1) {
        throw new TraeTransportError("protocolError", "TRAE CLI does not support ACP protocol 1");
      }
      this.#collecting = true;
      const opened = sessionId
        ? await this.#race(
            this.#connection.loadSession({
              sessionId,
              cwd: this.options.cwd,
              mcpServers: [],
            }),
          )
        : await this.#race(this.#connection.newSession({ cwd: this.options.cwd, mcpServers: [] }));
      this.info = readTraeSession(opened, sessionId);
      if (sessionId && this.info.sessionId !== sessionId) {
        throw new TraeTransportError("protocolError", "TRAE CLI loaded a different session");
      }
      this.sessionId = this.info.sessionId;
      return this.info;
    } catch (error) {
      await this.close();
      throw this.#classified(error);
    } finally {
      this.#collecting = false;
    }
  }

  async configure(configId: string, value: string): Promise<TraeSessionInfo> {
    if (!this.#connection || !this.info)
      throw new TraeTransportError("unavailable", "TRAE session is not open");
    const result = await this.#race(
      this.#connection.setSessionConfigOption({ sessionId: this.sessionId, configId, value }),
    );
    if (Array.isArray(result.configOptions))
      this.info = { ...this.info, configOptions: result.configOptions };
    if (configId === "model" || configId === "mode")
      this.info = applyConfiguredSelection(this.info, configId, value);
    return this.info;
  }

  async prompt(text: string, handlers: TraePromptHandlers): Promise<unknown> {
    if (!this.#connection || this.#handlers) {
      throw new TraeTransportError("unavailable", "TRAE session is closed or busy");
    }
    this.#handlers = handlers;
    try {
      return await Promise.race([
        this.#connection.prompt({ sessionId: this.sessionId, prompt: [{ type: "text", text }] }),
        this.#failed,
      ]);
    } finally {
      this.#handlers = undefined;
    }
  }

  async cancel(): Promise<void> {
    if (this.#connection && !this.#closed) {
      await this.#race(this.#connection.cancel({ sessionId: this.sessionId }));
    }
  }

  close(): Promise<void> {
    if (this.#closePromise) return this.#closePromise;
    this.#closed = true;
    this.#fail("TRAE session closed");
    this.#closePromise = this.#closeChild();
    return this.#closePromise;
  }

  async #closeChild(): Promise<void> {
    const child = this.#child;
    if (!child) return;
    child.stdin.end();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 1_000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
    child.stdout.destroy();
    child.stderr.destroy();
    child.stdin.destroy();
  }

  #fail(message: string): void {
    if (this.#fault) return;
    this.#fault = new TraeTransportError("processExited", message);
    this.#rejectFault(this.#fault);
  }

  #classified(error: unknown): Error {
    const message = error instanceof Error ? error.message : "TRAE CLI request failed";
    if (/authentication required|not logged in|unauthorized/iu.test(message)) {
      return new TraeTransportError("authenticationRequired", message);
    }
    return error instanceof Error ? error : new TraeTransportError("protocolError", message);
  }

  #race<T>(work: Promise<T>): Promise<T> {
    return Promise.race([work, this.#failed]);
  }
}
