import { readFile } from "node:fs/promises";
import path from "node:path";

export interface TraePersonalSession {
  readonly accessToken: string;
  readonly userId?: string;
  readonly device?: { readonly deviceId: string; readonly machineId: string };
}

function nativeDeviceId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z\d-]{8,128}$/iu.test(value);
}

/** Read the native TRAE CN personal session without changing its login. */
export async function readTraePersonalSession(
  home: string,
): Promise<TraePersonalSession | undefined> {
  try {
    const { trae } = JSON.parse(await readFile(path.join(home, "cli", "auth.json"), "utf8"));
    const token = trae?.access_token;
    if (
      trae?.region === "CN" &&
      trae.credential_kind === "cloud_ide_jwt" &&
      trae.login_method === "trae_personal_browser" &&
      typeof token === "string" &&
      /^[\w.-]+$/u.test(token)
    ) {
      const userId = typeof trae.user_id === "string" ? trae.user_id.trim() : "";
      const deviceId: unknown = trae.personal_device?.device_id;
      const machineId: unknown = trae.personal_device?.machine_id;
      const device =
        nativeDeviceId(deviceId) && nativeDeviceId(machineId) ? { deviceId, machineId } : undefined;
      return { accessToken: token, ...(userId ? { userId } : {}), ...(device ? { device } : {}) };
    }
  } catch {
    return undefined;
  }
  return undefined;
}
