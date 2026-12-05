import dns from "node:dns/promises";
import https from "node:https";
import net from "node:net";
import { Readable } from "node:stream";
import tls from "node:tls";

const STICKY_TTL_MS = 5 * 60 * 1000;
const RACE_TIMEOUT_MS = 5_000;
const RACE_BATCH_SIZE = 6;
const HEADER_TIMEOUT_MS = 25_000;
const STREAM_IDLE_TIMEOUT_MS = 90_000;

export interface ResilientFetch {
  readonly fetch: typeof fetch;
  close(): void;
}

interface StickyEntry {
  readonly ip: string;
  readonly expiresAt: number;
}

/**
 * HTTPS fetch implementation that avoids IPv6 blackholes and stalled CDN edges by
 * racing IPv4 TLS handshakes, pinning the fastest healthy edge with keep-alive,
 * and failing over immediately if that edge drops.
 */
export function createResilientFetch(): ResilientFetch {
  const sticky = new Map<string, StickyEntry>();
  const agents = new Map<string, https.Agent>();
  const races = new Map<string, Promise<string | undefined>>();

  const agentFor = (key: string, ip: string): https.Agent => {
    const agentKey = `${key}|${ip}`;
    const existing = agents.get(agentKey);
    if (existing) return existing;
    const agent = new https.Agent({
      keepAlive: true,
      keepAliveMsecs: 15_000,
      maxSockets: 16,
      lookup: (_hostname, options, callback) => {
        if (options && typeof options === "object" && "all" in options && options.all) {
          callback(null, [{ address: ip, family: 4 }]);
          return;
        }
        callback(null, ip, 4);
      },
    });
    agents.set(agentKey, agent);
    return agent;
  };

  const evict = (key: string, ip: string): void => {
    if (sticky.get(key)?.ip === ip) sticky.delete(key);
    const agentKey = `${key}|${ip}`;
    const agent = agents.get(agentKey);
    if (agent) {
      agents.delete(agentKey);
      agent.destroy();
    }
  };

  const pickIp = async (
    hostname: string,
    port: number,
    signal?: AbortSignal | null,
  ): Promise<string | undefined> => {
    const key = `${hostname}:${port}`;
    const cached = sticky.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.ip;
    let race = races.get(key);
    if (!race) {
      race = resolveFastestIpv4(hostname, port)
        .then((ip) => {
          if (ip) sticky.set(key, { ip, expiresAt: Date.now() + STICKY_TTL_MS });
          return ip;
        })
        .finally(() => {
          races.delete(key);
        });
      races.set(key, race);
    }
    if (!signal) return race;
    if (signal.aborted) throw abortError(signal);
    return new Promise<string | undefined>((resolve, reject) => {
      const onAbort = (): void => reject(abortError(signal));
      signal.addEventListener("abort", onAbort, { once: true });
      race.then(
        (ip) => {
          signal.removeEventListener("abort", onAbort);
          resolve(ip);
        },
        (error: unknown) => {
          signal.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
    });
  };

  const resilientFetch: typeof fetch = async (input, init) => {
    const rawUrl =
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(rawUrl);
    if (url.protocol !== "https:" || net.isIP(url.hostname) !== 0) {
      return globalThis.fetch(input, init);
    }
    const port = url.port ? Number(url.port) : 443;
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    if (signal?.aborted) throw abortError(signal);
    const ip = await pickIp(url.hostname, port, signal);
    if (!ip) return globalThis.fetch(input, init);

    const key = `${url.hostname}:${port}`;
    const agent = agentFor(key, ip);
    const headers = normalizeHeaders(input, init);
    const body = await encodeBody(input, init);
    if (body !== undefined && !hasHeader(headers, "content-length")) {
      headers["content-length"] = String(body.byteLength);
    }
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");

    return new Promise<Response>((resolve, reject) => {
      let settled = false;
      let headerTimer: ReturnType<typeof setTimeout> | undefined;
      const req = https.request(
        {
          hostname: url.hostname,
          port,
          path: `${url.pathname}${url.search}`,
          method,
          headers,
          agent,
        },
        (res) => {
          if (headerTimer) clearTimeout(headerTimer);
          headerTimer = undefined;
          res.setTimeout(STREAM_IDLE_TIMEOUT_MS, () => {
            res.destroy(new Error("Upstream response stream timed out"));
          });
          if (signal) {
            const onAbort = (): void => {
              const err = abortError(signal);
              req.destroy(err);
              res.destroy(err);
            };
            if (signal.aborted) {
              onAbort();
              return;
            }
            signal.addEventListener("abort", onAbort, { once: true });
            res.once("close", () => signal.removeEventListener("abort", onAbort));
          }
          const responseHeaders = new Headers();
          for (let i = 0; i < res.rawHeaders.length; i += 2) {
            const name = res.rawHeaders[i];
            const value = res.rawHeaders[i + 1];
            if (name && value !== undefined) responseHeaders.append(name, value);
          }
          const status = res.statusCode ?? 502;
          const emptyBodyStatus = status === 204 || status === 205 || status === 304;
          const stream = emptyBodyStatus
            ? null
            : (Readable.toWeb(res) as ReadableStream<Uint8Array>);
          if (emptyBodyStatus) res.resume();
          settled = true;
          resolve(
            new Response(stream, {
              status,
              statusText: res.statusMessage ?? "",
              headers: responseHeaders,
            }),
          );
        },
      );

      const fail = (error: Error): void => {
        if (headerTimer) clearTimeout(headerTimer);
        headerTimer = undefined;
        if (!settled && !signal?.aborted && !req.reusedSocket) {
          evict(key, ip);
        }
        if (settled) return;
        settled = true;
        reject(error);
      };

      headerTimer = setTimeout(() => {
        const error = new Error(`Upstream connect/header timeout (${url.hostname})`);
        req.destroy(error);
        fail(error);
      }, HEADER_TIMEOUT_MS);

      if (signal) {
        const onAbort = (): void => {
          const err = abortError(signal);
          req.destroy(err);
          fail(err);
        };
        signal.addEventListener("abort", onAbort, { once: true });
        req.once("response", () => signal.removeEventListener("abort", onAbort));
        req.once("error", () => signal.removeEventListener("abort", onAbort));
      }

      req.on("error", (error) => fail(error));
      if (body !== undefined) req.end(body);
      else req.end();
    });
  };

  return {
    fetch: resilientFetch,
    close(): void {
      sticky.clear();
      races.clear();
      for (const agent of agents.values()) agent.destroy();
      agents.clear();
    },
  };
}

async function resolveFastestIpv4(hostname: string, port: number): Promise<string | undefined> {
  const [resolved, lookedUp] = await Promise.allSettled([
    dns.resolve4(hostname),
    dns.lookup(hostname, { all: true, family: 4 }).then((entries) => entries.map((e) => e.address)),
  ]);
  const candidates = [
    ...new Set([
      ...(resolved.status === "fulfilled" ? resolved.value : []),
      ...(lookedUp.status === "fulfilled" ? lookedUp.value : []),
    ]),
  ].filter((ip) => net.isIPv4(ip));
  if (candidates.length === 0) return undefined;
  for (let offset = 0; offset < candidates.length; offset += RACE_BATCH_SIZE) {
    const batch = candidates.slice(offset, offset + RACE_BATCH_SIZE);
    const winner = await raceTlsBatch(hostname, port, batch, RACE_TIMEOUT_MS);
    if (winner) return winner;
  }
  return candidates[0];
}

function raceTlsBatch(
  hostname: string,
  port: number,
  ips: readonly string[],
  timeoutMs: number,
): Promise<string | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    let remaining = ips.length;
    const sockets: tls.TLSSocket[] = [];
    const finish = (winner: string | undefined): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const socket of sockets) socket.destroy();
      resolve(winner);
    };
    const timer = setTimeout(() => finish(undefined), timeoutMs);
    for (const ip of ips) {
      const socket = tls.connect({ host: ip, port, servername: hostname });
      sockets.push(socket);
      socket.once("secureConnect", () => finish(ip));
      socket.once("error", () => {
        socket.destroy();
        remaining -= 1;
        if (remaining === 0) finish(undefined);
      });
    }
  });
}

