/**
 * Version and local compile time embedded in the interface bundles.
 *
 * The renderer build writes the stamp. The Web UI build reuses it when it is
 * still from this compile, so the sidebar and the settings pages show one time.
 * A Web watch process keeps that time; hot reload does not mint a new one.
 */
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

/** How long a non-watch Web build may reuse the renderer stamp from the same compile. */
const REUSE_MS = 2 * 60 * 60 * 1000;

/**
 * @param {string} root repository root that contains the codexhost package.json
 */
export function readRepositoryVersion(root) {
  const path = resolve(root, "package.json");
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  if (manifest?.name !== "codexhost" || typeof manifest.version !== "string") {
    throw new Error(`cannot read CodeX++ version from ${path}`);
  }
  const version = manifest.version.trim().replace(/^v(?=\d)/u, "");
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(version)) {
    throw new Error(`package.json version is invalid: ${manifest.version}`);
  }
  return version;
}

/** Local time of the machine that compiled the bundle, `YYYY-MM-DD HH:mm:ss`. */
export function formatBuiltAt(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * Visible label shared by the sidebar, document title, and settings pages.
 * @param {{ version?: string, builtAt?: string }} stamp
 */
export function formatProductBuildLabel(stamp) {
  const version = String(stamp.version ?? "")
    .trim()
    .replace(/^v(?=\d)/u, "");
  const builtAt = String(stamp.builtAt ?? "").trim();
  return [version ? `v${version}` : "", builtAt].filter((part) => part.length > 0).join(" · ");
}

function stampPath(root) {
  return resolve(root, ".dsh-build/product-build-stamp.json");
}

/**
 * @param {string} root
 * @param {Date} [date]
 */
export function writeProductBuildStamp(root, date = new Date()) {
  const stamp = { version: readRepositoryVersion(root), builtAt: formatBuiltAt(date) };
  const path = stampPath(root);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(stamp)}\n`);
  return stamp;
}

function readStampFile(root) {
  const path = stampPath(root);
  const stat = statSync(path);
  const parsed = JSON.parse(readFileSync(path, "utf8"));
  if (typeof parsed?.version !== "string" || typeof parsed?.builtAt !== "string") return null;
  const version = parsed.version.trim();
  const builtAt = parsed.builtAt.trim();
  if (!version || !builtAt) return null;
  return { stamp: { version, builtAt }, mtimeMs: stat.mtimeMs };
}

/**
 * Read the stamp file, or write one.
 * `refresh` always records the current time.
 * A finite `maxAgeMs` reuses a file from this compile; `Infinity` reuses any valid file.
 * @param {string} root
 * @param {{ refresh?: boolean, maxAgeMs?: number }} [options]
 */
export function readProductBuildStamp(root, options = {}) {
  const refresh = options.refresh === true;
  const maxAgeMs = options.maxAgeMs ?? REUSE_MS;
  if (!refresh) {
    try {
      const existing = readStampFile(root);
      if (existing && (maxAgeMs === Infinity || Date.now() - existing.mtimeMs <= maxAgeMs)) {
        return existing.stamp;
      }
    } catch {
      // Missing or unreadable: write a new stamp below.
    }
  }
  return writeProductBuildStamp(root);
}
