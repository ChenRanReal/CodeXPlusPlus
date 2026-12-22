import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { targetPath } from "@codexplus/harness-discovery";

const SNAPSHOT_CACHE_DIRECTORY = "cache";
const SNAPSHOT_FILE_NAME = "acc-product-config-v3.json";
const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;
/** Stable snapshot plus the per-process snapshots WorkBuddy 5.13 spills for each child. */
const SNAPSHOT_FILE_PATTERN = /^acc-product-config-v3(?:-[A-Za-z0-9._-]+)?\.json$/u;

export interface ProductSnapshotMetadata {
  isDirectory(): boolean;
  isFile(): boolean;
  isSymbolicLink(): boolean;
  mode: number;
  size: number;
  uid: number;
  mtimeMs?: number;
}

export interface ProductSnapshotDependencies {
  lstat?: (candidate: string) => ProductSnapshotMetadata;
  listDirectory?: (directory: string) => readonly string[];
  readFile?: (candidate: string) => string;
  getuid?: () => number | undefined;
}

export type ProductSnapshotProbe =
  { kind: "accepted"; file: string } | { kind: "rejected" } | { kind: "absent" };

interface Inspection {
  platform: NodeJS.Platform;
  inspect: (candidate: string) => ProductSnapshotMetadata;
  listDirectory: (directory: string) => readonly string[];
  readFile: (candidate: string) => string;
  uid: number | undefined;
}

interface SnapshotCandidate {
  file: string;
  models: number;
  mtime: number;
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** CLI Model IDs the Product allows the `cli` Agent to select, without their metadata. */
export function cliConfiguredModelIds(value: unknown): string[] {
  const agents = record(value).agents;
  if (!Array.isArray(agents)) return [];
  const cli = agents
    .map(record)
    .find((agent) => typeof agent.name === "string" && agent.name.trim() === "cli");
  if (!Array.isArray(cli?.models)) return [];
  const ids = new Set<string>();
  for (const id of cli.models) {
    if (typeof id === "string" && id.trim()) ids.add(id);
  }
  return [...ids];
}

function inspectionOf(
  platform: NodeJS.Platform,
  dependencies: ProductSnapshotDependencies,
): Inspection {
  return {
    platform,
    inspect: dependencies.lstat ?? lstatSync,
    listDirectory: dependencies.listDirectory ?? readdirSync,
    readFile: dependencies.readFile ?? ((candidate) => readFileSync(candidate, "utf8")),
    uid: (dependencies.getuid ?? (() => process.getuid?.()))(),
  };
}

function isPrivateDirectory(metadata: ProductSnapshotMetadata, inspection: Inspection): boolean {
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) return false;
  if (inspection.platform === "win32") return true;
  if ((metadata.mode & 0o022) !== 0) return false;
  return inspection.uid === undefined || metadata.uid === inspection.uid;
}

function isPrivateSnapshotFile(metadata: ProductSnapshotMetadata, inspection: Inspection): boolean {
  if (!metadata.isFile() || metadata.isSymbolicLink()) return false;
  if (metadata.size <= 0 || metadata.size > MAX_SNAPSHOT_BYTES) return false;
  if (inspection.platform === "win32") return true;
  if ((metadata.mode & 0o077) !== 0) return false;
  return inspection.uid === undefined || metadata.uid === inspection.uid;
}

/**
 * Probe the documented stable snapshot. Unlike the App-owned scan, a present but
 * untrusted snapshot is a hard stop: never substitute a different file for it.
 */
export function probeStableSnapshot(
  root: string,
  platform: NodeJS.Platform,
  dependencies: ProductSnapshotDependencies = {},
): ProductSnapshotProbe {
  const paths = targetPath(platform);
  const inspection = inspectionOf(platform, dependencies);
  const cache = paths.join(root, SNAPSHOT_CACHE_DIRECTORY);
  try {
    if (!isPrivateDirectory(inspection.inspect(root), inspection)) return { kind: "rejected" };
  } catch {
    return { kind: "absent" };
  }
  try {
    if (!isPrivateDirectory(inspection.inspect(cache), inspection)) return { kind: "rejected" };
  } catch {
    return { kind: "absent" };
  }
  const file = paths.join(cache, SNAPSHOT_FILE_NAME);
  let metadata: ProductSnapshotMetadata;
  try {
    metadata = inspection.inspect(file);
  } catch {
    return { kind: "absent" };
  }
  if (!isPrivateSnapshotFile(metadata, inspection)) return { kind: "rejected" };
  return { kind: "accepted", file };
}

function snapshotCandidates(
  root: string,
  paths: ReturnType<typeof targetPath>,
  inspection: Inspection,
) {
  const cache = paths.join(root, SNAPSHOT_CACHE_DIRECTORY);
  let names: readonly string[];
  try {
    if (!isPrivateDirectory(inspection.inspect(root), inspection)) return [];
    if (!isPrivateDirectory(inspection.inspect(cache), inspection)) return [];
    names = inspection.listDirectory(cache);
  } catch {
    return [];
  }
  const candidates: SnapshotCandidate[] = [];
  for (const name of names) {
    if (!SNAPSHOT_FILE_PATTERN.test(name)) continue;
    const file = paths.join(cache, name);
    try {
      const metadata = inspection.inspect(file);
      if (!isPrivateSnapshotFile(metadata, inspection)) continue;
      const models = cliConfiguredModelIds(JSON.parse(inspection.readFile(file))).length;
      if (models === 0) continue;
      candidates.push({ file, models, mtime: metadata.mtimeMs ?? 0 });
    } catch {
      continue;
    }
  }
  return candidates;
}

/**
 * Find the snapshot the App resolved for its account: WorkBuddy keeps the widest
 * selectable CLI catalog when it spills both its own and the built-in fallback.
 * Only the App's own cache directory is read; per-conversation spills are ignored.
 */
export function findAppSnapshot(
  roots: readonly string[],
  platform: NodeJS.Platform,
  dependencies: ProductSnapshotDependencies = {},
): string | undefined {
  const paths = targetPath(platform);
  const inspection = inspectionOf(platform, dependencies);
  for (const root of roots) {
    const candidates = snapshotCandidates(root, paths, inspection);
    candidates.sort(
      (left, right) =>
        right.models - left.models ||
        right.mtime - left.mtime ||
        left.file.localeCompare(right.file),
    );
    if (candidates[0]) return candidates[0].file;
  }
  return;
}
