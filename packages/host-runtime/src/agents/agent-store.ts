import { readFile } from "node:fs/promises";

import { writeJsonAtomically } from "../delegation-workflow-store.js";
import type { MemoryEntry, MemoryOrigin, MemoryStatus } from "./agent-memory.js";

const FILE_VERSION = 1;

/**
 * A named agent: a reusable delegation preset with its own instructions and memory.
 *
 * The Host owns it rather than a Harness, so the same agent can run on any Harness and its memory
 * survives the CLI it ran in.
 */
/** How the agent is allowed to work when a Thread starts as this profile. */
export type AgentRole = "worker" | "coordinator";

export interface AgentProfile {
  id: string;
  name: string;
  description: string;
  /** Prepended to every task this agent is given. */
  instructions: string;
  harnessId: string;
  model?: string;
  thinkingOptionId?: string;
  /** Catalog permission mode the agent works in; the Runtime still validates it. */
  permissionModeId?: string;
  /** Workspace the agent works in; without it the caller decides. */
  cwd?: string;
  /**
   * `coordinator` only hands work out and reviews results; `worker` (default) does the work.
   * Permission prompts still always reach the user either way.
   */
  role: AgentRole;
  /** Off keeps the entries: the agent starts without them and cannot write. */
  memoryEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Which agent a Thread was started as, so a Thread writes only its own agent's memory. */
export interface AgentThreadBinding {
  threadId: string;
  agentId: string;
  at: string;
}

/** Newest bindings kept; an older Thread is long finished and chooses its agent again at start. */
const MAX_THREAD_BINDINGS = 200;

interface AgentsFile {
  version: 1;
  agents: AgentProfile[];
  memories: MemoryEntry[];
  threads: AgentThreadBinding[];
}

function isProfile(value: unknown): value is AgentProfile {
  if (!value || typeof value !== "object") return false;
  const profile = value as Partial<AgentProfile> & { role?: unknown };
  if (
    typeof profile.id !== "string" ||
    typeof profile.name !== "string" ||
    typeof profile.harnessId !== "string" ||
    typeof profile.instructions !== "string" ||
    typeof profile.memoryEnabled !== "boolean"
  ) {
    return false;
  }
  // Older files omit role; treat them as workers so listing keeps working.
  if (profile.role === undefined) {
    (profile as AgentProfile).role = "worker";
    return true;
  }
  return profile.role === "worker" || profile.role === "coordinator";
}

function isMemory(value: unknown): value is MemoryEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<MemoryEntry>;
  return (
    typeof entry.id === "string" &&
    typeof entry.agentId === "string" &&
    (entry.project === null || typeof entry.project === "string") &&
    typeof entry.text === "string" &&
    (entry.origin === "user" || entry.origin === "agent") &&
    (entry.status === "active" || entry.status === "pending")
  );
}

function isBinding(value: unknown): value is AgentThreadBinding {
  if (!value || typeof value !== "object") return false;
  const binding = value as Partial<AgentThreadBinding>;
  return typeof binding.threadId === "string" && typeof binding.agentId === "string";
}

/**
 * Named agents and their memory.
 *
 * The file holds instructions and memory an agent reads back into later prompts, so it is written
 * owner-only (0600) and lives in the Host data directory rather than in a project a Harness can
 * edit on its own.
 */
export class AgentStore {
  readonly #file: string;
  readonly #ready: Promise<AgentsFile>;
  #queued: Promise<unknown> = Promise.resolve();

  constructor(file: string) {
    this.#file = file;
    this.#ready = this.#load();
  }

