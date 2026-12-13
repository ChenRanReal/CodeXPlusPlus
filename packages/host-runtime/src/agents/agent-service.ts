import path from "node:path";

import { DelegationControlError } from "../delegation-types.js";
import {
  MAX_PENDING_MEMORIES,
  buildMemoryNote,
  cleanMemoryText,
  memoryCapacity,
  memoryUse,
  type MemoryEntry,
  type MemoryStatus,
} from "./agent-memory.js";
import { mainCheckout } from "./agent-project.js";
import {
  profileFromInput,
  type AgentProfile,
  type AgentProfileInput,
  type AgentStore,
} from "./agent-store.js";

export type MemoryScope = "everywhere" | "project";

export interface AgentMemoryWrite {
  memory: MemoryEntry;
  /** folded: the same words were already kept there, and that entry is the one returned. */
  outcome: "saved" | "folded";
}

export interface AgentStartDefaults {
  agentId: string;
  harnessId: string;
  task: string;
  cwd?: string;
  model?: string;
  thinkingOptionId?: string;
  permissionModeId?: string;
}

/** What the Host routes expose for named agents. */
export interface AgentApi {
  list(): Promise<AgentProfile[]>;
  add(input: AgentProfileInput): Promise<AgentProfile>;
  remove(id: string): Promise<boolean>;
  memories(agentId: string): Promise<{ memories: MemoryEntry[]; enabled: boolean }>;
  remember(input: {
    agentId: string;
    text: string;
    scope?: MemoryScope;
    cwd?: string;
    callerThreadId?: string;
  }): Promise<AgentMemoryWrite>;
  accept(agentId: string, entryId: string): Promise<MemoryEntry>;
  forget(agentId: string, entryId: string): Promise<boolean>;
  clear(agentId: string): Promise<number>;
  /** Fills a delegation start from the agent and prepends its instructions and memory. */
  resolveStart(input: {
    agentId: string;
    task: string;
    harnessId?: string;
    cwd?: string;
    model?: string;
    thinkingOptionId?: string;
    permissionModeId?: string;
  }): Promise<AgentStartDefaults>;
  /** Remembers which agent a started Thread runs as, so it can write only its own memory. */
  bindThread(threadId: string, agentId: string): Promise<void>;
}

export interface AgentServiceOptions {
  store: AgentStore;
  /** Resolves the project an entry's scope is kept under; the default asks Git. */
  projectKey?: (directory: string) => Promise<string>;
  now?: () => string;
  newId?: () => string;
}

function invalid(message: string): DelegationControlError {
  return new DelegationControlError("INVALID_ARGUMENT", message);
}

/**
 * Named agents: reusable delegation presets that carry their own instructions and memory.
 *
 * Memory is kept by the Host rather than by a Harness, so an agent keeps it across the CLIs it
 * runs in. An entry is one line, bounded when it is written, so what is kept is exactly what an
 * agent is later given. A write that comes from a Thread waits for the user; only a write with no
 * calling Thread takes effect at once.
 */
export class AgentService implements AgentApi {
  readonly #store: AgentStore;
  readonly #projectKey: (directory: string) => Promise<string>;
  readonly #now: () => string;
  readonly #newId: () => string;

  constructor(options: AgentServiceOptions) {
    this.#store = options.store;
    this.#projectKey = options.projectKey ?? defaultProjectKey;
    this.#now = options.now ?? (() => new Date().toISOString());
    this.#newId = options.newId ?? (() => Math.random().toString(16).slice(2, 10));
  }

  async list(): Promise<AgentProfile[]> {
    return await this.#store.list();
  }

