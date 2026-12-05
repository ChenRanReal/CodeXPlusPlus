import { createSign, generateKeyPairSync, randomBytes, randomInt, randomUUID } from "node:crypto";

import type { ChatMessage, ChatRequest } from "./anthropic.js";
import { parseTraeSse, type ChatPart } from "./events.js";
import { createResilientFetch, type ResilientFetch } from "./resilient-fetch.js";

const MAX_CHAT_ATTEMPTS = 3;
const MAX_LIST_ATTEMPTS = 3;
const DEFAULT_RETRY_DELAY_MS = 300;
const RETRYABLE_HTTP_STATUS = new Set([408, 429, 500, 502, 503, 504]);

export class TraeAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TraeAuthError";
  }
}

const AUTH_HOST = "https://api.trae.cn";
const WEB_HOST = "https://www.trae.cn";
const MODEL_HOST = "https://trae-api-cn.mchost.guru";
const CLIENT_ID = "ono9krqynydwx5";
const APP_ID = "6eefa01c-1036-4c7e-9ca5-d891f63bfcd8";
const CLIENT_VERSION = "0.1.69";
const CLIENT_VERSION_CODE = "20260917";
const FUNCTIONS = [
  "solo_agent",
  "solo_work_lite",
  "chat_v3",
  "solo_agent_lite",
  "solo_coder",
] as const;
const CHAT_FUNCTIONS = ["inline_chat", "chat_v3", "solo_coder"] as const;

export interface TraeAccount {
  token: string;
  refresh: string;
  expires: number;
  uid: string;
  name: string;
  clientId: string;
  deviceId: string;
  machineId: string;
  devicePublicKey: string;
  devicePrivateKey: string;
  apiHost?: string;
}

export interface TraeModelInfo {
  readonly id: string;
  readonly name: string;
  readonly functionName: string;
  /** Built-in model routing from the chat_v3 catalog entry. */
  readonly chatV3?: { readonly modelName: string; readonly configSource: number };
}

export interface TraeClientOptions {
  fetch?: typeof fetch;
  retryDelayMs?: number;
}

function digits(length: number): string {
  let out = "";
  for (let index = 0; index < length; index += 1) {
    out += String(index === 0 ? randomInt(1, 10) : randomInt(0, 10));
  }
  return out;
}

export function createDevice(): Pick<
  TraeAccount,
  "deviceId" | "machineId" | "devicePublicKey" | "devicePrivateKey"
> {
  const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return {
    deviceId: digits(16),
    machineId: randomBytes(16).toString("hex"),
    devicePublicKey: keys.publicKey.export({ type: "spki", format: "pem" }).toString(),
    devicePrivateKey: keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function parseJson(text: string): Record<string, unknown> {
  try {
    return asRecord(JSON.parse(text) as unknown) ?? {};
  } catch {
    return {};
  }
}

function errorMessage(value: unknown): string {
  const record = typeof value === "string" ? parseJson(value) : (asRecord(value) ?? {});
  const nested = asRecord(record.ResponseMetadata) ?? asRecord(record.error) ?? record;
  const message = nested.Message ?? nested.message ?? record.message;
  return typeof message === "string" ? message : "";
}

function whenOf(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value < 1e11 ? value * 1000 : value;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return parsed;
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) return numeric < 1e11 ? numeric * 1000 : numeric;
  }
  return 0;
}

function jwtExpiry(token: string): number {
  try {
    const payload = asRecord(
      JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString()),
    );
    return whenOf(payload?.exp);
  } catch {
    return 0;
  }
}

function accountText(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function isEnterpriseAccount(info: Record<string, unknown>): boolean {
  const nodes = [info];
  for (const key of [
    "account",
    "profile",
    "extra",
    "UserInfo",
    "userInfo",
    "Data",
    "data",
    "Result",
    "result",
  ]) {
    const nested = asRecord(info[key]);
    if (nested) nodes.push(nested);
  }
  for (const node of nodes) {
    const realm = accountText(node.realm);
    if (realm === "enterprise" || realm === "saas") return true;
    for (const key of ["scope", "Scope", "loginScope"]) {
      if (accountText(node[key]) === "saas") return true;
    }
    for (const key of ["AccountType", "accountType", "account_type"]) {
      if (/^(enterprise|saas|tenant)$/iu.test(accountText(node[key]))) return true;
    }
    const boot = asRecord(node.saasBootConfig);
    if (boot && Object.keys(boot).length > 0) return true;
    const tenant = asRecord(node.TenantInfoBase);
    if (tenant && Object.keys(tenant).length > 0) return true;
  }
  return false;
}

function modelHost(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return undefined;
    const host = url.hostname;
    if (/(^|\.)mchost\.guru$/iu.test(host) || /^trae-api-/iu.test(host)) return url.origin;
    if (/\.trae\.cn$/iu.test(host) && !/^(www|api|grow)/iu.test(host)) return url.origin;
  } catch {
    return undefined;
  }
  return undefined;
}

