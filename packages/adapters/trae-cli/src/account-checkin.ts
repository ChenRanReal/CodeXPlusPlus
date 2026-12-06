import { readFile } from "node:fs/promises";
import { homedir, platform } from "node:os";
import path from "node:path";

import type { DailyCheckinAttempt } from "@codexhost/harness-adapter/daily-checkin";

import { readTraePersonalSession, type TraePersonalSession } from "./account-auth.js";

const CHECKIN_URL = "https://api.trae.cn/trae/api/v2/ug/checkin_credits";
const REQUEST_TIMEOUT_MS = 4_000;

/** The claim API accepts only the device id registered by the Trae CN client. */
export function registeredTraeCheckinDeviceId(storage: unknown): string | undefined {
  if (!storage || typeof storage !== "object" || Array.isArray(storage)) return undefined;
  const ids = new Set<string>();
  for (const key of Object.keys(storage)) {
    const match = /^iCubeAuthInfo:\/\/icube-dc:(\d{8,32})$/u.exec(key);
    if (match?.[1]) ids.add(match[1]);
  }
  return ids.size === 1 ? [...ids][0] : undefined;
}

function traeCnClientStoragePath(): string {
  const home = homedir();
  const root =
    platform() === "win32"
      ? path.join(process.env.APPDATA || path.join(home, "AppData", "Roaming"), "Trae CN")
      : platform() === "darwin"
        ? path.join(home, "Library", "Application Support", "Trae CN")
        : path.join(home, ".config", "Trae CN");
  return path.join(root, "User", "globalStorage", "storage.json");
}

async function readRegisteredTraeCheckinDeviceId(): Promise<string | undefined> {
  try {
    return registeredTraeCheckinDeviceId(
      JSON.parse(await readFile(traeCnClientStoragePath(), "utf8")),
    );
  } catch {
    return undefined;
  }
}

/** Prefer the client-registered device id; keep the CLI machine id. */
async function sessionForCheckin(
  session: TraePersonalSession,
  registeredDeviceId: () => Promise<string | undefined>,
): Promise<TraePersonalSession> {
  const deviceId = await registeredDeviceId();
  if (!deviceId || !session.device || session.device.deviceId === deviceId) return session;
  return { ...session, device: { deviceId, machineId: session.device.machineId } };
}

interface ActivityReply {
  http: number;
  data?: Record<string, unknown>;
  retryAfter: string | null;
}

/** Request the TRAE CN activity using the existing session. */
async function activity(
  action: "status" | "claim",
  session: TraePersonalSession,
  signal: AbortSignal,
  fetcher: typeof fetch,
): Promise<ActivityReply | undefined> {
  try {
    const response = await fetcher(`${CHECKIN_URL}/${action}`, {
      method: "POST",
      headers: {
        authorization: `Cloud-IDE-JWT ${session.accessToken}`,
        "content-type": "application/json",
        ...(session.device
          ? { "x-device-id": session.device.deviceId, "x-machine-id": session.device.machineId }
          : {}),
      },
      body: "{}",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    });
    const body: unknown = response.ok ? await response.json() : undefined;
    const retryAfter = response.headers.get("retry-after");
    return body && typeof body === "object" && !Array.isArray(body)
      ? { http: response.status, data: body as Record<string, unknown>, retryAfter }
      : { http: response.status, retryAfter };
  } catch {
    return undefined;
  }
}

/** Keep a short provider sentence; drop anything that could carry a credential. */
function providerDetail(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return /^[\p{L}\p{N}，。！？、]{1,40}$/u.test(text) ? text : undefined;
}

/** Honor the provider's explicit request to try later. */
function busyResult(reply: ActivityReply | undefined): DailyCheckinAttempt | undefined {
  if (!reply || (reply.http !== 429 && reply.data?.code !== 9074)) return undefined;
  const detail = providerDetail(reply.data?.message);
  return {
    status: "busy",
    ...(reply.retryAfter ? { retryAfter: reply.retryAfter } : {}),
    ...(detail ? { detail } : {}),
  };
}

/** Confirm a completed native check-in without issuing a reward claim. */
export async function traeAccountCheckedIn(
  home: string,
  userId: string,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
  registeredDeviceId: () => Promise<string | undefined> = readRegisteredTraeCheckinDeviceId,
): Promise<boolean> {
  const stored = await readTraePersonalSession(home);
  if (stored?.userId !== userId || signal.aborted) return false;
  const session = await sessionForCheckin(stored, registeredDeviceId);
  const status = (await activity("status", session, signal, fetcher))?.data;
  return status?.code === 0 && status.checked_in === true;
}

/** Claim once after an explicit eligible status, then verify the result with a read. */
export async function checkinTraeAccount(
  home: string,
  signal: AbortSignal,
  mayClaim: (userId: string) => boolean,
  fetcher: typeof fetch = fetch,
  registeredDeviceId: () => Promise<string | undefined> = readRegisteredTraeCheckinDeviceId,
): Promise<DailyCheckinAttempt> {
  const stored = await readTraePersonalSession(home);
  if (!stored?.userId || signal.aborted) return { status: "unavailable" };
  const session = await sessionForCheckin(stored, registeredDeviceId);
  const { accessToken: token, userId, device } = stored;

  const statusReply = await activity("status", session, signal, fetcher);
  const before = statusReply?.data;
  if (before?.code !== 0 || typeof before.checked_in !== "boolean") {
    return busyResult(statusReply) ?? { status: "unavailable" };
  }
  if (before.checked_in) return { status: "alreadySigned" };
  if (before.enable === false) return { status: "ineligible" };
  const current = await readTraePersonalSession(home);
  if (
    before.enable !== true ||
    current?.accessToken !== token ||
    current.userId !== userId ||
    !device ||
    current.device?.deviceId !== device.deviceId ||
    current.device?.machineId !== device.machineId ||
    signal.aborted ||
    !mayClaim(userId)
  ) {
    return { status: "unavailable" };
  }

  const claim = await activity("claim", session, signal, fetcher);
  const after = (await activity("status", session, signal, fetcher))?.data;
  if (after?.code !== 0 || after.checked_in !== true) {
    const busy = busyResult(claim);
    if (busy) return busy;
    if (
      claim &&
      ((claim.http >= 400 && claim.http < 500) ||
        (typeof claim.data?.code === "number" && claim.data.code !== 0))
    ) {
      return { status: "rejected" };
    }
    return { status: "unconfirmed" };
  }
  if (claim?.data?.code !== 0) return { status: "alreadySigned" };

  const credits = [claim.data.credits, claim.data.extra_credits].find(
    (amount): amount is number =>
      typeof amount === "number" && Number.isFinite(amount) && amount > 0,
  );
  return { status: "claimed", ...(credits !== undefined ? { credits } : {}) };
}
