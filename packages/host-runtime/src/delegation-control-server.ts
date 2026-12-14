import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import {
  DelegationControlError,
  type DelegationControlApi,
  type DelegationStartInput,
  type DelegationWatchApi,
  type HarnessInspectInput,
  type HarnessListInput,
  type ThreadAnswerInput,
  type ThreadCancelInput,
  type ThreadListInput,
  type ThreadSendInput,
  type ThreadReadInput,
  type ThreadWaitInput,
  type ThreadWaitManyInput,
  type ThreadWatchInput,
} from "./delegation-types.js";
import { waitManyThreads } from "./delegation-wait-many.js";
import { matchesBearerToken } from "./bearer-token.js";
import type { HostInventory } from "./host-inventory.js";
import type { AgentApi, MemoryScope } from "./agents/agent-service.js";
import type { AgentProfileInput, AgentRole } from "./agents/agent-store.js";
import type { GithubSourceSettings } from "./sources/github-source.js";
import type { SourceApi } from "./sources/source-service.js";
import type { UsageLimitResumeApi } from "./usage-limit-resume.js";
import type { ScheduledSendApi } from "./scheduled-sends.js";
import type { ThreadReviewApi } from "./thread-review.js";
import type { WaitingSummaryApi } from "./waiting-summary.js";
import { formatQuotaAdvice, quotaAdvice, type QuotaPaceWindow } from "./quota-pace.js";
import { validateThreadExportInput, type ThreadExportInput } from "./delegation-thread-export.js";
import { readThreadResultFile } from "./thread-result-file.js";
import { validateReadOptions } from "./delegation-snapshot.js";
import { startWithDelegationWorktree } from "./delegation-worktree.js";
import type { DelegationWorkflowApi } from "./delegation-workflow-runner.js";
import type { SessionTodos } from "./session-todos.js";
import {
  workflowRunActionParamsSchema,
  workflowRunStartParamsSchema,
} from "@codexplus/shared-contracts";

const MAX_REQUEST_BYTES = 2 * 1024 * 1024;

export function errorBody(error: unknown): {
  error: { code: string; message: string; details?: unknown };
} {
  if (error instanceof DelegationControlError) {
    return {
      error: {
        code: error.code,
        message: error.message,
        ...(error.details ? { details: error.details } : {}),
      },
    };
  }
  return {
    error: {
      code: "INTERNAL_ERROR",
      message: error instanceof Error ? error.message : String(error),
    },
  };
}

export function writeJson(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(`${JSON.stringify(value)}\n`);
}

export async function jsonBody(
  request: IncomingMessage,
  maximumBytes = MAX_REQUEST_BYTES,
): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > maximumBytes)
      throw new DelegationControlError("INVALID_ARGUMENT", "Request body is too large");
    chunks.push(buffer);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error();
    return value as Record<string, unknown>;
  } catch {
    throw new DelegationControlError("INVALID_ARGUMENT", "Request body must be a JSON object");
  }
}

export interface DelegationControlServer {
  endpoint: string;
  close(): Promise<void>;
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    server.closeAllConnections();
  });
}

function watchApi(api: DelegationWatchApi | undefined): DelegationWatchApi {
  if (!api)
    throw new DelegationControlError("INVALID_ARGUMENT", "This Runtime does not support watches");
  return api;
}

/** The Turn already started, so a watch failure is reported beside it, not thrown. */
function watchStartedTurn(watches: DelegationWatchApi, input: ThreadWatchInput) {
  return watches.watch(input).catch((error: unknown) => ({
    state: "notRegistered" as const,
    reason: error instanceof Error ? error.message : String(error),
  }));
}

/** `delegate start --watch`: the Host-resolved parent is the notified Thread. */
async function startWithWatch(
  api: DelegationControlApi,
  watches: DelegationWatchApi,
  body: Record<string, unknown>,
): Promise<unknown> {
  const { watchTimeoutMs, ...start } = body;
  const result = await api.start(start as unknown as DelegationStartInput);
  const watch = await watchStartedTurn(watches, {
    threadId: result.threadId,
    notifyThreadId: result.parentThreadId ?? "",
    timeoutMs: watchTimeoutMs as number,
  });
  return { ...result, watch };
}