  async list(): Promise<AgentProfile[]> {
    return [...(await this.#ready).agents];
  }

  async find(id: string): Promise<AgentProfile | undefined> {
    return (await this.#ready).agents.find((agent) => agent.id === id);
  }

  async save(profile: AgentProfile): Promise<void> {
    const file = await this.#ready;
    const existing = file.agents.findIndex((agent) => agent.id === profile.id);
    if (existing >= 0) file.agents[existing] = profile;
    else file.agents.push(profile);
    await this.#persist();
  }

  /** Removes the agent and everything it kept. */
  async remove(id: string): Promise<boolean> {
    const file = await this.#ready;
    const agents = file.agents.length;
    file.agents = file.agents.filter((agent) => agent.id !== id);
    if (file.agents.length === agents) return false;
    file.memories = file.memories.filter((entry) => entry.agentId !== id);
    file.threads = file.threads.filter((binding) => binding.agentId !== id);
    await this.#persist();
    return true;
  }

  /** Oldest first, as they were written. */
  async memories(agentId: string): Promise<MemoryEntry[]> {
    return (await this.#ready).memories.filter((entry) => entry.agentId === agentId);
  }

  async hasMemoryId(id: string): Promise<boolean> {
    return (await this.#ready).memories.some((entry) => entry.id === id);
  }

  async addMemory(entry: MemoryEntry): Promise<void> {
    const file = await this.#ready;
    file.memories.push(entry);
    await this.#persist();
  }

  async updateMemory(entry: MemoryEntry): Promise<void> {
    const file = await this.#ready;
    const existing = file.memories.findIndex(
      (candidate) => candidate.agentId === entry.agentId && candidate.id === entry.id,
    );
    if (existing < 0) throw new Error(`Memory ${entry.id} is no longer stored`);
    file.memories[existing] = entry;
    await this.#persist();
  }

  async removeMemory(agentId: string, id: string): Promise<boolean> {
    const file = await this.#ready;
    const before = file.memories.length;
    file.memories = file.memories.filter(
      (entry) => !(entry.agentId === agentId && entry.id === id),
    );
    if (file.memories.length === before) return false;
    await this.#persist();
    return true;
  }

  async clearMemories(agentId: string): Promise<number> {
    const file = await this.#ready;
    const before = file.memories.length;
    file.memories = file.memories.filter((entry) => entry.agentId !== agentId);
    const removed = before - file.memories.length;
    if (removed > 0) await this.#persist();
    return removed;
  }

  async bindThread(threadId: string, agentId: string, at: string): Promise<void> {
    const file = await this.#ready;
    file.threads = [
      ...file.threads.filter((binding) => binding.threadId !== threadId),
      { threadId, agentId, at },
    ].slice(-MAX_THREAD_BINDINGS);
    await this.#persist();
  }

  async agentOfThread(threadId: string): Promise<string | undefined> {
    return (await this.#ready).threads.find((binding) => binding.threadId === threadId)?.agentId;
  }

  #persist(): Promise<void> {
    const run = this.#queued.then(async () => {
      await writeJsonAtomically(this.#file, await this.#ready);
    });
    this.#queued = run.catch(() => undefined);
    return run;
  }

  async #load(): Promise<AgentsFile> {
    const empty: AgentsFile = { version: FILE_VERSION, agents: [], memories: [], threads: [] };
    let raw: string;
    try {
      raw = await readFile(this.#file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return empty;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return empty;
    }
    if (!parsed || typeof parsed !== "object") return empty;
    const file = parsed as Partial<AgentsFile>;
    return {
      version: FILE_VERSION,
      agents: Array.isArray(file.agents) ? file.agents.filter(isProfile) : [],
      memories: Array.isArray(file.memories) ? file.memories.filter(isMemory) : [],
      threads: Array.isArray(file.threads) ? file.threads.filter(isBinding) : [],
    };
  }
}

/** What a caller may set on an agent; everything else is derived. */
export interface AgentProfileInput {
  id: string;
  name: string;
  description?: string;
  instructions?: string;
  harnessId: string;
  model?: string;
  thinkingOptionId?: string;
  permissionModeId?: string;
  cwd?: string;
  role?: AgentRole;
  memoryEnabled?: boolean;
}

/**
 * An agent as the caller asked for it, over what is already stored. A field left out keeps what
 * the agent has, so `agent add` with one changed option does not clear the rest.
 */
export function profileFromInput(
  input: AgentProfileInput,
  existing: AgentProfile | undefined,
  now: string,
): AgentProfile {
  const pick = <T>(next: T | undefined, previous: T | undefined): T | undefined => next ?? previous;
  const model = pick(input.model, existing?.model);
  const thinkingOptionId = pick(input.thinkingOptionId, existing?.thinkingOptionId);
  const permissionModeId = pick(input.permissionModeId, existing?.permissionModeId);
  const cwd = pick(input.cwd, existing?.cwd);
  return {
    id: input.id,
    name: input.name,
    description: pick(input.description, existing?.description) ?? "",
    instructions: pick(input.instructions, existing?.instructions) ?? "",
    harnessId: input.harnessId,
    ...(model ? { model } : {}),
    ...(thinkingOptionId ? { thinkingOptionId } : {}),
    ...(permissionModeId ? { permissionModeId } : {}),
    ...(cwd ? { cwd } : {}),
    role: pick(input.role, existing?.role) ?? "worker",
    memoryEnabled: pick(input.memoryEnabled, existing?.memoryEnabled) ?? true,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
}

export type { MemoryEntry, MemoryOrigin, MemoryStatus };