export function accountFromCallback(
  query: URLSearchParams,
  device: ReturnType<typeof createDevice>,
): TraeAccount {
  const jwt = parseJson(query.get("userJwt") ?? "");
  const info = parseJson(query.get("userInfo") ?? "");
  if (accountText(query.get("scope")) === "saas" || isEnterpriseAccount(info)) {
    throw new Error("企业账号不能用于这个模型来源");
  }
  const token = String(jwt.Token ?? jwt.token ?? "");
  const refresh = String(jwt.RefreshToken ?? jwt.refreshToken ?? query.get("refreshToken") ?? "");
  if (!token) throw new Error("Trae CN 没有返回登录令牌");
  if (!refresh) throw new Error("Trae CN 没有返回刷新令牌");
  const namedHost = modelHost(query.get("host") || String(info.Host ?? ""));
  return {
    token,
    refresh,
    expires: whenOf(jwt.TokenExpireAt ?? jwt.tokenExpireAt) || jwtExpiry(token),
    uid: String(info.UserID ?? info.userId ?? query.get("userId") ?? ""),
    name: String(info.ScreenName ?? info.screenName ?? ""),
    clientId: String(jwt.ClientID ?? jwt.clientId ?? query.get("clientId") ?? CLIENT_ID),
    ...device,
    ...(namedHost ? { apiHost: namedHost } : {}),
  };
}

export function authorizationUrl(
  callback: string,
  device: ReturnType<typeof createDevice>,
): string {
  const query = new URLSearchParams({
    login_version: "1",
    auth_from: "solo",
    login_channel: "native_ide",
    plugin_version: "2.3.24254",
    auth_type: "local",
    client_id: CLIENT_ID,
    redirect: "0",
    login_trace_id: randomUUID(),
    auth_callback_url: callback,
    machine_id: device.machineId,
    device_id: device.deviceId,
    x_device_id: device.deviceId,
    x_machine_id: device.machineId,
    x_device_brand: "PC",
    x_device_type: "windows",
    x_os_version: "Windows 10",
    x_env: "",
    x_app_version: "3.3.65",
    x_app_type: "stable",
    hide_saas_login: "true",
  });
  return `${WEB_HOST}/authorization?${query}`;
}

async function readError(response: Response): Promise<string> {
  const text = await response.text();
  return errorMessage(text) || text.trim().slice(0, 300) || `HTTP ${response.status}`;
}

export class TraeCnClient {
  readonly #fetch: typeof fetch;
  readonly #ownedFetch: ResilientFetch | undefined;
  readonly #retryDelayMs: number;