/** Send first; optional notification targets the calling Thread resolved by the CLI/listener. */
async function sendWithWatch(
  api: DelegationControlApi,
  watches: DelegationWatchApi,
  body: Record<string, unknown>,
): Promise<unknown> {
  const { watchTimeoutMs, notifyThreadId, ...send } = body;
  const result = await api.send(send as unknown as ThreadSendInput);
  const watch = await watchStartedTurn(watches, {
    threadId: result.threadId,
    notifyThreadId: (notifyThreadId ?? "") as string,
    timeoutMs: watchTimeoutMs as number,
  });
  return { ...result, watch };
}

function workflowApi(api: DelegationWorkflowApi | undefined): DelegationWorkflowApi {
  if (!api)
    throw new DelegationControlError(
      "UNSUPPORTED",
      "Sequential workflows are unavailable on this Runtime",
    );
  return api;
}

function sourceApi(api: SourceApi | undefined): SourceApi {
  if (!api)
    throw new DelegationControlError("UNSUPPORTED", "Sources are unavailable on this Runtime");
  return api;
}

function resumeApi(api: UsageLimitResumeApi | undefined): UsageLimitResumeApi {
  if (!api) throw new DelegationControlError("UNSUPPORTED", "Usage limit resumes are unavailable");
  return api;
}

function agentApi(api: AgentApi | undefined): AgentApi {
  if (!api)
    throw new DelegationControlError("UNSUPPORTED", "Named agents are unavailable on this Runtime");
  return api;
}

function scheduleApi(api: ScheduledSendApi | undefined): ScheduledSendApi {
  if (!api)
    throw new DelegationControlError(
      "UNSUPPORTED",
      "Scheduled sends are unavailable on this Runtime",
    );
  return api;
}

function reviewApi(api: ThreadReviewApi | undefined): ThreadReviewApi {
  if (!api)
    throw new DelegationControlError("UNSUPPORTED", "Thread review is unavailable on this Runtime");
  return api;
}

function waitingApi(api: WaitingSummaryApi | undefined): WaitingSummaryApi {
  if (!api)
    throw new DelegationControlError(
      "UNSUPPORTED",
      "Waiting summary is unavailable on this Runtime",
    );
  return api;
}

function onlyKeys(body: Record<string, unknown>, allowed: readonly string[], name: string): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key))
      throw new DelegationControlError("INVALID_ARGUMENT", `Unknown ${name} option: ${key}`);
  }
}

function nonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim())
    throw new DelegationControlError("INVALID_ARGUMENT", `${field} must be a non-empty string`);
  return value;
}

/** Validates source settings at the Runtime boundary; a token is never echoed back. */
function parseSourceSettings(body: Record<string, unknown>): GithubSourceSettings {
  onlyKeys(
    body,
    [
      "id",
      "provider",
      "repo",
      "token",
      "labels",
      "limit",
      "harnessId",
      "permissionModeId",
      "cwd",
      "assignee",
    ],
    "source",
  );
  const id = nonEmptyString(body.id, "id");
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/u.test(id))
    throw new DelegationControlError(
      "INVALID_ARGUMENT",
      "id must use lowercase letters, digits and hyphens (at most 64 characters)",
    );
  if (body.provider !== "github")
    throw new DelegationControlError("INVALID_ARGUMENT", "provider must be github");
  const repo = nonEmptyString(body.repo, "repo");
  if (!/^[^/\s]+\/[^/\s]+$/u.test(repo))
    throw new DelegationControlError("INVALID_ARGUMENT", "repo must be owner/repo");
  const token = nonEmptyString(body.token, "token");
  const settings: GithubSourceSettings = { id, provider: "github", repo, token };
  if (body.labels !== undefined) {
    if (
      !Array.isArray(body.labels) ||
      body.labels.length > 16 ||
      body.labels.some((label) => typeof label !== "string" || !label.trim())
    )
      throw new DelegationControlError("INVALID_ARGUMENT", "labels must be an array of names");
    settings.labels = body.labels as string[];
  }
  if (body.limit !== undefined) {
    if (
      typeof body.limit !== "number" ||
      !Number.isInteger(body.limit) ||
      body.limit < 1 ||
      body.limit > 50
    )
      throw new DelegationControlError("INVALID_ARGUMENT", "limit must be an integer from 1 to 50");
    settings.limit = body.limit;
  }
  if (body.harnessId !== undefined)
    settings.harnessId = nonEmptyString(body.harnessId, "harnessId");
  if (body.permissionModeId !== undefined) {
    const mode = nonEmptyString(body.permissionModeId, "permissionModeId");
    if (mode.length > 128 || !/^[A-Za-z0-9._~:-]+$/u.test(mode))
      throw new DelegationControlError("INVALID_ARGUMENT", "permissionModeId is not a valid ID");
    settings.permissionModeId = mode;
  }
  if (body.cwd !== undefined) settings.cwd = nonEmptyString(body.cwd, "cwd");
  if (body.assignee !== undefined) settings.assignee = nonEmptyString(body.assignee, "assignee");
  return settings;
}

