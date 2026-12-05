import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer, type Server, type ServerResponse } from "node:http";
import path from "node:path";

import type { ChatRequest } from "./anthropic.js";
import type { ChatPart } from "./events.js";
import { startModelProxy, type ModelProxy } from "./proxy.js";
import {
  accountFromCallback,
  authorizationUrl,
  createDevice,
  TraeAuthError,
  TraeCnClient,
  type TraeAccount,
  type TraeModelInfo,
} from "./trae-cn.js";

const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;
const REFRESH_LEAD_MS = 2 * 60 * 1000;

interface StoredState {
  formatVersion: 1;
  apiKey: string;
  port: number;
  account: TraeAccount | null;
}

export interface ModelSourceSnapshot {
  providers: [
    {
      id: "trae-cn";
      label: "Trae CN";
      signedIn: boolean;
      accountLabel?: string;
      baseUrl?: string;
      openAiBaseUrl?: string;
      apiKey?: string;
      models: { id: string; name: string }[];
      login: "idle" | "pending" | "failed";
      error?: string;
    },
  ];
}

export interface ModelSourceServiceOptions {
  directory: string;
  fetch?: typeof fetch;
  openBrowser?: (url: string) => void;
}

export class ModelSourceService {
  readonly #directory: string;
  readonly #client: TraeCnClient;
  readonly #openBrowser: (url: string) => void;
  #state: StoredState | undefined;
  #proxy: ModelProxy | undefined;
  #models: readonly TraeModelInfo[] = [];
  #error: string | undefined;
  #login: "idle" | "pending" | "failed" = "idle";
  #loginServer: Server | undefined;
  #loginTimer: NodeJS.Timeout | undefined;
  #stopped: Promise<void> | undefined;
  #starting: Promise<void> | undefined;

  constructor(options: ModelSourceServiceOptions) {
    this.#directory = options.directory;
    this.#client = new TraeCnClient({ ...(options.fetch ? { fetch: options.fetch } : {}) });
    this.#openBrowser = options.openBrowser ?? openSystemBrowser;
  }