  constructor(options: TraeClientOptions = {}) {
    if (options.fetch) {
      this.#fetch = options.fetch;
    } else {
      this.#ownedFetch = createResilientFetch();
      this.#fetch = this.#ownedFetch.fetch;
    }
    this.#retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  }

  close(): void {
    this.#ownedFetch?.close();
  }

  async refresh(account: TraeAccount): Promise<TraeAccount> {
    const bound = await this.#refreshBound(account);
    if (bound) return bound;
    const response = await this.#fetch(`${AUTH_HOST}/cloudide/api/v3/trae/oauth/ExchangeToken`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ClientID: account.clientId || CLIENT_ID,
        RefreshToken: account.refresh,
        ClientSecret: "-",
        UserID: "",
      }),
    });
    const text = await response.text();
    const body = parseJson(text);
    const result = asRecord(body.Result) ?? asRecord(body.result) ?? body;
    const token = String(result.Token ?? result.token ?? "");
    if (!response.ok || !token) {
      throw new Error(
        `Trae CN 登录已失效：${errorMessage(text) || text.trim().slice(0, 200) || response.status}`,
      );
    }
    const info = parseJson(String(result.UserInfo ?? result.userInfo ?? ""));
    return {
      ...account,
      token,
      refresh: String(result.RefreshToken ?? result.refreshToken ?? account.refresh),
      expires: whenOf(result.TokenExpireAt ?? result.tokenExpireAt) || jwtExpiry(token),
      uid: String(info.UserID ?? info.userId ?? account.uid),
      name: String(info.ScreenName ?? info.screenName ?? account.name),
    };
  }

  /** Lists selectable model names and their catalog-provided chat routing. */
  async listModels(account: TraeAccount): Promise<readonly TraeModelInfo[]> {
    let response: Response | undefined;
    let lastError = "读取模型失败";
    for (let attempt = 1; attempt <= MAX_LIST_ATTEMPTS; attempt += 1) {
      try {
        const res = await this.#fetch(
          `${account.apiHost ?? MODEL_HOST}/api/ide/v1/batch_get_detail_param`,
          {
            method: "POST",
            headers: this.#headers(account),
            body: JSON.stringify({
              functions: FUNCTIONS,
              agent_type: "",
              current_config_info: { config_name: "", is_custom_model: false },
              mode_type: 0,
              access_type: 0,
              show_custom_model: true,
            }),
          },
        );
        if (res.ok) {
          response = res;
          break;
        }
        const detail = await readError(res);
        if (res.status === 401 || res.status === 403) {
          throw new TraeAuthError(`读取模型失败：${detail}`);
        }
        lastError = `读取模型失败：${detail}`;
        if (!RETRYABLE_HTTP_STATUS.has(res.status) || attempt >= MAX_LIST_ATTEMPTS) {
          throw new Error(lastError);
        }
      } catch (error) {
        if (error instanceof TraeAuthError) throw error;
        lastError = `读取模型失败：${describeNetworkError(error)}`;
        if (attempt >= MAX_LIST_ATTEMPTS) throw new Error(lastError);
      }
      await sleep(this.#retryDelayMs * attempt);
    }
    if (!response) throw new Error(lastError);
    const body = asRecord(await response.json()) ?? {};
    const groups = body.function_configs ?? asRecord(body.data)?.function_configs;
    if (!Array.isArray(groups)) throw new Error("Trae CN 没有返回模型列表");
    const models = new Map<string, TraeModelInfo>();
    for (const group of groups) {
      const record = asRecord(group);
      if (!record) continue;
      const functionName = String(record.function ?? "chat_v3");
      const list = record.config_info_list;
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        const model = asRecord(item);
        const id = String(model?.config_name ?? "");
        const existing = models.get(id);
        if (!id || (existing && (functionName !== "chat_v3" || existing.chatV3))) continue;
        const display = asRecord(model?.display_config);
        const name =
          existing?.name ??
          (String(
            display?.display_name || model?.display_name || model?.display_model_name || id,
          ).trim() ||
            id);
        const details = model?.model_detail_list;
        const configSource = model?.config_source;
        let chatV3: TraeModelInfo["chatV3"];
        if (
          functionName === "chat_v3" &&
          typeof configSource === "number" &&
          display?.is_custom_model !== true &&
          Array.isArray(details)
        ) {
          const modelNames = details
            .map((detail) => asRecord(detail)?.model_name)
            .filter((value): value is string => typeof value === "string" && value.length > 0);
          const modelName = modelNames.find((value) => value.endsWith("__dev")) ?? modelNames[0];
          if (modelName) chatV3 = { modelName, configSource };
        }
        models.set(id, {
          id,
          name,
          functionName: existing?.functionName ?? functionName,
          ...(chatV3 ? { chatV3 } : {}),
        });
      }
    }
    return [...models.values()];
  }

  async *chat(
    account: TraeAccount,
    request: ChatRequest,
    model: TraeModelInfo | undefined,
    signal?: AbortSignal,
  ): AsyncGenerator<ChatPart> {
    const functions = chatFunctions(model);
    let lastError = "Trae CN 没有返回模型结果";
    for (const functionName of functions) {
      for (let attempt = 1; attempt <= MAX_CHAT_ATTEMPTS; attempt += 1) {
        if (signal?.aborted) throw abortReason(signal);
        let response: Response;
        try {
          response = await this.#fetch(
            `${account.apiHost ?? MODEL_HOST}/api/agent/v3/llm_utils_chat`,
            {
              method: "POST",
              headers: { ...this.#headers(account), Accept: "text/event-stream" },
              body: JSON.stringify(chatBody(request, functionName, model)),
              ...(signal ? { signal } : {}),
            },
          );
        } catch (error) {
          if (signal?.aborted) throw error;
          lastError = describeNetworkError(error);
          if (attempt < MAX_CHAT_ATTEMPTS) {
            await sleep(this.#retryDelayMs * attempt, signal);
            continue;
          }
          break;
        }
        if (!response.ok) {
          lastError = await readError(response);
          if (response.status === 401 || response.status === 403) {
            throw new TraeAuthError(lastError);
          }
          if (response.status === 400) break;
          if (RETRYABLE_HTTP_STATUS.has(response.status) && attempt < MAX_CHAT_ATTEMPTS) {
            await sleep(this.#retryDelayMs * attempt, signal);
            continue;
          }
          throw new Error(lastError);
        }
        const contentType = response.headers.get("content-type") ?? "";
        if (!contentType.includes("event-stream")) {
          lastError = errorMessage(await response.text()) || "Trae CN 没有返回流式结果";
          if (attempt < MAX_CHAT_ATTEMPTS) {
            await sleep(this.#retryDelayMs * attempt, signal);
            continue;
          }
          break;
        }
        if (!response.body) {
          lastError = "Trae CN 没有返回内容";
          if (attempt < MAX_CHAT_ATTEMPTS) {
            await sleep(this.#retryDelayMs * attempt, signal);
            continue;
          }
          break;
        }
        let produced = false;
        let preOutputError: string | undefined;
        let pendingUsage: ChatPart | undefined;
        try {
          for await (const part of parseTraeSse(decodeStream(response.body))) {
            if (part.type === "error") {
              if (produced) {
                yield part;
                return;
              }
              preOutputError = part.message;
              break;
            }
            if (part.type === "usage") {
              if (produced) yield part;
              else pendingUsage = part;
              continue;
            }
            if (!produced) {
              produced = true;
              if (pendingUsage) {
                yield pendingUsage;
                pendingUsage = undefined;
              }
            }
            yield part;
          }
        } catch (error) {
          if (produced || signal?.aborted) throw error;
          lastError = describeNetworkError(error);
          if (attempt < MAX_CHAT_ATTEMPTS) {
            await sleep(this.#retryDelayMs * attempt, signal);
            continue;
          }
          break;
        }
        if (produced) return;
        lastError = preOutputError || "Trae CN 没有返回模型结果";
        if (
          preOutputError &&
          /token|auth|unauthorized|unauthenticated|登录/iu.test(preOutputError)
        ) {
          throw new TraeAuthError(preOutputError);
        }
        if (attempt < MAX_CHAT_ATTEMPTS) {
          await sleep(this.#retryDelayMs * attempt, signal);
          continue;
        }
      }
    }
    throw new Error(lastError);
  }

  async #refreshBound(account: TraeAccount): Promise<TraeAccount | undefined> {
    const path = "/trae/api/v3/oauth/ExchangeToken";
    const attempts = [
      { clientId: "en1oxy7wnw8j9n", platform: "SOLO_PC", version: "0.1.64" },
      { clientId: CLIENT_ID, platform: "IDE_PC", version: "3.3.99" },
    ];
    for (const attempt of attempts) {
      try {
        const response = await this.#fetch(`${AUTH_HOST}${path}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Cloud-IDE-JWT ${account.token}`,
          },
          body: JSON.stringify({
            ClientID: attempt.clientId,
            ClientSecret: "",
            RefreshToken: account.refresh,
            DeviceInfo: {
              DeviceID: account.deviceId,
              MachineID: account.machineId,
              PlatformCode: attempt.platform,
              DeviceType: "PC",
              ClientVersion: attempt.version,
              DevicePublicKey: account.devicePublicKey,
              OSInfo: "Windows",
              OSVersion: "10.0.22631",
            },
            DeviceProof: deviceProof(
              path,
              attempt.clientId,
              account.refresh,
              account.devicePrivateKey,
            ),
            IDEVersion: attempt.version,
          }),
        });
        const text = await response.text();
        const body = parseJson(text);
        const result = asRecord(body.Result) ?? asRecord(body.result) ?? {};
        const token = String(result.Token ?? result.token ?? "");
        if (!response.ok || !token) continue;
        return {
          ...account,
          token,
          refresh: String(result.RefreshToken ?? result.refreshToken ?? account.refresh),
          expires: whenOf(result.TokenExpireAt ?? result.tokenExpireAt) || jwtExpiry(token),
          clientId: attempt.clientId,
        };
      } catch {
        continue;
      }
    }
    return undefined;
  }

  #headers(account: TraeAccount): Record<string, string> {
    return {
      "Content-Type": "application/json",
      Authorization: `Cloud-IDE-JWT ${account.token}`,
      "X-Cloudide-Token": account.token,
      "x-ide-token": account.token,
      "x-uid": account.uid,
      "x-app-id": APP_ID,
      "x-device-id": account.deviceId,
      "x-machine-id": account.machineId,
      "x-request-id": randomUUID(),
      "x-app-version": CLIENT_VERSION,
      "x-app-version-code": CLIENT_VERSION_CODE,
      "x-ide-version": CLIENT_VERSION,
      "x-ide-version-code": CLIENT_VERSION_CODE,
      "x-ide-version-type": "stable",
      "x-device-type": "windows",
      "x-os-version": "Windows 10",
      "x-system-type": "Windows",
    };
  }
}

