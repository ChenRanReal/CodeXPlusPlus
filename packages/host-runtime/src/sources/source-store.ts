import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { replaceFile } from "../atomic-replace.js";
import type { GithubSourceSettings } from "./github-source.js";

const FILE_VERSION = 1;

export type SourceSettings = GithubSourceSettings;

export interface SourceImportRecord {
  key: string;
  provider: "github";
  repo: string;
  number: number;
  title: string;
  url: string;
  importedAt: string;
  /** Review Thread that picked the issue up. */
  threadId?: string;
  status: "reviewing" | "reviewed" | "failed" | "stopped";
  error?: string;
  /** Highest GitHub comment id already injected into the review Thread. */
  lastCommentId?: number;
  /** Why reconcile stopped the review (closed / reassigned). */
  stopReason?: string;
  stoppedAt?: string;
}

interface SourcesFile {
  version: 1;
  sources: SourceSettings[];
  imported: SourceImportRecord[];
}

/**
 * Source settings and import history.
 *
 * The file holds access tokens, so it is written owner-only (0600) and never echoes a token
 * outside this module: listings return settings as stored and callers must not print them.
 */
export class SourceStore {
  readonly #file: string;
  readonly #ready: Promise<SourcesFile>;
  #queued: Promise<unknown> = Promise.resolve();

  constructor(file: string) {
    this.#file = file;
    this.#ready = this.#load();
  }

  async listSources(): Promise<SourceSettings[]> {
    return [...(await this.#ready).sources];
  }

  async addSource(settings: SourceSettings): Promise<void> {
    const file = await this.#ready;
    const existing = file.sources.findIndex((source) => source.id === settings.id);
    if (existing >= 0) file.sources[existing] = settings;
    else file.sources.push(settings);
    await this.#persist();
  }

  async removeSource(id: string): Promise<boolean> {
    const file = await this.#ready;
    const before = file.sources.length;
    file.sources = file.sources.filter((source) => source.id !== id);
    if (file.sources.length === before) return false;
    await this.#persist();
    return true;
  }

  async hasImported(key: string): Promise<boolean> {
    return (await this.#ready).imported.some((record) => record.key === key);
  }

  async listImported(): Promise<SourceImportRecord[]> {
    return [...(await this.#ready).imported];
  }

  async markReviewed(key: string): Promise<boolean> {
    const file = await this.#ready;
    const record = file.imported.find((entry) => entry.key === key);
    if (!record || record.status === "reviewed") return false;
    record.status = "reviewed";
    await this.#persist();
    return true;
  }

  async markStopped(key: string, reason: string, at: string): Promise<boolean> {
    const file = await this.#ready;
    const record = file.imported.find((entry) => entry.key === key);
    if (!record || record.status === "stopped" || record.status === "reviewed") return false;
    record.status = "stopped";
    record.stopReason = reason;
    record.stoppedAt = at;
    await this.#persist();
    return true;
  }

  async markCommentCursor(key: string, lastCommentId: number): Promise<void> {
    const file = await this.#ready;
    const record = file.imported.find((entry) => entry.key === key);
    if (!record) return;
    record.lastCommentId = lastCommentId;
    await this.#persist();
  }

  async findImported(key: string): Promise<SourceImportRecord | undefined> {
    return (await this.#ready).imported.find((entry) => entry.key === key);
  }

  async recordImport(record: SourceImportRecord): Promise<void> {
    const file = await this.#ready;
    const existing = file.imported.findIndex((entry) => entry.key === record.key);
    if (existing >= 0) file.imported[existing] = record;
    else file.imported.push(record);
    await this.#persist();
  }

  #persist(): Promise<void> {
    const run = this.#queued.then(async () => {
      const file = await this.#ready;
      await mkdir(path.dirname(this.#file), { recursive: true, mode: 0o700 });
      const temporary = `${this.#file}.${String(process.pid)}.tmp`;
      await writeFile(temporary, JSON.stringify(file, null, 2), { encoding: "utf8", mode: 0o600 });
      await replaceFile(temporary, this.#file);
    });
    this.#queued = run.catch(() => undefined);
    return run;
  }

  async #load(): Promise<SourcesFile> {
    let raw: string;
    try {
      raw = await readFile(this.#file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return { version: FILE_VERSION, sources: [], imported: [] };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { version: FILE_VERSION, sources: [], imported: [] };
    }
    if (!parsed || typeof parsed !== "object") {
      return { version: FILE_VERSION, sources: [], imported: [] };
    }
    const file = parsed as Partial<SourcesFile>;
    return {
      version: FILE_VERSION,
      sources: Array.isArray(file.sources)
        ? file.sources.filter(
            (source): source is SourceSettings =>
              Boolean(source) &&
              typeof source === "object" &&
              typeof source.id === "string" &&
              source.provider === "github" &&
              typeof source.repo === "string" &&
              typeof source.token === "string",
          )
        : [],
      imported: Array.isArray(file.imported)
        ? file.imported.filter(
            (record): record is SourceImportRecord =>
              Boolean(record) &&
              typeof record === "object" &&
              typeof record.key === "string" &&
              typeof record.number === "number" &&
              typeof record.importedAt === "string",
          )
        : [],
    };
  }
}