const AGENT_INSTRUCTION_MAX = 20_000;

/** Where a memory entry applies; a project entry is filed under its repository's main checkout. */
function parseMemoryScope(value: unknown): MemoryScope {
  if (value !== "everywhere" && value !== "project")
    throw new DelegationControlError("INVALID_ARGUMENT", "scope must be everywhere or project");
  return value;
}

/** Validates a named agent at the Runtime boundary; an id is what callers and Threads name it by. */
function parseAgentProfile(body: Record<string, unknown>): AgentProfileInput {
  onlyKeys(
    body,
    [
      "id",
      "name",
      "description",
      "instructions",
      "harnessId",
      "model",
      "thinkingOptionId",
      "permissionModeId",
      "cwd",
      "role",
      "memoryEnabled",
    ],
    "agent",
  );
  const id = nonEmptyString(body.id, "id");
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/u.test(id))
    throw new DelegationControlError(
      "INVALID_ARGUMENT",
      "id must use lowercase letters, digits and hyphens (at most 64 characters)",
    );
  const profile: AgentProfileInput = {
    id,
    name: nonEmptyString(body.name, "name"),
    harnessId: nonEmptyString(body.harnessId, "harnessId"),
  };
  for (const field of ["description", "instructions"] as const) {
    const value = body[field];
    if (value === undefined) continue;
    if (typeof value !== "string")
      throw new DelegationControlError("INVALID_ARGUMENT", `${field} must be a string`);
    if (value.length > AGENT_INSTRUCTION_MAX)
      throw new DelegationControlError(
        "INVALID_ARGUMENT",
        `${field} must be at most ${AGENT_INSTRUCTION_MAX} characters`,
      );
    profile[field] = value;
  }
  for (const field of ["model", "thinkingOptionId", "cwd"] as const) {
    if (body[field] !== undefined) profile[field] = nonEmptyString(body[field], field);
  }
  if (body.permissionModeId !== undefined) {
    const mode = nonEmptyString(body.permissionModeId, "permissionModeId");
    if (mode.length > 128 || !/^[A-Za-z0-9._~:-]+$/u.test(mode))
      throw new DelegationControlError("INVALID_ARGUMENT", "permissionModeId is not a valid ID");
    profile.permissionModeId = mode;
  }
  if (body.memoryEnabled !== undefined) {
    if (typeof body.memoryEnabled !== "boolean")
      throw new DelegationControlError("INVALID_ARGUMENT", "memoryEnabled must be a boolean");
    profile.memoryEnabled = body.memoryEnabled;
  }
  if (body.role !== undefined) {
    if (body.role !== "worker" && body.role !== "coordinator")
      throw new DelegationControlError("INVALID_ARGUMENT", "role must be worker or coordinator");
    profile.role = body.role as AgentRole;
  }
  return profile;
}

