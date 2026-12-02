import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const KEYS = ["ANTHROPIC_BASE_URL", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"] as const;

type EnvKey = (typeof KEYS)[number];

interface SettingsBackup {
  formatVersion: 1;
  existed: boolean;
  env: Record<EnvKey, string | null>;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

async function readSettings(
  file: string,
): Promise<{ existed: boolean; document: Record<string, unknown> }> {
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { existed: false, document: {} };
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new Error("Claude Code 的 settings.json 无法解析，没有改写配置");
  }
  const document = asRecord(parsed);
  if (!document) throw new Error("Claude Code 的 settings.json 无法解析，没有改写配置");
  return { existed: true, document };
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  try {
    await rename(temporary, file);
  } catch {
    await rm(file, { force: true });
    await rename(temporary, file);
  }
}

function snapshot(document: Record<string, unknown>): Record<EnvKey, string | null> {
  const env = asRecord(document.env) ?? {};
  return {
    ANTHROPIC_BASE_URL: stringOrNull(env.ANTHROPIC_BASE_URL),
    ANTHROPIC_API_KEY: stringOrNull(env.ANTHROPIC_API_KEY),
    ANTHROPIC_AUTH_TOKEN: stringOrNull(env.ANTHROPIC_AUTH_TOKEN),
  };
}

/**
 * Rewrite only the Anthropic endpoint and keys in `~/.claude/settings.json`.
 * The first write keeps the previous values so a later `null` can put them back.
 */
export async function applyClaudeModelSourceEnv(
  env: Readonly<Record<string, string>> | null,
  backupFile: string,
  configDirectory: string,
): Promise<void> {
  const settingsPath = path.join(configDirectory, "settings.json");
  if (env === null) {
    await restore(settingsPath, backupFile);
    return;
  }
  const current = await readSettings(settingsPath);
  let backup: string | undefined;
  try {
    backup = await readFile(backupFile, "utf8");
  } catch {
    backup = undefined;
  }
  if (backup === undefined) {
    await writeJson(backupFile, {
      formatVersion: 1,
      existed: current.existed,
      env: snapshot(current.document),
    } satisfies SettingsBackup);
  }
  const nextEnv = { ...(asRecord(current.document.env) ?? {}) };
  for (const key of KEYS) {
    const value = env[key];
    if (value) nextEnv[key] = value;
  }
  current.document.env = nextEnv;
  await writeJson(settingsPath, current.document);
}

async function restore(settingsPath: string, backupFile: string): Promise<void> {
  let raw: string;
  try {
    raw = await readFile(backupFile, "utf8");
  } catch {
    return;
  }
  const backup = JSON.parse(raw) as SettingsBackup;
  if (backup.formatVersion !== 1) return;
  const current = await readSettings(settingsPath);
  const nextEnv = { ...(asRecord(current.document.env) ?? {}) };
  for (const key of KEYS) {
    const previous = backup.env?.[key];
    if (typeof previous === "string") nextEnv[key] = previous;
    else delete nextEnv[key];
  }
  if (Object.keys(nextEnv).length > 0) current.document.env = nextEnv;
  else delete current.document.env;
  if (!backup.existed && Object.keys(current.document).length === 0) {
    await rm(settingsPath, { force: true });
  } else {
    await writeJson(settingsPath, current.document);
  }
  await rm(backupFile, { force: true });
}