/** A named chat configuration must use the function that advertised it. */
function chatFunctions(model: TraeModelInfo | undefined): string[] {
  if (model?.chatV3) return ["chat_v3"];
  const named =
    model?.functionName && !model.functionName.startsWith("solo_agent")
      ? model.functionName
      : undefined;
  return [
    ...new Set(
      [CHAT_FUNCTIONS[0], named, ...CHAT_FUNCTIONS].filter((item): item is string => Boolean(item)),
    ),
  ];
}

/** Encodes the request using the Trae wire format and catalog model name. */
function chatBody(
  request: ChatRequest,
  functionName: string,
  model: TraeModelInfo | undefined,
): unknown {
  const chatV3 = model?.chatV3;
  const upstreamModel = chatV3?.modelName ?? request.model;
  const modelName = chatV3?.modelName ?? model?.name;
  const messages = request.messages
    .filter((message) => message.content.trim())
    .map((message: ChatMessage) => ({
      role: message.role,
      content: [{ type: "text", text: message.content }],
    }));
  return {
    messages,
    function: functionName,
    config_name: request.model,
    model: upstreamModel,
    ...(modelName ? { model_name: modelName } : {}),
    ...(chatV3 ? { config_source: chatV3.configSource, is_custom_model: false, provider: "" } : {}),
    stream: true,
    request_id: randomUUID(),
    session_id: randomUUID(),
    ...(request.maxTokens ? { max_tokens: request.maxTokens } : {}),
    ...(request.tools.length > 0
      ? {
          tools: request.tools.map((tool) => ({
            type: "function",
            function: {
              name: tool.name,
              ...(tool.description ? { description: tool.description } : {}),
              // Trae expects the JSON Schema as a string inside the request body.
              parameters:
                typeof tool.parameters === "string"
                  ? tool.parameters
                  : JSON.stringify(tool.parameters ?? { type: "object", properties: {} }),
            },
          })),
          tool_choice: "auto",
        }
      : {}),
  };
}

async function* decodeStream(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      yield decoder.decode(value, { stream: true });
    }
    const rest = decoder.decode();
    if (rest) yield rest;
  } finally {
    reader.releaseLock();
  }
}

export function deviceProof(
  path: string,
  clientId: string,
  refresh: string,
  privateKey: string,
): {
  Signature: string;
  Timestamp: number;
  Nonce: string;
} {
  const timestamp = Math.floor(Date.now() / 1000);
  const nonce = randomBytes(16).toString("hex");
  const text = ["POST", path, clientId, refresh, String(timestamp), nonce].join("\n");
  const signature = createSign("sha256").update(text).sign(privateKey).toString("base64");
  return { Signature: signature, Timestamp: timestamp, Nonce: nonce };
}

function describeNetworkError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = (error as { cause?: unknown }).cause;
  if (cause instanceof Error && cause.message) {
    return `${error.message} (${cause.message})`;
  }
  return error.message || "Trae CN 网络请求失败";
}

function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) return reason;
  const error = new Error(typeof reason === "string" && reason ? reason : "请求已取消");
  error.name = "AbortError";
  return error;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(abortReason(signal));
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortReason(signal as AbortSignal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
