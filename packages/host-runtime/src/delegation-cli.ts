import type { JsonValue } from "@codexplus/protocol-core";
import path from "node:path";
import { readFile } from "node:fs/promises";
import type { Readable, Writable } from "node:stream";

import { delegationCliHelp, type DelegationCliCommand } from "./delegation-cli-help.js";
import {
  parseDelegationArguments,
  parseDelegationTurnRange,
  type DelegationCliArguments,
} from "./delegation-cli-options.js";
import { compactDelegationOutput, jsonDelegationOutput } from "./delegation-cli-output.js";
import { resolveCliTextInput } from "./delegation-cli-text-input.js";
import { startWithDelegationWorktree } from "./delegation-worktree.js";
import { assertDelegationTextCommand, textDelegationOutput } from "./delegation-cli-text.js";
import { resolveRuntimeConnection, usesExternalClient } from "./delegation-runtime-connection.js";
import { runClientCommand } from "./external-client-cli.js";
import { originClientName } from "./external-client-origin.js";

export { DELEGATION_HELP } from "./delegation-cli-help.js";

import {
  DEFAULT_LIST_LIMIT,
  DEFAULT_LIST_SORT,
  DEFAULT_WAIT_TIMEOUT_MS,
  DEFAULT_WATCH_TIMEOUT_MS,
  DELEGATION_RUNTIME_ENDPOINT_ENV,
  DELEGATION_THREAD_ID_ENV,
  NATIVE_CODEX_THREAD_ID_ENV,
  DelegationControlError,
  type DelegationControlErrorCode,
} from "./delegation-types.js";

// Node's fetch abandons a request that sends no response headers for 300 s, so
// longer waits are split into Runtime requests that each answer well before then.
const MAX_WAIT_REQUEST_MS = 240_000;
const EVENT_FOLLOW_POLL_MS = 55_000;
const MAX_LIMIT = 100;

function normalizeThreadId(value: string): string {
  const prefix = "codex://threads/";
  const normalized = value.startsWith(prefix) ? value.slice(prefix.length) : value;
  if (!normalized || normalized.includes("/") || normalized.includes("?")) {
    throw new DelegationControlError("INVALID_ARGUMENT", "Thread identifier is invalid");
  }
  return normalized;
}

function readThreadReference(value: string): { threadId: string; hostId?: string } {
  if (!value.startsWith("thread://")) return { threadId: normalizeThreadId(value) };
  const match = /^thread:\/\/([^/?#]+)(?:\?hostId=([^&#]+))?$/u.exec(value);
  if (!match?.[1])
    throw new DelegationControlError("INVALID_ARGUMENT", "Thread reference is invalid");
  return {
    threadId: normalizeThreadId(match[1]),
    ...(match[2] ? { hostId: decodeHostId(match[2]) } : {}),
  };
}

function decodeHostId(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new DelegationControlError("INVALID_ARGUMENT", "Thread reference is invalid");
  }
}

function positiveInteger(value: string | undefined, name: string, maximum?: number): number {
  const number = value && /^[0-9]+$/u.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(number) || number <= 0 || (maximum && number > maximum)) {
    throw new DelegationControlError(
      "INVALID_ARGUMENT",
      `${name} must be a positive integer${maximum ? ` no greater than ${maximum}` : ""}`,
    );
  }
  return number;
}