function normalizeHeaders(
  input: Parameters<typeof fetch>[0],
  init?: RequestInit,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (input instanceof Request) {
    input.headers.forEach((value, key) => {
      out[key] = value;
    });
  }
  if (!init?.headers) return out;
  if (init.headers instanceof Headers) {
    init.headers.forEach((value, key) => {
      out[key] = value;
    });
  } else if (Array.isArray(init.headers)) {
    for (const [key, value] of init.headers) out[key] = value;
  } else {
    for (const [key, value] of Object.entries(init.headers)) {
      if (value !== undefined) out[key] = value;
    }
  }
  return out;
}

function hasHeader(headers: Record<string, string>, name: string): boolean {
  const lower = name.toLowerCase();
  return Object.keys(headers).some((key) => key.toLowerCase() === lower);
}

async function encodeBody(
  input: Parameters<typeof fetch>[0],
  init?: RequestInit,
): Promise<Buffer | undefined> {
  const body = init?.body;
  if (body === undefined || body === null) {
    if (input instanceof Request && input.body) {
      return Buffer.from(await input.arrayBuffer());
    }
    return undefined;
  }
  if (typeof body === "string") return Buffer.from(body, "utf8");
  if (body instanceof Uint8Array) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (body instanceof URLSearchParams) return Buffer.from(body.toString(), "utf8");
  return Buffer.from(String(body), "utf8");
}

function abortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) return reason;
  const error = new Error(
    typeof reason === "string" && reason ? reason : "The operation was aborted",
  );
  error.name = "AbortError";
  return error;
}