  async add(input: AgentProfileInput): Promise<AgentProfile> {
    const existing = await this.#store.find(input.id);
    const profile = profileFromInput(input, existing, this.#now());
    await this.#store.save(profile);
    return profile;
  }

  async remove(id: string): Promise<boolean> {
    return await this.#store.remove(id);
  }

  async memories(agentId: string): Promise<{ memories: MemoryEntry[]; enabled: boolean }> {
    const profile = await this.#require(agentId);
    return { memories: await this.#store.memories(agentId), enabled: profile.memoryEnabled };
  }

  async remember(input: {
    agentId: string;
    text: string;
    scope?: MemoryScope;
    cwd?: string;
    callerThreadId?: string;
  }): Promise<AgentMemoryWrite> {
    const profile = await this.#require(input.agentId);
    if (!profile.memoryEnabled) throw invalid(`Memory is turned off for agent '${input.agentId}'`);
    // A Thread writes only the memory of the agent it runs as; anything else could let one agent
    // put words in another's mouth.
    if (input.callerThreadId !== undefined) {
      const bound = await this.#store.agentOfThread(input.callerThreadId);
      if (bound !== input.agentId) {
        throw invalid(
          bound === undefined
            ? "This Thread was not started as a named agent, so it cannot write agent memory"
            : `This Thread runs as agent '${bound}' and cannot write agent '${input.agentId}' memory`,
        );
      }
    }
    const origin = input.callerThreadId === undefined ? "user" : "agent";
    const text = cleanMemoryText(input.text);
    const project = await this.#scope(input.scope ?? "everywhere", input.cwd);
    // A Thread's write waits for the user: whatever could put words in an agent's mouth could as
    // well have it rewrite what the user wrote.
    const status: MemoryStatus = origin === "user" ? "active" : "pending";
    const all = await this.#store.memories(input.agentId);
    const twin = all.find((entry) => entry.project === project && entry.text === text);
    if (twin) {
      if (twin.status !== "pending" || status !== "active")
        return { memory: twin, outcome: "folded" };
      this.#requireRoom(all, project, text.length, twin.id);
      const promoted: MemoryEntry = {
        ...twin,
        origin,
        status,
        updatedAt: this.#now(),
      };
      await this.#store.updateMemory(promoted);
      return { memory: promoted, outcome: "folded" };
    }
    if (status === "active") this.#requireRoom(all, project, text.length);
    else if (all.filter((entry) => entry.status === "pending").length >= MAX_PENDING_MEMORIES) {
      throw invalid(
        `${MAX_PENDING_MEMORIES} memory entries already wait for the user; save again once they have been reviewed`,
      );
    }
    const at = this.#now();
    const memory: MemoryEntry = {
      id: await this.#freeId(),
      agentId: input.agentId,
      project,
      text,
      origin,
      status,
      createdAt: at,
      updatedAt: at,
    };
    await this.#store.addMemory(memory);
    return { memory, outcome: "saved" };
  }

  async accept(agentId: string, entryId: string): Promise<MemoryEntry> {
    await this.#require(agentId);
    const all = await this.#store.memories(agentId);
    const entry = all.find((candidate) => candidate.id === entryId);
    if (!entry) throw invalid(`No memory entry '${entryId}' is stored for agent '${agentId}'`);
    if (entry.status === "active") return entry;
    this.#requireRoom(all, entry.project, entry.text.length, entry.id);
    const accepted: MemoryEntry = { ...entry, status: "active", updatedAt: this.#now() };
    await this.#store.updateMemory(accepted);
    return accepted;
  }

  async forget(agentId: string, entryId: string): Promise<boolean> {
    await this.#require(agentId);
    return await this.#store.removeMemory(agentId, entryId);
  }

  async clear(agentId: string): Promise<number> {
    await this.#require(agentId);
    return await this.#store.clearMemories(agentId);
  }

  async resolveStart(input: {
    agentId: string;
    task: string;
    harnessId?: string;
    cwd?: string;
    model?: string;
    thinkingOptionId?: string;
    permissionModeId?: string;
  }): Promise<AgentStartDefaults> {
    const profile = await this.#require(input.agentId);
    const cwd = input.cwd ?? profile.cwd;
    const note = profile.memoryEnabled
      ? buildMemoryNote(await this.#inUse(input.agentId, cwd), { tools: true })
      : null;
    // What the caller asked for explicitly wins over the agent's own defaults; only the task text
    // is composed.
    return {
      agentId: profile.id,
      harnessId: input.harnessId ?? profile.harnessId,
      task: composeAgentTask(profile, note, input.task),
      ...(cwd ? { cwd } : {}),
      ...((input.model ?? profile.model) ? { model: input.model ?? profile.model } : {}),
      ...((input.thinkingOptionId ?? profile.thinkingOptionId)
        ? { thinkingOptionId: input.thinkingOptionId ?? profile.thinkingOptionId }
        : {}),
      ...((input.permissionModeId ?? profile.permissionModeId)
        ? { permissionModeId: input.permissionModeId ?? profile.permissionModeId }
        : {}),
    };
  }

  async bindThread(threadId: string, agentId: string): Promise<void> {
    await this.#store.bindThread(threadId, agentId, this.#now());
  }

  /** Active entries that apply everywhere, then this project's. */
  async #inUse(agentId: string, cwd: string | undefined): Promise<MemoryEntry[]> {
    const active = (await this.#store.memories(agentId)).filter(
      (entry) => entry.status === "active",
    );
    const everywhere = active.filter((entry) => entry.project === null);
    if (cwd === undefined) return everywhere;
    const project = await this.#projectKey(cwd);
    return [...everywhere, ...active.filter((entry) => entry.project === project)];
  }

  async #scope(scope: MemoryScope, cwd: string | undefined): Promise<string | null> {
    if (scope === "everywhere") return null;
    if (cwd === undefined)
      throw invalid("A project memory entry needs --cwd to say which project it belongs to");
    return await this.#projectKey(cwd);
  }

  #requireRoom(
    entries: readonly MemoryEntry[],
    project: string | null,
    length: number,
    ...except: string[]
  ): void {
    const used = memoryUse(
      entries.filter((entry) => !except.includes(entry.id)),
      project,
    );
    const capacity = memoryCapacity(project);
    if (used + length > capacity) {
      throw invalid(
        `${project === null ? "Everywhere" : "This project's"} memory holds at most ${capacity} characters; ${used} are used and this entry needs ${length}. Merge close entries or drop outdated ones first`,
      );
    }
  }

  async #freeId(): Promise<string> {
    for (let attempt = 0; attempt < 32; attempt += 1) {
      const id = this.#newId();
      if (!(await this.#store.hasMemoryId(id))) return id;
    }
    throw new DelegationControlError("INTERNAL_ERROR", "Cannot allocate a memory entry id");
  }

  async #require(agentId: string): Promise<AgentProfile> {
    const profile = await this.#store.find(agentId);
    if (!profile) throw invalid(`No agent '${agentId}' is configured`);
    return profile;
  }
}

/**
 * Injected ahead of a coordinator agent's own instructions. The agent must not do the
 * implementation itself; permission prompts always still reach the user.
 */
export const COORDINATOR_INSTRUCTIONS = [
  "You coordinate only. Do not edit repository files, run mutating shell commands, or implement",
  "the work yourself. Break the work into board tasks or delegated child Threads for worker",
  "agents, review their results, and escalate only decisions you cannot make to the user.",
  "Never answer permission prompts or unanswered questions on the user's behalf — they always",
  "reach the user.",
].join(" ");

/**
 * The message a named agent starts with: what it is, what it was told before, and the task.
 * The task comes last and verbatim, so nothing an agent kept can stand in for the user's request.
 */
export function composeAgentTask(profile: AgentProfile, note: string | null, task: string): string {
  const heading = `You are working as the CodeX++ agent "${profile.name}" (id: ${profile.id}).`;
  const sections = [profile.description ? `${heading}\n${profile.description}` : heading];
  if (profile.role === "coordinator") sections.push(COORDINATOR_INSTRUCTIONS);
  if (profile.instructions) sections.push(profile.instructions);
  if (note) sections.push(note);
  sections.push(`Task:\n${task}`);
  return sections.join("\n\n");
}

async function defaultProjectKey(directory: string): Promise<string> {
  if (!path.isAbsolute(directory))
    throw invalid("A project memory entry needs an absolute workspace path");
  return (await mainCheckout(directory)) ?? path.resolve(directory);
}
