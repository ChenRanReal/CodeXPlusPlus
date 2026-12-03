import { execFile } from "node:child_process";
import { createInterface } from "node:readline";

import { commandInvocation } from "@codexhost/harness-discovery";
import type { HarnessAccountSnapshot } from "@codexhost/shared-contracts";

import { TRAE_CREDIT_DETAILS_URL } from "./account-entitlements.js";

const PERSONAL_LIMIT_ID = "trae_personal";
const ACCOUNT_PROBE_TIMEOUT_MS = 9_000;

/** Read JSON object fields without assuming the app-server's response version. */
function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Accept only the native personal bucket and a finite, explicit point balance. */
function projectCreditBalance(value: unknown): HarnessAccountSnapshot["creditBalance"] {
  const result = record(value);
  const primary = record(result?.rateLimits);
  const bucket =
    record(record(result?.rateLimitsByLimitId)?.[PERSONAL_LIMIT_ID]) ??
    (primary?.limitId === PERSONAL_LIMIT_ID ? primary : undefined);
  const credits = record(bucket?.credits);
  const balance = credits?.balance;
  if (
    credits?.unlimited !== false ||
    typeof balance !== "string" ||
    !/^\d+(?:\.\d+)?$/u.test(balance)
  ) {
    return undefined;
  }
  const amount = Number(balance);
  return Number.isFinite(amount)
    ? { amount, expiryDetailsUrl: TRAE_CREDIT_DETAILS_URL }
    : undefined;
}

/** Query the native CLI over stdio and close it after the balance response or timeout. */
export function readTraeCreditBalance(
  command: string,
  environment: NodeJS.ProcessEnv,
  signal: AbortSignal,
): Promise<HarnessAccountSnapshot["creditBalance"]> {
  const invocation = commandInvocation(
    command,
    ["app-server", "--listen", "stdio://"],
    environment,
  );
  return new Promise((resolve) => {
    let balance: HarnessAccountSnapshot["creditBalance"];
    const child = execFile(
      invocation.command,
      invocation.arguments,
      {
        env: environment,
        signal,
        timeout: ACCOUNT_PROBE_TIMEOUT_MS,
        windowsHide: true,
        windowsVerbatimArguments: invocation.windowsVerbatimArguments,
      },
      (error) => resolve(error ? undefined : balance),
    );
    const { stdin, stdout } = child;
    if (!stdin || !stdout) return;
    const output = createInterface({ input: stdout });
    let requestId = 1;

    /** Write a message to the native app-server control stream. */
    function send(message: Record<string, unknown>): void {
      stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    }

    stdin.on("error", () => output.close());
    output.on("line", (line) => {
      let reply: Record<string, unknown> | undefined;
      try {
        reply = record(JSON.parse(line));
      } catch {
        return;
      }
      if (!reply || reply.id !== requestId || (!("result" in reply) && !("error" in reply))) return;
      if (requestId === 1 && record(reply.result)) {
        requestId = 2;
        send({ method: "initialized" });
        send({ id: requestId, method: "account/rateLimits/read" });
        return;
      }
      if (requestId === 2) balance = projectCreditBalance(reply.result);
      output.close();
      stdin.end();
    });

    send({
      id: requestId,
      method: "initialize",
      params: { clientInfo: { name: "codexhost", version: "0.1.0" } },
    });
  });
}