/** Load the existing reply result; its owner interprets and validates it. */
function questionReply(source: string, path: string): JsonValue {
  try {
    return JSON.parse(source) as JsonValue;
  } catch (error) {
    throw new DelegationControlError(
      "INVALID_ARGUMENT",
      `Answers file '${path}' is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function value(parsed: DelegationCliArguments, name: string): string | undefined {
  return parsed.options.get(name);
}

/** Resolve --cwd against the caller's cwd; the Runtime would otherwise resolve it against its own. */
function cwdOption(parsed: DelegationCliArguments): string | undefined {
  const cwd = value(parsed, "--cwd");
  return cwd ? path.resolve(process.cwd(), cwd) : undefined;
}

function rejectUnknown(parsed: DelegationCliArguments, allowed: readonly string[]): void {
  const known = new Set([...allowed, "--format"]);
  for (const name of parsed.options.keys()) {
    if (!known.has(name))
      throw new DelegationControlError("INVALID_ARGUMENT", `Unknown option '${name}'`);
  }
}

/** Reads a UTF-8 file or piped stdin (`-`) for JSON payloads the Runtime will re-validate. */
async function readCliPayloadFile(
  file: string,
  stdin: Readable & { isTTY?: boolean } = process.stdin,
): Promise<string> {
  if (file !== "-") return await readFile(path.resolve(file), "utf8");
  const map = new Map<string, string>([["--body-file", "-"]]);
  const body = await resolveCliTextInput(map, "--body", stdin);
  if (body === undefined)
    throw new DelegationControlError("INVALID_ARGUMENT", "--body-file - requires piped stdin");
  return body;
}

async function requestRuntime(input: {
  environment: NodeJS.ProcessEnv;
  path: string;
  body: Record<string, unknown>;
  fetchImpl?: typeof fetch;
}): Promise<unknown> {
  const { endpoint, token, kind } = await resolveRuntimeConnection(input.environment);
  let response: Response;
  try {
    response = await (input.fetchImpl ?? fetch)(new URL(input.path, endpoint), {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(input.body),
      // The Runtime never redirects; following one would resend the request elsewhere.
      redirect: "error",
    });
  } catch (error) {
    throw new DelegationControlError(
      "RUNTIME_UNREACHABLE",
      kind === "client"
        ? "Host Runtime could not be reached through the external client listener. Check that codexplus is running and the listener port is not turned off."
        : "Host Runtime could not be reached. If this command runs inside native Codex, use a session sandbox that permits local Runtime connections or run the command explicitly outside the sandbox.",
      { cause: error instanceof Error ? error.message : String(error) },
    );
  }
  let body: { error?: { code?: unknown; message?: unknown; details?: unknown } };
  try {
    const parsed: unknown = await response.json();
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("Runtime response is not a JSON object");
    }
    body = parsed as typeof body;
  } catch (error) {
    throw new DelegationControlError(
      "RUNTIME_UNREACHABLE",
      `Host Runtime returned an unreadable response (HTTP ${response.status}). Check that ${DELEGATION_RUNTIME_ENDPOINT_ENV} points to the Host Runtime.`,
      {
        reason: "invalid_runtime_response",
        status: response.status,
        cause: error instanceof Error ? error.message : String(error),
      },
    );
  }
  if (!response.ok || body.error) {
    const code = typeof body.error?.code === "string" ? body.error.code : "INTERNAL_ERROR";
    const message =
      typeof body.error?.message === "string" ? body.error.message : "Runtime request failed";
    throw new DelegationControlError(
      code as DelegationControlErrorCode,
      message,
      body.error?.details as Record<string, unknown> | undefined,
    );
  }
  return body;
}

/** Waits are non-consuming, so a long wait repeats bounded Runtime waits until its own deadline. */
async function waitInSlices(
  body: Record<string, unknown> & { timeoutMs?: number },
  request: (body: Record<string, unknown>) => Promise<unknown>,
): Promise<unknown> {
  const deadline = Date.now() + (body.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS);
  while (true) {
    const remaining = Math.max(1, deadline - Date.now());
    const result = await request({ ...body, timeoutMs: Math.min(remaining, MAX_WAIT_REQUEST_MS) });
    const timedOut = (result as { timedOut?: unknown } | null)?.timedOut === true;
    if (!timedOut || deadline - Date.now() <= 0) return result;
  }
}

function writeJson(output: Writable, value: unknown): void {
  output.write(`${JSON.stringify(value, null, 2)}\n`);
}

/** A Thread, or `client:<name>` for an external client's own event log. */
function normalizeNotifyTarget(value: string): string {
  return originClientName(value) !== undefined ? value : normalizeThreadId(value);
}

/** The calling Thread: Host-provided for External Harnesses, Codex-provided for native Codex. */
function callerThreadId(environment: NodeJS.ProcessEnv): string | undefined {
  return (
    environment[DELEGATION_THREAD_ID_ENV] || environment[NATIVE_CODEX_THREAD_ID_ENV] || undefined
  );
}

export async function runDelegationCli(input: {
  arguments: string[];
  environment?: NodeJS.ProcessEnv;
  output?: Writable;
  diagnosticOutput?: Writable;
  stdin?: Readable & { isTTY?: boolean };
  fetchImpl?: typeof fetch;
}): Promise<number> {
  const output = input.output ?? process.stdout;
  const diagnosticOutput = input.diagnosticOutput ?? process.stderr;
  const environment = input.environment ?? process.env;
  try {
    const [group, command, ...rest] = input.arguments;
    if (group === "user_todo_list" || group === "user_todo_add" || group === "user_todo_check") {
      const arguments_ = input.arguments.slice(1);
      if (arguments_.length === 1 && ["--help", "-h"].includes(arguments_[0] ?? "")) {
        output.write(
          `codexplus ${group}${group === "user_todo_list" ? "" : " --input-file <json-file|->"}\n`,
        );
        return 0;
      }
      const threadId = callerThreadId(environment);
      if (!threadId || (await usesExternalClient(environment)))
        throw new DelegationControlError("FORBIDDEN", "Session todos require a main Thread");
      let payload: Record<string, unknown> = {};
      if (
        group === "user_todo_list"
          ? arguments_.length !== 0
          : arguments_.length !== 2 || command !== "--input-file"
      )
        throw new DelegationControlError("INVALID_ARGUMENT", `See ${group} --help`);
      if (group !== "user_todo_list") {
        const options = parseDelegationArguments(arguments_);
        const content = await resolveCliTextInput(options.options, "--input", input.stdin);
        try {
          const value: unknown = JSON.parse(content ?? "");
          if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
          payload = value as Record<string, unknown>;
        } catch {
          throw new DelegationControlError(
            "INVALID_ARGUMENT",
            "--input-file must contain a JSON object",
          );
        }
      }
      writeJson(
        output,
        await requestRuntime({
          environment,
          path: "/v1/session-todos",
          body: {
            ...payload,
            action: group.slice("user_todo_".length),
            threadId: normalizeThreadId(threadId),
          },
          ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        }),
      );
      return 0;
    }
    const help = delegationCliHelp(input.arguments);
    if (help !== undefined) {
      output.write(help);
      return 0;
    }
    const parsed = parseDelegationArguments(group === "events" ? input.arguments.slice(1) : rest);
    const format = value(parsed, "--format") ?? "json";
    if (format !== "json" && format !== "compact" && format !== "text") {
      throw new DelegationControlError(
        "INVALID_ARGUMENT",
        "--format must be json, compact or text",
      );
    }
    if (format === "text")
      assertDelegationTextCommand(group === "events" ? group : `${group} ${command}`);
    const writeResult = (
      name: DelegationCliCommand,
      body: unknown,
      view: "result" | "messages" = "result",
    ): void => {
      if (format === "text") {
        const text = textDelegationOutput(name, body, view);
        output.write(text.endsWith("\n") ? text : `${text}\n`);
      } else {
        writeJson(
          output,
          format === "json"
            ? jsonDelegationOutput(name, body)
            : compactDelegationOutput(name, body, view),
        );
      }
    };
    if (group === "events") {
      const options = parsed;
      rejectUnknown(options, ["--after", "--limit", "--follow"]);
      if (options.positionals.length > 0)
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "events accepts no positional arguments",
        );
      if (!(await usesExternalClient(environment)))
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "events are kept for external clients; use local CLI credentials or an explicit external client token",
        );
      const follow = value(options, "--follow");
      if (follow !== undefined && follow !== "true" && follow !== "false")
        throw new DelegationControlError("INVALID_ARGUMENT", "--follow must be true or false");
      let after = value(options, "--after") ? Number(value(options, "--after")) : 0;
      if (!Number.isSafeInteger(after) || after < 0)
        throw new DelegationControlError("INVALID_ARGUMENT", "--after must be an event id");
      const limit = value(options, "--limit")
        ? positiveInteger(value(options, "--limit"), "--limit", MAX_LIMIT)
        : MAX_LIMIT;
      const poll = (timeoutMs: number) =>
        requestRuntime({
          environment,
          path: "/v1/events/poll",
          body: { after, limit, timeoutMs },
          ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        }) as Promise<{ events: Array<{ id: number }>; cursor: number }>;
      if (follow !== "true") {
        writeJson(output, await poll(0));
        return 0;
      }
      // One JSON line per event until interrupted; the last id printed is the cursor to resume from.
      while (true) {
        const page = await poll(EVENT_FOLLOW_POLL_MS);
        for (const event of page.events) output.write(`${JSON.stringify(event)}\n`);
        after = page.cursor;
      }
    }
    if (group === "client") {
      rejectUnknown(parsed, ["--scope"]);
      writeJson(
        output,
        await runClientCommand(command, parsed.positionals, environment, {
          scope: value(parsed, "--scope"),
        }),
      );
      return 0;
    }
    if ((group === "host" && command === "info") || (group === "project" && command === "list")) {
      rejectUnknown(
        parsed,
        group === "host" ? ["--refresh"] : ["--refresh", "--query", "--offset", "--limit"],
      );
      if (parsed.positionals.length)
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "This command accepts no positional arguments",
        );
      const refresh = value(parsed, "--refresh");
      if (refresh !== undefined && refresh !== "true" && refresh !== "false")
        throw new DelegationControlError("INVALID_ARGUMENT", "--refresh must be true or false");
      const offset = value(parsed, "--offset");
      if (offset !== undefined && (!/^\d+$/u.test(offset) || !Number.isSafeInteger(Number(offset))))
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "--offset must be a non-negative integer",
        );
      writeResult(
        group === "host" ? "host info" : "project list",
        await requestRuntime({
          environment,
          path: group === "host" ? "/v1/host/info" : "/v1/project/list",
          body: {
            ...(refresh !== undefined ? { refresh: refresh === "true" } : {}),
            ...(value(parsed, "--query") !== undefined ? { query: value(parsed, "--query") } : {}),
            ...(offset !== undefined ? { offset: Number(offset) } : {}),
            ...(value(parsed, "--limit")
              ? { limit: positiveInteger(value(parsed, "--limit"), "--limit", MAX_LIMIT) }
              : {}),
          },
          ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        }),
      );
      return 0;
    }
    if (group === "thread" && command === "file") {
      rejectUnknown(parsed, ["--path", "--offset", "--limit", "--revision"]);
      const threadId = parsed.positionals[0];
      if (parsed.positionals.length !== 1 || !threadId || !value(parsed, "--path"))
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "thread file requires one Thread and --path",
        );
      const offset = value(parsed, "--offset");
      if (offset !== undefined && (!/^\d+$/u.test(offset) || !Number.isSafeInteger(Number(offset))))
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "--offset must be a non-negative integer",
        );
      writeResult(
        "thread file",
        await requestRuntime({
          environment,
          path: "/v1/thread/file",
          body: {
            threadId: normalizeThreadId(threadId),
            path: value(parsed, "--path"),
            ...(offset !== undefined ? { offset: Number(offset) } : {}),
            ...(value(parsed, "--limit")
              ? { limit: positiveInteger(value(parsed, "--limit"), "--limit", 1_048_576) }
              : {}),
            ...(value(parsed, "--revision") ? { revision: value(parsed, "--revision") } : {}),
          },
          ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        }),
      );
      return 0;
    }
    if (group === "harness" && command === "list") {
      rejectUnknown(parsed, []);
      if (parsed.positionals.length > 0) {
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "harness list accepts no positional arguments",
        );
      }
      const caller = callerThreadId(environment);
      writeResult(
        "harness list",
        await requestRuntime({
          environment,
          path: "/v1/harness/list",
          body: caller ? { parentThreadId: normalizeThreadId(caller) } : {},
          ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        }),
      );
      return 0;
    }
    if (group === "harness" && command === "inspect") {
      rejectUnknown(parsed, ["--cwd", "--refresh"]);
      if (parsed.positionals.length !== 1) {
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "harness inspect requires one Harness identifier",
        );
      }
      const harnessId = parsed.positionals[0];
      if (!harnessId) {
        throw new DelegationControlError("INVALID_ARGUMENT", "Harness identifier is required");
      }
      const refresh = value(parsed, "--refresh");
      if (refresh !== undefined && refresh !== "true" && refresh !== "false") {
        throw new DelegationControlError("INVALID_ARGUMENT", "--refresh must be true or false");
      }
      const caller = callerThreadId(environment);
      writeResult(
        "harness inspect",
        await requestRuntime({
          environment,
          path: "/v1/harness/inspect",
          body: {
            harnessId,
            ...(caller ? { parentThreadId: normalizeThreadId(caller) } : {}),
            ...(cwdOption(parsed) ? { cwd: cwdOption(parsed) } : {}),
            ...(refresh !== undefined ? { refresh: refresh === "true" } : {}),
            ...(!caller ? { credentialAccess: refresh === "true" ? "retry" : "allow" } : {}),
          },
          ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        }),
      );
      return 0;
    }
    if (group === "delegate" && command === "start") {
      rejectUnknown(parsed, [
        "--harness",
        "--agent",
        "--task",
        "--task-file",
        "--task-name",
        "--cwd",
        "--worktree",
        "--base",
        "--model",
        "--thinking",
        "--parent-thread",
        "--request-id",
        "--watch",
        "--watch-timeout-ms",
        "--ref",
      ]);
      if (parsed.positionals.length > 0)
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "delegate start accepts no positional arguments",
        );
      const harnessId = value(parsed, "--harness");
      const agentId = value(parsed, "--agent");
      const task = await resolveCliTextInput(parsed.options, "--task", input.stdin);
      // A named agent carries its own Harness, so --harness is only required without one.
      if ((!harnessId && !agentId) || !task)
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "either --harness or --agent, and either --task or --task-file, are required",
        );
      const parentThread = value(parsed, "--parent-thread") ?? callerThreadId(environment);
      const watch = value(parsed, "--watch");
      if (watch !== undefined && watch !== "true" && watch !== "false")
        throw new DelegationControlError("INVALID_ARGUMENT", "--watch must be true or false");
      if (watch !== "true" && value(parsed, "--watch-timeout-ms"))
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "--watch-timeout-ms requires --watch true",
        );
      // Validate all local options before creating a worktree or making a Runtime request.
      const model = value(parsed, "--model");
      const body = {
        ...(harnessId ? { harnessId } : {}),
        ...(agentId ? { agent: agentId } : {}),
        task,
        ...(value(parsed, "--task-name") !== undefined
          ? { taskName: value(parsed, "--task-name") }
          : {}),
        ...(cwdOption(parsed) ? { cwd: cwdOption(parsed) } : {}),
        ...(model === undefined ? {} : { model }),
        ...(value(parsed, "--thinking") ? { thinkingOptionId: value(parsed, "--thinking") } : {}),
        ...(parentThread ? { parentThreadId: normalizeThreadId(parentThread) } : {}),
        ...(value(parsed, "--request-id") ? { requestId: value(parsed, "--request-id") } : {}),
        ...(parsed.repeated.get("--ref") ? { refs: parsed.repeated.get("--ref") } : {}),
        ...(watch === "true"
          ? {
              watchTimeoutMs: value(parsed, "--watch-timeout-ms")
                ? positiveInteger(value(parsed, "--watch-timeout-ms"), "--watch-timeout-ms")
                : DEFAULT_WATCH_TIMEOUT_MS,
            }
          : {}),
      };
      writeResult(
        "delegate start",
        await startWithDelegationWorktree(
          {
            cwd: body.cwd ?? (value(parsed, "--worktree") ? process.cwd() : undefined),
            branch: value(parsed, "--worktree"),
            base: value(parsed, "--base"),
          },
          (cwd) =>
            requestRuntime({
              environment,
              path: "/v1/delegate/start",
              body: { ...body, ...(cwd ? { cwd } : {}) },
              ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
            }),
        ),
      );
      return 0;
    }
    if (group === "thread" && command === "handoff") {
      rejectUnknown(parsed, ["--harness", "--note", "--note-file"]);
      if (parsed.positionals.length !== 1) {
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "thread handoff requires one Thread identifier",
        );
      }
      const threadId = parsed.positionals[0];
      const harnessId = value(parsed, "--harness");
      if (!threadId) {
        throw new DelegationControlError("INVALID_ARGUMENT", "Thread identifier is required");
      }
      if (!harnessId) {
        throw new DelegationControlError("INVALID_ARGUMENT", "--harness is required");
      }
      const note = await resolveCliTextInput(parsed.options, "--note", input.stdin);
      writeResult(
        "thread handoff",
        await requestRuntime({
          environment,
          path: "/v1/thread/handoff",
          body: {
            threadId: normalizeThreadId(threadId),
            harnessId,
            ...(note !== undefined ? { note } : {}),
          },
          ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        }),
      );
      return 0;
    }
    if (group === "thread" && command === "send") {
      rejectUnknown(parsed, [
        "--message",
        "--message-file",
        "--interrupt",
        "--steer",
        "--expected-turn",
        "--watch",
        "--watch-timeout-ms",
      ]);
      if (parsed.positionals.length !== 1) {
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "thread send requires one Thread identifier",
        );
      }
      const threadId = parsed.positionals[0];
      const message = await resolveCliTextInput(parsed.options, "--message", input.stdin);
      if (!threadId || !message?.trim()) {
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "Thread identifier and either --message or --message-file are required",
        );
      }
      const steer = value(parsed, "--steer");
      if (steer !== undefined && steer !== "true" && steer !== "false")
        throw new DelegationControlError("INVALID_ARGUMENT", "--steer must be true or false");
      const interrupt = value(parsed, "--interrupt");
      if (interrupt !== undefined && interrupt !== "true" && interrupt !== "false")
        throw new DelegationControlError("INVALID_ARGUMENT", "--interrupt must be true or false");
      if (steer === "true" && interrupt === "true")
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "--steer and --interrupt are mutually exclusive",
        );
      const watch = value(parsed, "--watch");
      if (watch !== undefined && watch !== "true" && watch !== "false")
        throw new DelegationControlError("INVALID_ARGUMENT", "--watch must be true or false");
      if (watch !== "true" && value(parsed, "--watch-timeout-ms"))
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "--watch-timeout-ms requires --watch true",
        );
      const expectedTurnId = value(parsed, "--expected-turn");
      if (expectedTurnId !== undefined && !expectedTurnId.trim())
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "--expected-turn must be a non-empty Turn identifier",
        );
      const parentThread = callerThreadId(environment);
      writeResult(
        "thread send",
        await requestRuntime({
          environment,
          path: "/v1/thread/send",
          body: {
            threadId: normalizeThreadId(threadId),
            message,
            ...(interrupt === "true" ? { interrupt: true } : {}),
            ...(steer !== undefined ? { steer: steer === "true" } : {}),
            ...(expectedTurnId !== undefined ? { expectedTurnId } : {}),
            ...(watch === "true"
              ? {
                  ...(parentThread ? { notifyThreadId: normalizeThreadId(parentThread) } : {}),
                  watchTimeoutMs: value(parsed, "--watch-timeout-ms")
                    ? positiveInteger(value(parsed, "--watch-timeout-ms"), "--watch-timeout-ms")
                    : DEFAULT_WATCH_TIMEOUT_MS,
                }
              : {}),
          },
          ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        }),
      );
      return 0;
    }
    if (group === "thread" && command === "export") {
      rejectUnknown(parsed, ["--out"]);
      const thread = parsed.positionals[0];
      if (parsed.positionals.length !== 1 || !thread)
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "thread export requires one Thread identifier",
        );
      const out = value(parsed, "--out");
      writeResult(
        "thread export",
        await requestRuntime({
          environment,
          path: "/v1/thread/export",
          body: {
            ...readThreadReference(thread),
            ...(out ? { out: path.resolve(process.cwd(), out) } : {}),
          },
          ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        }),
      );
      return 0;
    }
    if (group === "thread" && command === "cancel") {
      rejectUnknown(parsed, []);
      if (parsed.positionals.length !== 1) {
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "thread cancel requires one Thread identifier",
        );
      }
      const threadId = parsed.positionals[0];
      if (!threadId) {
        throw new DelegationControlError("INVALID_ARGUMENT", "Thread identifier is required");
      }
      writeResult(
        "thread cancel",
        await requestRuntime({
          environment,
          path: "/v1/thread/cancel",
          body: { threadId: normalizeThreadId(threadId) },
          ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        }),
      );
      return 0;
    }
    if (group === "thread" && (command === "read" || command === "wait")) {
      rejectUnknown(parsed, [
        "--view",
        "--from",
        "--to",
        "--timeout-ms",
        ...(command === "read" ? ["--host", "--changes"] : ["--when"]),
      ]);
      if (command === "read" && parsed.positionals.length !== 1)
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "thread read requires one Thread identifier",
        );
      if (command === "wait" && parsed.positionals.length < 1)
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "thread wait requires at least one Thread identifier",
        );
      const view = value(parsed, "--view") ?? "result";
      if (view !== "result" && view !== "messages")
        throw new DelegationControlError("INVALID_ARGUMENT", "--view must be result or messages");
      if (view === "result" && (value(parsed, "--from") || value(parsed, "--to")))
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "--from and --to require --view messages",
        );
      if (command === "read" && value(parsed, "--timeout-ms"))
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "--timeout-ms is valid only for thread wait",
        );
      const when = value(parsed, "--when");
      if (when !== undefined && when !== "any" && when !== "all")
        throw new DelegationControlError("INVALID_ARGUMENT", "--when must be any or all");
      const changes = value(parsed, "--changes");
      if (changes !== undefined && changes !== "true" && changes !== "false")
        throw new DelegationControlError("INVALID_ARGUMENT", "--changes must be true or false");
      const waitMany = command === "wait" && (parsed.positionals.length > 1 || when !== undefined);
      const threadId = parsed.positionals[0];
      if (!threadId)
        throw new DelegationControlError("INVALID_ARGUMENT", "Thread identifier is required");
      const reference = waitMany
        ? { threadIds: parsed.positionals.map(normalizeThreadId), when: when ?? "any" }
        : command === "read"
          ? readThreadReference(threadId)
          : { threadId: normalizeThreadId(threadId) };
      const hostId = value(parsed, "--host");
      if (hostId && "hostId" in reference && reference.hostId && hostId !== reference.hostId)
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "--host conflicts with the Thread reference",
        );
      const caller = command === "read" ? callerThreadId(environment) : undefined;
      const body = {
        ...reference,
        ...(hostId ? { hostId } : {}),
        ...(caller ? { callerThreadId: normalizeThreadId(caller) } : {}),
        ...(changes === "true" ? { includeChanges: true } : {}),
        view,
        ...parseDelegationTurnRange(parsed.options),
        ...(command === "wait"
          ? {
              timeoutMs: value(parsed, "--timeout-ms")
                ? positiveInteger(value(parsed, "--timeout-ms"), "--timeout-ms")
                : DEFAULT_WAIT_TIMEOUT_MS,
            }
          : {}),
      };
      const request = (requestBody: Record<string, unknown>) =>
        requestRuntime({
          environment,
          path: command === "read" ? "/v1/thread/read" : "/v1/thread/wait",
          body: requestBody,
          ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        });
      writeResult(
        command === "read" ? "thread read" : "thread wait",
        command === "read" ? await request(body) : await waitInSlices(body, request),
        view,
      );
      return 0;
    }
    if (group === "thread" && command === "answer") {
      rejectUnknown(parsed, ["--interaction", "--answers-file"]);
      if (parsed.positionals.length !== 1)
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "thread answer requires one Thread identifier",
        );
      const threadId = parsed.positionals[0];
      const interactionId = value(parsed, "--interaction");
      const answersFile = value(parsed, "--answers-file");
      if (!threadId || !interactionId?.trim() || !answersFile) {
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "Thread identifier, --interaction <id>, and --answers-file <file> are required",
        );
      }
      let source: string;
      try {
        source = await readFile(answersFile, "utf8");
      } catch (error) {
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          `Answers file '${answersFile}' could not be read: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      writeResult(
        "thread answer",
        await requestRuntime({
          environment,
          path: "/v1/thread/answer",
          body: {
            threadId: normalizeThreadId(threadId),
            interactionId,
            result: questionReply(source, answersFile),
          },
          ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        }),
      );
      return 0;
    }
    if (group === "thread" && command === "watch") {
      rejectUnknown(parsed, ["--notify", "--timeout-ms"]);
      if (parsed.positionals.length !== 1)
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "thread watch requires one Thread identifier",
        );
      const threadId = parsed.positionals[0];
      if (!threadId)
        throw new DelegationControlError("INVALID_ARGUMENT", "Thread identifier is required");
      const notifyThread = value(parsed, "--notify") ?? callerThreadId(environment);
      // An external client is notified itself; the Runtime fills that in.
      const external = await usesExternalClient(environment);
      if (!notifyThread && !external)
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "--notify <thread> is required when the caller Thread is unknown; delegate start reports it as parent",
        );
      writeResult(
        "thread watch",
        await requestRuntime({
          environment,
          path: "/v1/thread/watch",
          body: {
            threadId: normalizeThreadId(threadId),
            ...(notifyThread ? { notifyThreadId: normalizeNotifyTarget(notifyThread) } : {}),
            timeoutMs: value(parsed, "--timeout-ms")
              ? positiveInteger(value(parsed, "--timeout-ms"), "--timeout-ms")
              : DEFAULT_WATCH_TIMEOUT_MS,
          },
          ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        }),
      );
      return 0;
    }
    if (group === "thread" && command === "watches") {
      rejectUnknown(parsed, []);
      if (parsed.positionals.length > 0)
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "thread watches accepts no positional arguments",
        );
      writeResult(
        "thread watches",
        await requestRuntime({
          environment,
          path: "/v1/thread/watches",
          body: {},
          ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        }),
      );
      return 0;
    }
    if (group === "thread" && command === "list") {
      rejectUnknown(parsed, [
        "--cwd",
        "--parent",
        "--client",
        "--ref",
        "--limit",
        "--cursor",
        "--sort",
      ]);
      if (parsed.positionals.length > 0)
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "thread list accepts no positional arguments",
        );
      const sort = value(parsed, "--sort") ?? DEFAULT_LIST_SORT;
      if (
        !new Set([
          "created-asc",
          "created-desc",
          "updated-asc",
          "updated-desc",
          "recency-asc",
          "recency-desc",
        ]).has(sort)
      )
        throw new DelegationControlError("INVALID_ARGUMENT", "--sort is invalid");
      const parentThread = value(parsed, "--parent");
      const client = value(parsed, "--client");
      const ref = value(parsed, "--ref");
      // An external client has no workspace of its own, so it lists every workspace by default.
      const external = await usesExternalClient(environment);
      const cwd = cwdOption(parsed) ?? (external || client || ref ? undefined : process.cwd());
      writeResult(
        "thread list",
        await requestRuntime({
          environment,
          path: "/v1/thread/list",
          body: {
            ...(cwd ? { cwd } : {}),
            ...(parentThread ? { parentThreadId: normalizeThreadId(parentThread) } : {}),
            ...(client ? { client } : {}),
            ...(ref ? { ref } : {}),
            limit: value(parsed, "--limit")
              ? positiveInteger(value(parsed, "--limit"), "--limit", MAX_LIMIT)
              : DEFAULT_LIST_LIMIT,
            ...(value(parsed, "--cursor") ? { cursor: value(parsed, "--cursor") } : {}),
            sort,
          },
          ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        }),
      );
      return 0;
    }
    if (group === "task" && (command === "add" || command === "update")) {
      rejectUnknown(parsed, [
        "--title",
        "--task",
        "--task-file",
        "--cwd",
        "--id",
        "--request-id",
        "--start",
      ]);
      const source = callerThreadId(environment);
      const title = value(parsed, "--title");
      const details = await resolveCliTextInput(parsed.options, "--task", input.stdin);
      const id = value(parsed, "--id");
      const requestId = value(parsed, "--request-id");
      if (
        parsed.positionals.length ||
        !source ||
        !title ||
        !details ||
        (command === "update" && !id)
      ) {
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "Use task add/update with --title and --task-file from a source Thread; update also requires --id",
        );
      }
      writeJson(
        output,
        await requestRuntime({
          environment,
          path: "/v1/task/capture",
          body: {
            action: command === "add" ? "create" : "update",
            sourceThreadId: normalizeNotifyTarget(source),
            title,
            details,
            ...(command === "add"
              ? {
                  cwd: cwdOption(parsed) ?? process.cwd(),
                  ...(requestId ? { requestId } : {}),
                  ...(value(parsed, "--start") === "true" ? { start: true } : {}),
                }
              : { id }),
          },
          ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        }),
      );
      return 0;
    }
    if (group === "source") {
      const allowed: Record<string, readonly string[]> = {
        list: [],
        add: [
          "--id",
          "--repo",
          "--token",
          "--labels",
          "--limit",
          "--harness",
          "--permission-mode",
          "--cwd",
          "--assignee",
        ],
        remove: [],
        inbox: [],
        poll: ["--id"],
        sync: ["--key"],
        reconcile: ["--key"],
        writeback: ["--key", "--body", "--body-file"],
      };
      if (!command || !Object.hasOwn(allowed, command))
        throw new DelegationControlError("INVALID_ARGUMENT", `Unknown source command '${command}'`);
      rejectUnknown(parsed, allowed[command] ?? []);
      if (parsed.positionals.length)
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "source commands accept no positional arguments",
        );
      const text = (name: string): string | undefined => value(parsed, name);
      const request = async (path: string, body: Record<string, unknown>): Promise<unknown> =>
        requestRuntime({
          environment,
          path,
          body,
          ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        });
      let result: unknown;
      if (command === "list" || command === "inbox") {
        result = await request(command === "list" ? "/v1/source/list" : "/v1/source/inbox", {});
      } else if (command === "add") {
        const labels = text("--labels");
        const limit = text("--limit");
        result = await request("/v1/source/add", {
          id: text("--id"),
          provider: "github",
          repo: text("--repo"),
          token: text("--token"),
          ...(labels !== undefined
            ? {
                labels: labels
                  .split(",")
                  .map((label) => label.trim())
                  .filter(Boolean),
              }
            : {}),
          ...(limit !== undefined ? { limit: positiveInteger(limit, "--limit", 50) } : {}),
          ...(text("--harness") ? { harnessId: text("--harness") } : {}),
          ...(text("--permission-mode") ? { permissionModeId: text("--permission-mode") } : {}),
          ...(text("--cwd") ? { cwd: cwdOption(parsed) } : {}),
          ...(text("--assignee") ? { assignee: text("--assignee") } : {}),
        });
      } else if (command === "remove" || command === "poll") {
        result = await request(command === "remove" ? "/v1/source/remove" : "/v1/source/poll", {
          ...(text("--id") ? { id: text("--id") } : {}),
        });
      } else if (command === "sync" || command === "reconcile") {
        result = await request(command === "sync" ? "/v1/source/sync" : "/v1/source/reconcile", {
          ...(text("--key") ? { key: text("--key") } : {}),
        });
      } else {
        const body = await resolveCliTextInput(parsed.options, "--body", input.stdin);
        if (!body)
          throw new DelegationControlError(
            "INVALID_ARGUMENT",
            "writeback requires --body or --body-file",
          );
        result = await request("/v1/source/writeback", { key: text("--key"), body });
      }
      writeJson(output, result);
      return 0;
    }
    if (group === "schedule") {
      const allowed: Record<string, readonly string[]> = {
        list: [],
        send: ["--thread", "--message", "--message-file", "--mode", "--at", "--resets-at"],
        cancel: ["--id"],
      };
      if (!command || !Object.hasOwn(allowed, command))
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          `Unknown schedule command '${command}'`,
        );
      rejectUnknown(parsed, allowed[command] ?? []);
      if (parsed.positionals.length)
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "schedule commands accept no positional arguments",
        );
      const text = (name: string): string | undefined => value(parsed, name);
      if (command === "list") {
        writeJson(
          output,
          await requestRuntime({
            environment,
            path: "/v1/schedule/list",
            body: {},
            ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
          }),
        );
        return 0;
      }
      if (command === "cancel") {
        writeJson(
          output,
          await requestRuntime({
            environment,
            path: "/v1/schedule/cancel",
            body: { id: text("--id") },
            ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
          }),
        );
        return 0;
      }
      const mode = text("--mode");
      if (mode !== "at" && mode !== "quota")
        throw new DelegationControlError("INVALID_ARGUMENT", "--mode must be at or quota");
      const message = await resolveCliTextInput(parsed.options, "--message", input.stdin);
      if (!message)
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "schedule send requires --message or --message-file",
        );
      const thread = text("--thread");
      if (!thread)
        throw new DelegationControlError("INVALID_ARGUMENT", "schedule send requires --thread");
      writeJson(
        output,
        await requestRuntime({
          environment,
          path: "/v1/schedule/send",
          body: {
            threadId: normalizeThreadId(thread),
            message,
            mode,
            ...(text("--at") ? { at: text("--at") } : {}),
            ...(text("--resets-at") ? { resetsAt: text("--resets-at") } : {}),
          },
          ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        }),
      );
      return 0;
    }
    if (group === "quota" && command === "advice") {
      rejectUnknown(parsed, [
        "--label",
        "--used",
        "--resets-at",
        "--window-minutes",
        "--windows-file",
        "--locale",
        "--now",
      ]);
      if (parsed.positionals.length)
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "quota advice accepts no positional arguments",
        );
      const text = (name: string): string | undefined => value(parsed, name);
      let windows: unknown;
      const windowsFile = text("--windows-file");
      if (windowsFile) {
        windows = JSON.parse(await readCliPayloadFile(windowsFile, input.stdin));
        if (!Array.isArray(windows))
          throw new DelegationControlError(
            "INVALID_ARGUMENT",
            "--windows-file must contain a JSON array",
          );
      } else {
        const label = text("--label");
        const used = text("--used");
        const resetsAt = text("--resets-at");
        const windowMinutes = text("--window-minutes");
        if (!label || used === undefined || !resetsAt || windowMinutes === undefined)
          throw new DelegationControlError(
            "INVALID_ARGUMENT",
            "quota advice needs --windows-file, or --label --used --resets-at --window-minutes",
          );
        windows = [
          {
            label,
            usedPercent: Number(used),
            resetsAt,
            windowMinutes: Number(windowMinutes),
          },
        ];
      }
      writeJson(
        output,
        await requestRuntime({
          environment,
          path: "/v1/quota/advice",
          body: {
            windows,
            ...(text("--locale") ? { locale: text("--locale") } : {}),
            ...(text("--now") ? { now: text("--now") } : {}),
          },
          ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        }),
      );
      return 0;
    }
    if (group === "review") {
      if (command !== "notes" && command !== "ci")
        throw new DelegationControlError("INVALID_ARGUMENT", "Use review notes, or review ci");
      if (command === "notes") {
        rejectUnknown(parsed, ["--thread", "--note", "--notes-file"]);
        const text = (name: string): string | undefined => value(parsed, name);
        const thread = text("--thread");
        if (!thread)
          throw new DelegationControlError("INVALID_ARGUMENT", "review notes requires --thread");
        let notes: Array<{ path: string; line: number; note: string }>;
        const notesFile = text("--notes-file");
        if (notesFile) {
          const parsedNotes = JSON.parse(
            await readCliPayloadFile(notesFile, input.stdin),
          ) as unknown;
          if (!Array.isArray(parsedNotes))
            throw new DelegationControlError(
              "INVALID_ARGUMENT",
              "--notes-file must contain a JSON array",
            );
          notes = parsedNotes as Array<{ path: string; line: number; note: string }>;
        } else {
          const singleNote = text("--note");
          const noteFlags = parsed.repeated.get("--note") ?? (singleNote ? [singleNote] : []);
          if (noteFlags.length === 0)
            throw new DelegationControlError(
              "INVALID_ARGUMENT",
              "review notes requires --note path:line:text or --notes-file",
            );
          notes = noteFlags.map((entry, index) => {
            const [, notePath, noteLine, noteText] = /^([^:]+):(\d+):([\s\S]+)$/u.exec(entry) ?? [];
            if (notePath === undefined || noteLine === undefined || noteText === undefined)
              throw new DelegationControlError(
                "INVALID_ARGUMENT",
                `--note ${String(index + 1)} must be path:line:text`,
              );
            return { path: notePath, line: Number(noteLine), note: noteText };
          });
        }
        writeJson(
          output,
          await requestRuntime({
            environment,
            path: "/v1/review/notes",
            body: { threadId: normalizeThreadId(thread), notes },
            ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
          }),
        );
        return 0;
      }
      rejectUnknown(parsed, [
        "--thread",
        "--check",
        "--summary",
        "--url",
        "--context",
        "--context-file",
      ]);
      const text = (name: string): string | undefined => value(parsed, name);
      const thread = text("--thread");
      const name = text("--check");
      if (!thread || !name)
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "review ci requires --thread and --check",
        );
      const context = await resolveCliTextInput(parsed.options, "--context", input.stdin);
      writeJson(
        output,
        await requestRuntime({
          environment,
          path: "/v1/review/ci",
          body: {
            threadId: normalizeThreadId(thread),
            checks: [
              {
                name,
                ...(text("--summary") ? { summary: text("--summary") } : {}),
                ...(text("--url") ? { url: text("--url") } : {}),
              },
            ],
            ...(context ? { context } : {}),
          },
          ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        }),
      );
      return 0;
    }
    if (group === "waiting" && (command === "list" || command === undefined)) {
      rejectUnknown(parsed, []);
      if (parsed.positionals.length)
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "waiting list accepts no positional arguments",
        );
      writeJson(
        output,
        await requestRuntime({
          environment,
          path: "/v1/waiting/list",
          body: {},
          ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        }),
      );
      return 0;
    }
    if (group === "resume") {
      rejectUnknown(parsed, []);
      if (command === "list" && parsed.positionals.length === 0) {
        writeJson(
          output,
          await requestRuntime({
            environment,
            path: "/v1/resume/list",
            body: {},
            ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
          }),
        );
        return 0;
      }
      if (command === "cancel" && parsed.positionals.length === 1) {
        writeJson(
          output,
          await requestRuntime({
            environment,
            path: "/v1/resume/cancel",
            body: { threadId: normalizeThreadId(parsed.positionals[0] as string) },
            ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
          }),
        );
        return 0;
      }
      throw new DelegationControlError(
        "INVALID_ARGUMENT",
        "Use resume list, or resume cancel <thread>",
      );
    }
    if (group === "agent") {
      const allowed: Record<string, readonly string[]> = {
        list: [],
        add: [
          "--id",
          "--name",
          "--description",
          "--instructions",
          "--instructions-file",
          "--harness",
          "--model",
          "--thinking",
          "--permission-mode",
          "--cwd",
          "--role",
          "--memory",
        ],
        remove: ["--id"],
      };
      if (!command || !Object.hasOwn(allowed, command))
        throw new DelegationControlError("INVALID_ARGUMENT", `Unknown agent command '${command}'`);
      rejectUnknown(parsed, allowed[command] ?? []);
      if (parsed.positionals.length)
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "agent commands accept no positional arguments",
        );
      const text = (name: string): string | undefined => value(parsed, name);
      const request = async (path: string, body: Record<string, unknown>): Promise<unknown> =>
        requestRuntime({
          environment,
          path,
          body,
          ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        });
      let result: unknown;
      if (command === "list") {
        result = await request("/v1/agent/list", {});
      } else if (command === "remove") {
        result = await request("/v1/agent/remove", { id: text("--id") });
      } else {
        const memory = text("--memory");
        if (memory !== undefined && memory !== "true" && memory !== "false")
          throw new DelegationControlError("INVALID_ARGUMENT", "--memory must be true or false");
        const role = text("--role");
        if (role !== undefined && role !== "worker" && role !== "coordinator")
          throw new DelegationControlError(
            "INVALID_ARGUMENT",
            "--role must be worker or coordinator",
          );
        const instructions = await resolveCliTextInput(
          parsed.options,
          "--instructions",
          input.stdin,
        );
        result = await request("/v1/agent/add", {
          id: text("--id"),
          name: text("--name"),
          harnessId: text("--harness"),
          ...(text("--description") !== undefined ? { description: text("--description") } : {}),
          ...(instructions !== undefined ? { instructions } : {}),
          ...(text("--model") ? { model: text("--model") } : {}),
          ...(text("--thinking") ? { thinkingOptionId: text("--thinking") } : {}),
          ...(text("--permission-mode") ? { permissionModeId: text("--permission-mode") } : {}),
          ...(text("--cwd") ? { cwd: cwdOption(parsed) } : {}),
          ...(role ? { role } : {}),
          ...(memory !== undefined ? { memoryEnabled: memory === "true" } : {}),
        });
      }
      writeJson(output, result);
      return 0;
    }
    if (group === "memory") {
      const allowed: Record<string, readonly string[]> = {
        list: ["--agent"],
        save: ["--agent", "--text", "--text-file", "--scope", "--cwd"],
        accept: ["--agent", "--entry"],
        forget: ["--agent", "--entry"],
        clear: ["--agent"],
      };
      if (!command || !Object.hasOwn(allowed, command))
        throw new DelegationControlError("INVALID_ARGUMENT", `Unknown memory command '${command}'`);
      rejectUnknown(parsed, allowed[command] ?? []);
      if (parsed.positionals.length)
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "memory commands accept no positional arguments",
        );
      const text = (name: string): string | undefined => value(parsed, name);
      const request = async (path: string, body: Record<string, unknown>): Promise<unknown> =>
        requestRuntime({
          environment,
          path,
          body,
          ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        });
      const agentId = text("--agent");
      if (!agentId)
        throw new DelegationControlError("INVALID_ARGUMENT", "--agent <id> is required");
      let result: unknown;
      if (command === "list") {
        result = await request("/v1/agent/memory/list", { agentId });
      } else if (command === "clear") {
        result = await request("/v1/agent/memory/clear", { agentId });
      } else if (command === "accept" || command === "forget") {
        result = await request(`/v1/agent/memory/${command}`, {
          agentId,
          entryId: text("--entry"),
        });
      } else {
        const entryText = await resolveCliTextInput(parsed.options, "--text", input.stdin);
        if (!entryText)
          throw new DelegationControlError(
            "INVALID_ARGUMENT",
            "memory save requires --text or --text-file",
          );
        const scope = text("--scope");
        if (scope !== undefined && scope !== "everywhere" && scope !== "project")
          throw new DelegationControlError(
            "INVALID_ARGUMENT",
            "--scope must be everywhere or project",
          );
        // The calling Thread is sent when the CLI can resolve it, so its write waits for the user.
        const caller = callerThreadId(environment);
        result = await request("/v1/agent/memory/save", {
          agentId,
          text: entryText,
          ...(scope ? { scope } : {}),
          ...(text("--cwd") ? { cwd: cwdOption(parsed) } : {}),
          ...(caller ? { callerThreadId: normalizeThreadId(caller) } : {}),
        });
      }
      writeJson(output, result);
      return 0;
    }
    if (group === "workflow" && command === "list") {
      rejectUnknown(parsed, []);
      if (parsed.positionals.length > 0)
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "workflow list accepts no positional arguments",
        );
      writeResult(
        "workflow list",
        await requestRuntime({
          environment,
          path: "/v1/workflow/list",
          body: {},
          ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        }),
      );
      return 0;
    }
    if (group === "workflow" && command === "run") {
      rejectUnknown(parsed, [
        "--template",
        "--spec-file",
        "--task",
        "--task-file",
        "--name",
        "--cwd",
        "--from-stage",
        "--parent-thread",
      ]);
      if (parsed.positionals.length > 0)
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "workflow run accepts options only, no positional arguments",
        );
      const templateId = value(parsed, "--template");
      const specFile = value(parsed, "--spec-file");
      if (!templateId && !specFile)
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "workflow run requires --template <id> or --spec-file <path>",
        );
      if (templateId && specFile)
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "--template and --spec-file are mutually exclusive",
        );
      const task = await resolveCliTextInput(parsed.options, "--task", input.stdin);
      if (!task?.trim())
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "workflow run requires --task <text> or --task-file <path|->",
        );
      let stages: unknown;
      let specName: string | undefined;
      if (specFile) {
        let rawSpec: string;
        try {
          rawSpec = await readFile(path.resolve(process.cwd(), specFile), "utf8");
        } catch (error) {
          throw new DelegationControlError(
            "INVALID_ARGUMENT",
            `Could not read workflow spec file '${specFile}': ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        try {
          const parsedSpec: unknown = JSON.parse(rawSpec);
          if (Array.isArray(parsedSpec)) {
            stages = parsedSpec;
          } else if (parsedSpec && typeof parsedSpec === "object") {
            const record = parsedSpec as Record<string, unknown>;
            stages = record.stages;
            if (typeof record.name === "string") specName = record.name;
          } else {
            throw new Error("Spec must be a JSON object with stages[] or a stages array");
          }
        } catch (error) {
          throw new DelegationControlError(
            "INVALID_ARGUMENT",
            `Workflow spec file '${specFile}' is invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      const fromStageRaw = value(parsed, "--from-stage");
      const fromStage =
        fromStageRaw === undefined
          ? undefined
          : /^[0-9]+$/u.test(fromStageRaw)
            ? positiveInteger(fromStageRaw, "--from-stage")
            : fromStageRaw;
      const parentThread = value(parsed, "--parent-thread") ?? callerThreadId(environment);
      const cwd = cwdOption(parsed) ?? process.cwd();
      const name = value(parsed, "--name") ?? specName;
      writeResult(
        "workflow run",
        await requestRuntime({
          environment,
          path: "/v1/workflow/run",
          body: {
            ...(templateId ? { templateId } : {}),
            ...(stages !== undefined ? { stages } : {}),
            ...(name ? { name } : {}),
            task,
            cwd,
            ...(fromStage !== undefined ? { fromStage } : {}),
            ...(parentThread ? { parentThreadId: normalizeNotifyTarget(parentThread) } : {}),
          },
          ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        }),
      );
      return 0;
    }
    if (group === "workflow" && command === "status") {
      rejectUnknown(parsed, []);
      const runId = parsed.positionals[0];
      if (!runId || parsed.positionals.length !== 1)
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          "workflow status requires one run identifier",
        );
      writeResult(
        "workflow status",
        await requestRuntime({
          environment,
          path: "/v1/workflow/status",
          body: { runId },
          ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        }),
      );
      return 0;
    }
    if (
      group === "workflow" &&
      (command === "approve" || command === "reject" || command === "retry" || command === "cancel")
    ) {
      const allowedOptions =
        command === "cancel"
          ? []
          : command === "approve"
            ? ["--feedback"]
            : ["--feedback", "--to-stage"];
      rejectUnknown(parsed, allowedOptions);
      const runId = parsed.positionals[0];
      if (!runId || parsed.positionals.length !== 1)
        throw new DelegationControlError(
          "INVALID_ARGUMENT",
          `workflow ${command} requires one run identifier`,
        );
      const feedback = value(parsed, "--feedback");
      const targetStageId = value(parsed, "--to-stage");
      writeResult(
        `workflow ${command}` as DelegationCliCommand,
        await requestRuntime({
          environment,
          path: "/v1/workflow/action",
          body: {
            runId,
            action: command,
            ...(feedback ? { feedback } : {}),
            ...(targetStageId ? { targetStageId } : {}),
          },
          ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        }),
      );
      return 0;
    }
    throw new DelegationControlError(
      "INVALID_ARGUMENT",
      "Unknown delegation command. Run 'codexplus delegate --help'.",
    );
  } catch (error) {
    const normalized =
      error instanceof DelegationControlError
        ? error
        : new DelegationControlError(
            "INTERNAL_ERROR",
            error instanceof Error ? error.message : String(error),
          );
    writeJson(diagnosticOutput, {
      error: {
        code: normalized.code,
        message: normalized.message,
        ...(normalized.details ? { details: normalized.details } : {}),
      },
    });
    return 1;
  }
}