function parseQuotaWindows(body: Record<string, unknown>): QuotaPaceWindow[] {
  onlyKeys(body, ["windows", "locale", "now"], "quota advice");
  if (!Array.isArray(body.windows) || body.windows.length === 0)
    throw new DelegationControlError("INVALID_ARGUMENT", "windows must be a non-empty array");
  if (body.windows.length > 16)
    throw new DelegationControlError("INVALID_ARGUMENT", "at most 16 windows");
  return body.windows.map((entry, index) => {
    if (!entry || typeof entry !== "object")
      throw new DelegationControlError(
        "INVALID_ARGUMENT",
        `windows[${String(index)}] must be an object`,
      );
    const window = entry as Record<string, unknown>;
    const label = nonEmptyString(window.label, `windows[${String(index)}].label`);
    const usedPercent = window.usedPercent;
    if (typeof usedPercent !== "number" || !Number.isFinite(usedPercent))
      throw new DelegationControlError(
        "INVALID_ARGUMENT",
        `windows[${String(index)}].usedPercent must be a number`,
      );
    const resetsAt =
      typeof window.resetsAt === "number"
        ? window.resetsAt
        : typeof window.resetsAt === "string"
          ? Date.parse(window.resetsAt)
          : Number.NaN;
    if (!Number.isFinite(resetsAt))
      throw new DelegationControlError(
        "INVALID_ARGUMENT",
        `windows[${String(index)}].resetsAt must be an ISO timestamp or epoch ms`,
      );
    const windowMinutes = window.windowMinutes;
    if (typeof windowMinutes !== "number" || !Number.isFinite(windowMinutes) || windowMinutes <= 0)
      throw new DelegationControlError(
        "INVALID_ARGUMENT",
        `windows[${String(index)}].windowMinutes must be a positive number`,
      );
    return { label, usedPercent, resetsAt, windowMinutes };
  });
}

function parseReviewNotes(body: Record<string, unknown>): {
  threadId: string;
  notes: Array<{ path: string; line: number; note: string }>;
} {
  onlyKeys(body, ["threadId", "notes"], "review notes");
  const threadId = nonEmptyString(body.threadId, "threadId");
  if (!Array.isArray(body.notes) || body.notes.length === 0)
    throw new DelegationControlError("INVALID_ARGUMENT", "notes must be a non-empty array");
  const notes = body.notes.map((entry, index) => {
    if (!entry || typeof entry !== "object")
      throw new DelegationControlError(
        "INVALID_ARGUMENT",
        `notes[${String(index)}] must be an object`,
      );
    const note = entry as Record<string, unknown>;
    const line = note.line;
    if (typeof line !== "number" || !Number.isInteger(line) || line < 1)
      throw new DelegationControlError(
        "INVALID_ARGUMENT",
        `notes[${String(index)}].line must be a positive integer`,
      );
    return {
      path: nonEmptyString(note.path, `notes[${String(index)}].path`),
      line,
      note: nonEmptyString(note.note, `notes[${String(index)}].note`),
    };
  });
  return { threadId, notes };
}

function parseCiChecks(body: Record<string, unknown>): {
  threadId: string;
  checks: Array<{ name: string; summary?: string; url?: string }>;
  context?: string;
} {
  onlyKeys(body, ["threadId", "checks", "context"], "review ci");
  const threadId = nonEmptyString(body.threadId, "threadId");
  if (!Array.isArray(body.checks) || body.checks.length === 0)
    throw new DelegationControlError("INVALID_ARGUMENT", "checks must be a non-empty array");
  const checks = body.checks.map((entry, index) => {
    if (!entry || typeof entry !== "object")
      throw new DelegationControlError(
        "INVALID_ARGUMENT",
        `checks[${String(index)}] must be an object`,
      );
    const check = entry as Record<string, unknown>;
    return {
      name: nonEmptyString(check.name, `checks[${String(index)}].name`),
      ...(check.summary !== undefined
        ? { summary: nonEmptyString(check.summary, `checks[${String(index)}].summary`) }
        : {}),
      ...(check.url !== undefined
        ? { url: nonEmptyString(check.url, `checks[${String(index)}].url`) }
        : {}),
    };
  });
  return {
    threadId,
    checks,
    ...(body.context !== undefined ? { context: nonEmptyString(body.context, "context") } : {}),
  };
}