  start(): Promise<void> {
    if (this.#proxy) return Promise.resolve();
    this.#starting ??= this.#startNow().catch((error: unknown) => {
      this.#starting = undefined;
      throw error;
    });
    return this.#starting;
  }

  async #startNow(): Promise<void> {
    this.#stopped = undefined;
    this.#state = await this.#load();
    await this.#ensureProxy();
    if (this.#state.account) {
      await this.#refreshModels().catch((error: unknown) => {
        this.#error = error instanceof Error ? error.message : "读取模型失败";
      });
    }
  }

  async stop(): Promise<void> {
    this.#stopped ??= this.#stopNow();
    await this.#stopped;
  }

  async #stopNow(): Promise<void> {
    this.#cancelLogin();
    const proxy = this.#proxy;
    this.#proxy = undefined;
    this.#client.close();
    await proxy?.close();
  }

  status(): ModelSourceSnapshot {
    const state = this.#state;
    const signedIn = Boolean(state?.account);
    const baseUrl = signedIn && this.#proxy ? this.#proxy.baseUrl : undefined;
    const apiKey = state?.apiKey;
    return {
      providers: [
        {
          id: "trae-cn",
          label: "Trae CN",
          signedIn,
          ...(state?.account
            ? { accountLabel: state.account.name || state.account.uid || "Trae CN" }
            : {}),
          ...(baseUrl && apiKey ? { baseUrl, openAiBaseUrl: `${baseUrl}/v1`, apiKey } : {}),
          models: this.#models.map((model) => ({ id: model.id, name: model.name })),
          login: this.#login,
          ...(this.#error ? { error: this.#error } : {}),
        },
      ],
    };
  }

  async startLogin(): Promise<{ authorizationUrl: string }> {
    this.#cancelLogin();
    const device = createDevice();
    const server = createServer((request, response) => {
      void this.#finishLogin(request.url ?? "/", device, response);
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    this.#loginServer = server;
    this.#login = "pending";
    this.#error = undefined;
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const callback = `http://127.0.0.1:${port}/authorize`;
    const url = authorizationUrl(callback, device);
    this.#loginTimer = setTimeout(() => {
      this.#login = "failed";
      this.#error = "登录超时，请重新开始";
      this.#cancelLogin();
    }, LOGIN_TIMEOUT_MS);
    this.#openBrowser(url);
    return { authorizationUrl: url };
  }

  cancelLogin(): void {
    this.#cancelLogin();
    if (this.#login === "pending") this.#login = "idle";
  }

  async logout(): Promise<void> {
    this.#cancelLogin();
    this.#login = "idle";
    this.#models = [];
    this.#error = undefined;
    if (!this.#state) return;
    this.#state = { ...this.#state, account: null };
    await this.#save(this.#state);
  }

  async refreshModels(): Promise<ModelSourceSnapshot> {
    await this.#refreshModels();
    return this.status();
  }

  async #refreshModels(): Promise<void> {
    const account = await this.#usableAccount();
    if (!account) {
      this.#models = [];
      return;
    }
    this.#models = await this.#client.listModels(account);
    this.#error = undefined;
  }

  async #usableAccount(): Promise<TraeAccount | undefined> {
    const account = this.#state?.account ?? undefined;
    if (!account) return undefined;
    if (account.expires - Date.now() > REFRESH_LEAD_MS) return account;
    try {
      const refreshed = await this.#client.refresh(account);
      this.#state = { ...(this.#state as StoredState), account: refreshed };
      await this.#save(this.#state);
      return refreshed;
    } catch (error) {
      this.#error = error instanceof Error ? error.message : "登录已失效，请重新登录";
      return account;
    }
  }

  async #chat(request: ChatRequest, signal: AbortSignal): Promise<AsyncIterable<ChatPart>> {
    const account = await this.#usableAccount();
    if (!account) throw new Error("还没有登录 Trae CN");
    const model = this.#models.find((item) => item.id === request.model);
    return this.#chatWithRefresh(account, request, model, signal);
  }

  async *#chatWithRefresh(
    account: TraeAccount,
    request: ChatRequest,
    model: TraeModelInfo | undefined,
    signal: AbortSignal,
  ): AsyncGenerator<ChatPart> {
    let produced = false;
    try {
      for await (const part of this.#client.chat(account, request, model, signal)) {
        if (part.type === "text" || part.type === "reasoning" || part.type === "tool") {
          produced = true;
        }
        yield part;
      }
      return;
    } catch (error) {
      if (produced || signal.aborted || !(error instanceof TraeAuthError)) throw error;
    }
    const refreshed = await this.#client.refresh(account);
    if (this.#state) {
      this.#state = { ...this.#state, account: refreshed };
      await this.#save(this.#state);
    }
    yield* this.#client.chat(refreshed, request, model, signal);
  }

  async #finishLogin(
    rawUrl: string,
    device: ReturnType<typeof createDevice>,
    response: ServerResponse,
  ): Promise<void> {
    const url = new URL(rawUrl, "http://127.0.0.1");
    if (url.pathname !== "/authorize") {
      response.writeHead(404).end();
      return;
    }
    const page = (ok: boolean, text: string): void => {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(`<!doctype html><meta charset="utf-8"><title>Trae CN</title><p>${text}</p>`);
      if (ok) this.#login = "idle";
    };
    if (this.#login !== "pending") {
      page(false, "这次登录已经结束，请在模型来源页重新开始。");
      return;
    }
    try {
      const account = accountFromCallback(url.searchParams, device);
      if (!this.#state) this.#state = await this.#load();
      this.#state = { ...this.#state, account };
      await this.#save(this.#state);
      await this.#ensureProxy();
      this.#error = undefined;
      await this.#refreshModels().catch((error: unknown) => {
        this.#error = error instanceof Error ? error.message : "读取模型失败";
      });
      page(true, "已登录 Trae CN。可以关闭这个页面。");
      this.#cancelLogin();
    } catch (error) {
      this.#login = "failed";
      this.#error = error instanceof Error ? error.message : "登录没有完成";
      page(false, this.#error);
      this.#cancelLogin();
    }
  }

  #cancelLogin(): void {
    if (this.#loginTimer) clearTimeout(this.#loginTimer);
    this.#loginTimer = undefined;
    this.#loginServer?.close();
    this.#loginServer = undefined;
  }

  async #ensureProxy(): Promise<void> {
    if (this.#proxy || !this.#state) return;
    const state = this.#state;
    this.#proxy = await startModelProxy(
      state.apiKey,
      {
        listModels: async () => this.#models,
        chat: (request, signal) => this.#chat(request, signal),
      },
      state.port,
    );
    if (this.#proxy.port !== state.port) {
      this.#state = { ...state, port: this.#proxy.port };
      await this.#save(this.#state);
    }
  }

  async #load(): Promise<StoredState> {
    try {
      const text = await readFile(this.#file, "utf8");
      const parsed = JSON.parse(text) as Partial<StoredState>;
      if (parsed.formatVersion === 1 && typeof parsed.apiKey === "string" && parsed.apiKey) {
        return {
          formatVersion: 1,
          apiKey: parsed.apiKey,
          port: typeof parsed.port === "number" ? parsed.port : 8792,
          account: parsed.account ?? null,
        };
      }
    } catch {
      // A missing file starts a new local source.
    }
    const created: StoredState = {
      formatVersion: 1,
      apiKey: `chm_${randomBytes(24).toString("hex")}`,
      port: 8792,
      account: null,
    };
    await this.#save(created);
    return created;
  }

  async #save(state: StoredState): Promise<void> {
    await mkdir(this.#directory, { recursive: true });
    const file = this.#file;
    const temporary = `${file}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(state), { mode: 0o600 });
    try {
      await rename(temporary, file);
    } catch {
      await rm(file, { force: true });
      await rename(temporary, file);
    }
  }

  get #file(): string {
    return path.join(this.#directory, "state.json");
  }
}

function openSystemBrowser(url: string): void {
  if (process.platform === "win32") {
    spawn("rundll32", ["url.dll,FileProtocolHandler", url], {
      detached: true,
      stdio: "ignore",
    }).unref();
    return;
  }
  const command = process.platform === "darwin" ? "open" : "xdg-open";
  spawn(command, [url], { detached: true, stdio: "ignore" }).unref();
}