/** The delegation routes shared by the Host control server and the external client listener. */
export async function routeDelegationRequest(
  handlers: {
    api: DelegationControlApi;
    watchApi?: DelegationWatchApi;
    workflowApi?: DelegationWorkflowApi;
    sessionTodos?: SessionTodos;
    inventory?: HostInventory;
    sourceApi?: SourceApi;
    resumeApi?: UsageLimitResumeApi;
    agentApi?: AgentApi;
    scheduleApi?: ScheduledSendApi;
    reviewApi?: ThreadReviewApi;
    waitingApi?: WaitingSummaryApi;
  },
  route: string | undefined,
  body: Record<string, unknown>,
): Promise<unknown> {
  switch (route) {
    case "/v1/host/info":
    case "/v1/project/list":
      if (!handlers.inventory)
        throw new DelegationControlError("UNSUPPORTED", "Host inventory is unavailable");
      return route === "/v1/host/info"
        ? handlers.inventory.info(body)
        : handlers.inventory.projects(body);
    case "/v1/thread/file":
      return readThreadResultFile(handlers.api, body);
    case "/v1/harness/list":
      return handlers.api.listHarnesses(body as HarnessListInput);
    case "/v1/harness/inspect":
      return handlers.api.inspect(body as unknown as HarnessInspectInput);
    case "/v1/delegate/start": {
      const { worktree, base, agent, ...start } = body;
      const agents = agent === undefined ? undefined : agentApi(handlers.agentApi);
      const resolved = agents
        ? await agents.resolveStart({
            agentId: nonEmptyString(agent, "agent"),
            task: nonEmptyString(start.task, "task"),
            ...(typeof start.harnessId === "string" ? { harnessId: start.harnessId } : {}),
            ...(typeof start.cwd === "string" ? { cwd: start.cwd } : {}),
            ...(typeof start.model === "string" ? { model: start.model } : {}),
            ...(typeof start.thinkingOptionId === "string"
              ? { thinkingOptionId: start.thinkingOptionId }
              : {}),
            ...(typeof start.taskPermissionMode === "string"
              ? { permissionModeId: start.taskPermissionMode }
              : {}),
          })
        : undefined;
      const request: Record<string, unknown> = resolved
        ? {
            ...start,
            harnessId: resolved.harnessId,
            task: resolved.task,
            ...(resolved.cwd !== undefined ? { cwd: resolved.cwd } : {}),
            ...(resolved.model !== undefined ? { model: resolved.model } : {}),
            ...(resolved.thinkingOptionId !== undefined
              ? { thinkingOptionId: resolved.thinkingOptionId }
              : {}),
            ...(resolved.permissionModeId !== undefined
              ? { taskPermissionMode: resolved.permissionModeId }
              : {}),
          }
        : start;
      return startWithDelegationWorktree(
        {
          cwd: request.cwd as string | undefined,
          branch: worktree as string | undefined,
          base: base as string | undefined,
        },
        async (cwd) => {
          const input: Record<string, unknown> = {
            ...request,
            ...(cwd !== undefined ? { cwd } : {}),
          };
          const result =
            input.watchTimeoutMs === undefined
              ? await handlers.api.start(input as unknown as DelegationStartInput)
              : await startWithWatch(handlers.api, watchApi(handlers.watchApi), input);
          // The Thread may write only the memory of the agent it was started as.
          const threadId = (result as { threadId?: unknown } | null)?.threadId;
          if (agents && resolved && typeof threadId === "string" && threadId) {
            await agents.bindThread(threadId, resolved.agentId);
          }
          return result;
        },
      );
    }
    case "/v1/thread/send":
      return body.watchTimeoutMs === undefined
        ? handlers.api.send(body as unknown as ThreadSendInput)
        : sendWithWatch(handlers.api, watchApi(handlers.watchApi), body);
    case "/v1/thread/handoff": {
      onlyKeys(body, ["threadId", "harnessId", "note"], "thread handoff");
      if (!handlers.api.handoff) {
        throw new DelegationControlError("UNSUPPORTED", "Thread handoff is unavailable");
      }
      const note = body.note;
      if (note !== undefined && typeof note !== "string") {
        throw new DelegationControlError("INVALID_ARGUMENT", "note must be a string");
      }
      return handlers.api.handoff({
        threadId: nonEmptyString(body.threadId, "threadId"),
        harnessId: nonEmptyString(body.harnessId, "harnessId"),
        ...(note !== undefined ? { note } : {}),
      });
    }
    case "/v1/thread/cancel":
      return handlers.api.cancel(body as unknown as ThreadCancelInput);
    case "/v1/thread/export": {
      const input = body as unknown as ThreadExportInput;
      validateThreadExportInput(input);
      if (!handlers.api.exportThread)
        throw new DelegationControlError("UNSUPPORTED", "Thread export is unavailable");
      return handlers.api.exportThread(input);
    }
    case "/v1/thread/read":
    case "/v1/thread/wait": {
      if (
        route === "/v1/thread/wait" &&
        (body.threadIds !== undefined || body.when !== undefined)
      ) {
        if (body.threadId !== undefined) {
          throw new DelegationControlError(
            "INVALID_ARGUMENT",
            "threadId and threadIds are mutually exclusive",
          );
        }
        const allowedMany = new Set(["threadIds", "when", "view", "from", "to", "timeoutMs"]);
        for (const key of Object.keys(body)) {
          if (!allowedMany.has(key))
            throw new DelegationControlError("INVALID_ARGUMENT", `Unknown read option: ${key}`);
        }
        const waitManyInput: ThreadWaitManyInput = {
          threadIds: body.threadIds as string[],
          when: (body.when ?? "any") as ThreadWaitManyInput["when"],
          view: (body.view ?? "result") as ThreadWaitManyInput["view"],
          timeoutMs: body.timeoutMs as number,
          ...(body.from !== undefined ? { from: body.from as number } : {}),
          ...(body.to !== undefined ? { to: body.to as number } : {}),
        };
        return handlers.api.waitMany
          ? handlers.api.waitMany(waitManyInput)
          : waitManyThreads(handlers.api, waitManyInput);
      }
      const allowed = new Set([
        "threadId",
        "view",
        "from",
        "to",
        ...(route === "/v1/thread/read"
          ? ["hostId", "callerThreadId", "includeChanges"]
          : ["timeoutMs"]),
      ]);
      for (const key of Object.keys(body)) {
        if (!allowed.has(key))
          throw new DelegationControlError("INVALID_ARGUMENT", `Unknown read option: ${key}`);
      }
      if (
        route === "/v1/thread/read" &&
        body.includeChanges !== undefined &&
        typeof body.includeChanges !== "boolean"
      ) {
        throw new DelegationControlError("INVALID_ARGUMENT", "includeChanges must be a boolean");
      }
      validateReadOptions(body as unknown as ThreadReadInput);
      return route === "/v1/thread/read"
        ? handlers.api.read(body as unknown as ThreadReadInput)
        : handlers.api.wait(body as unknown as ThreadWaitInput);
    }
    case "/v1/thread/answer":
      return handlers.api.answer(body as unknown as ThreadAnswerInput);
    case "/v1/thread/watch":
      return watchApi(handlers.watchApi).watch(body as unknown as ThreadWatchInput);
    case "/v1/thread/watches":
      return watchApi(handlers.watchApi).watches();
    case "/v1/thread/list":
      return handlers.api.list(body as unknown as ThreadListInput);
    case "/v1/session-todos": {
      if (!handlers.sessionTodos)
        throw new DelegationControlError("UNSUPPORTED", "Session todos are unavailable");
      const { threadId, ...request } = body;
      return { groups: await handlers.sessionTodos.tool(threadId, request) };
    }
    case "/v1/task/capture": {
      const board = workflowApi(handlers.workflowApi).taskBoard;
      if (!board) throw new DelegationControlError("UNSUPPORTED", "Task board is unavailable");
      const { sourceThreadId, ...request } = body;
      if (typeof sourceThreadId !== "string" || !sourceThreadId) {
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "Task capture requires a source Thread",
        );
      }
      return board.request(request, sourceThreadId);
    }
    case "/v1/workflow/list":
      return workflowApi(handlers.workflowApi).list();
    case "/v1/workflow/run":
      return workflowApi(handlers.workflowApi).startRun(workflowRunStartParamsSchema.parse(body));
    case "/v1/workflow/status": {
      const runId = typeof body.runId === "string" ? body.runId.trim() : "";
      if (!runId) throw new DelegationControlError("INVALID_ARGUMENT", "runId is required");
      return workflowApi(handlers.workflowApi).getRun(runId);
    }
    case "/v1/workflow/action":
      return workflowApi(handlers.workflowApi).actionRun(workflowRunActionParamsSchema.parse(body));
    case "/v1/source/list":
      onlyKeys(body, [], "source list");
      return { sources: await sourceApi(handlers.sourceApi).list() };
    case "/v1/source/add": {
      const settings = parseSourceSettings(body);
      await sourceApi(handlers.sourceApi).add(settings);
      return { id: settings.id, repo: settings.repo, hasToken: true };
    }
    case "/v1/source/remove": {
      onlyKeys(body, ["id"], "source remove");
      return { removed: await sourceApi(handlers.sourceApi).remove(nonEmptyString(body.id, "id")) };
    }
    case "/v1/source/inbox":
      onlyKeys(body, [], "source inbox");
      return { imports: await sourceApi(handlers.sourceApi).inbox() };
    case "/v1/source/poll": {
      onlyKeys(body, ["id"], "source poll");
      const id = body.id === undefined ? undefined : nonEmptyString(body.id, "id");
      return sourceApi(handlers.sourceApi).poll({ ...(id ? { id } : {}) });
    }
    case "/v1/source/writeback": {
      onlyKeys(body, ["key", "body"], "source writeback");
      return sourceApi(handlers.sourceApi).writeback({
        key: nonEmptyString(body.key, "key"),
        body: nonEmptyString(body.body, "body"),
      });
    }
    case "/v1/source/sync": {
      onlyKeys(body, ["key"], "source sync");
      const key = body.key === undefined ? undefined : nonEmptyString(body.key, "key");
      return sourceApi(handlers.sourceApi).sync({ ...(key ? { key } : {}) });
    }
    case "/v1/source/reconcile": {
      onlyKeys(body, ["key"], "source reconcile");
      const key = body.key === undefined ? undefined : nonEmptyString(body.key, "key");
      return sourceApi(handlers.sourceApi).reconcile({ ...(key ? { key } : {}) });
    }
    case "/v1/schedule/list":
      onlyKeys(body, [], "schedule list");
      return { schedules: await scheduleApi(handlers.scheduleApi).list() };
    case "/v1/schedule/send": {
      onlyKeys(body, ["threadId", "message", "mode", "at", "resetsAt"], "schedule send");
      const mode = body.mode;
      if (mode !== "at" && mode !== "quota")
        throw new DelegationControlError("INVALID_ARGUMENT", "mode must be at or quota");
      return {
        schedule: await scheduleApi(handlers.scheduleApi).schedule({
          threadId: nonEmptyString(body.threadId, "threadId"),
          message: nonEmptyString(body.message, "message"),
          mode,
          ...(body.at !== undefined ? { at: nonEmptyString(body.at, "at") } : {}),
          ...(body.resetsAt !== undefined
            ? { resetsAt: nonEmptyString(body.resetsAt, "resetsAt") }
            : {}),
        }),
      };
    }
    case "/v1/schedule/cancel": {
      onlyKeys(body, ["id"], "schedule cancel");
      return {
        cancelled: await scheduleApi(handlers.scheduleApi).cancel(nonEmptyString(body.id, "id")),
      };
    }
    case "/v1/quota/advice": {
      const windows = parseQuotaWindows(body);
      const now =
        typeof body.now === "number" && Number.isFinite(body.now)
          ? body.now
          : typeof body.now === "string"
            ? Date.parse(body.now)
            : Date.now();
      if (!Number.isFinite(now))
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "now must be an ISO timestamp or epoch ms",
        );
      const locale = body.locale === "en" ? "en" : "zh-CN";
      const advice = quotaAdvice(windows, now).map((item) => ({
        ...item,
        summary: formatQuotaAdvice(item, locale),
      }));
      return { advice, now };
    }
    case "/v1/review/notes":
      return reviewApi(handlers.reviewApi).notes(parseReviewNotes(body));
    case "/v1/review/ci":
      return reviewApi(handlers.reviewApi).ci(parseCiChecks(body));
    case "/v1/waiting/list":
      onlyKeys(body, [], "waiting list");
      return await waitingApi(handlers.waitingApi).list();
    case "/v1/resume/list":
      onlyKeys(body, [], "resume list");
      return { resumes: await resumeApi(handlers.resumeApi).list() };
    case "/v1/resume/cancel": {
      onlyKeys(body, ["threadId"], "resume cancel");
      return {
        cancelled: await resumeApi(handlers.resumeApi).cancel(
          nonEmptyString(body.threadId, "threadId"),
        ),
      };
    }
    case "/v1/agent/list":
      onlyKeys(body, [], "agent list");
      return { agents: await agentApi(handlers.agentApi).list() };
    case "/v1/agent/add":
      return { agent: await agentApi(handlers.agentApi).add(parseAgentProfile(body)) };
    case "/v1/agent/remove": {
      onlyKeys(body, ["id"], "agent remove");
      return { removed: await agentApi(handlers.agentApi).remove(nonEmptyString(body.id, "id")) };
    }
    case "/v1/agent/memory/list": {
      onlyKeys(body, ["agentId"], "memory list");
      return await agentApi(handlers.agentApi).memories(nonEmptyString(body.agentId, "agentId"));
    }
    case "/v1/agent/memory/save": {
      onlyKeys(body, ["agentId", "text", "scope", "cwd", "callerThreadId"], "memory save");
      // A Thread that hides its identity would be taken for the user, so the CLI always sends the
      // Thread it runs in when it can resolve one. This keeps an ordinary agent write pending; it
      // does not stop a Thread that deliberately calls the route without its id.
      const callerThreadId =
        body.callerThreadId === undefined
          ? undefined
          : nonEmptyString(body.callerThreadId, "callerThreadId");
      const write = await agentApi(handlers.agentApi).remember({
        agentId: nonEmptyString(body.agentId, "agentId"),
        text: nonEmptyString(body.text, "text"),
        ...(body.scope !== undefined ? { scope: parseMemoryScope(body.scope) } : {}),
        ...(body.cwd !== undefined ? { cwd: nonEmptyString(body.cwd, "cwd") } : {}),
        ...(callerThreadId ? { callerThreadId } : {}),
      });
      return { memory: write.memory, outcome: write.outcome };
    }
    case "/v1/agent/memory/accept": {
      onlyKeys(body, ["agentId", "entryId"], "memory accept");
      return {
        memory: await agentApi(handlers.agentApi).accept(
          nonEmptyString(body.agentId, "agentId"),
          nonEmptyString(body.entryId, "entryId"),
        ),
      };
    }
    case "/v1/agent/memory/forget": {
      onlyKeys(body, ["agentId", "entryId"], "memory forget");
      return {
        forgotten: await agentApi(handlers.agentApi).forget(
          nonEmptyString(body.agentId, "agentId"),
          nonEmptyString(body.entryId, "entryId"),
        ),
      };
    }
    case "/v1/agent/memory/clear": {
      onlyKeys(body, ["agentId"], "memory clear");
      return {
        cleared: await agentApi(handlers.agentApi).clear(nonEmptyString(body.agentId, "agentId")),
      };
    }
    default:
      throw new DelegationControlError("INVALID_ARGUMENT", "Unknown Runtime control route");
  }
}

export async function startDelegationControlServer(input: {
  token: string;
  api: DelegationControlApi;
  watchApi?: DelegationWatchApi;
  workflowApi?: DelegationWorkflowApi;
  sessionTodos?: SessionTodos;
  inventory?: HostInventory;
  sourceApi?: SourceApi;
  resumeApi?: UsageLimitResumeApi;
  agentApi?: AgentApi;
  scheduleApi?: ScheduledSendApi;
  reviewApi?: ThreadReviewApi;
  waitingApi?: WaitingSummaryApi;
}): Promise<DelegationControlServer> {
  const server = createServer((request, response) => {
    void (async () => {
      if (request.method !== "POST") {
        writeJson(response, 405, {
          error: { code: "INVALID_ARGUMENT", message: "POST is required" },
        });
        return;
      }
      if (!matchesBearerToken(request.headers.authorization, input.token)) {
        writeJson(response, 401, {
          error: { code: "RUNTIME_UNREACHABLE", message: "Runtime token is invalid" },
        });
        return;
      }
      const body = await jsonBody(request);
      writeJson(response, 200, await routeDelegationRequest(input, request.url, body));
    })().catch((error) => {
      writeJson(response, error instanceof DelegationControlError ? 400 : 500, errorBody(error));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address() as AddressInfo;
  return {
    endpoint: `http://127.0.0.1:${address.port}`,
    close: () => closeServer(server),
  };
}
