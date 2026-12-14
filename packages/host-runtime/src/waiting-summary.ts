import type { AgentApi } from "./agents/agent-service.js";
import type { ScheduledSendApi } from "./scheduled-sends.js";
import type { SourceApi } from "./sources/source-service.js";
import type { DelegationControlApi, DelegationPendingQuestion } from "./delegation-types.js";

export interface WaitingQuestionItem {
  threadId: string;
  title?: string;
  harnessId?: string;
  questions: DelegationPendingQuestion[];
}

export interface WaitingMemoryItem {
  agentId: string;
  entryId: string;
  text: string;
  updatedAt: string;
}

export interface WaitingSourceItem {
  key: string;
  title: string;
  threadId?: string;
  stopReason: string;
  stoppedAt?: string;
}

export interface WaitingScheduleItem {
  id: string;
  threadId: string;
  mode: "at" | "quota";
  sendAt: number;
}

export interface WaitingSummary {
  questions: WaitingQuestionItem[];
  memories: WaitingMemoryItem[];
  sources: WaitingSourceItem[];
  schedules: WaitingScheduleItem[];
}

export interface WaitingSummaryApi {
  list(): Promise<WaitingSummary>;
}

export interface WaitingSummaryOptions {
  threads: Pick<DelegationControlApi, "list" | "read">;
  agents?: Pick<AgentApi, "list" | "memories">;
  sources?: Pick<SourceApi, "inbox">;
  schedules?: Pick<ScheduledSendApi, "list">;
  /** How many recent Threads to inspect for pending questions. */
  threadLimit?: number;
}

/**
 * One place that answers "what is waiting on you": unanswered Questions, pending
 * agent memories, source reviews stopped by reconcile, and queued scheduled sends.
 */
export class WaitingSummaryService implements WaitingSummaryApi {
  readonly #threads: WaitingSummaryOptions["threads"];
  readonly #agents: WaitingSummaryOptions["agents"];
  readonly #sources: WaitingSummaryOptions["sources"];
  readonly #schedules: WaitingSummaryOptions["schedules"];
  readonly #threadLimit: number;

  constructor(options: WaitingSummaryOptions) {
    this.#threads = options.threads;
    this.#agents = options.agents;
    this.#sources = options.sources;
    this.#schedules = options.schedules;
    this.#threadLimit = options.threadLimit ?? 40;
  }

  async list(): Promise<WaitingSummary> {
    const [questions, memories, sources, schedules] = await Promise.all([
      this.#questions(),
      this.#memories(),
      this.#stoppedSources(),
      this.#pendingSchedules(),
    ]);
    return { questions, memories, sources, schedules };
  }

  async #questions(): Promise<WaitingQuestionItem[]> {
    const listed = await this.#threads.list({
      limit: this.#threadLimit,
      sort: "updated-desc",
    });
    const out: WaitingQuestionItem[] = [];
    for (const item of listed.threads) {
      if (item.status !== "running" && item.status !== "interrupted") continue;
      try {
        const snapshot = await this.#threads.read({ threadId: item.threadId, view: "result" });
        const pending = snapshot.pendingQuestions ?? [];
        if (pending.length === 0) continue;
        out.push({
          threadId: item.threadId,
          ...(item.title || snapshot.title ? { title: item.title ?? snapshot.title } : {}),
          harnessId: item.harnessId,
          questions: pending,
        });
      } catch {
        // A Thread that cannot be read is skipped; the next waiting list can retry it.
      }
    }
    return out;
  }

  async #memories(): Promise<WaitingMemoryItem[]> {
    if (!this.#agents) return [];
    const agents = await this.#agents.list();
    const out: WaitingMemoryItem[] = [];
    for (const agent of agents) {
      const { memories } = await this.#agents.memories(agent.id);
      for (const entry of memories) {
        if (entry.status !== "pending") continue;
        out.push({
          agentId: agent.id,
          entryId: entry.id,
          text: entry.text,
          updatedAt: entry.updatedAt,
        });
      }
    }
    return out;
  }

  async #stoppedSources(): Promise<WaitingSourceItem[]> {
    if (!this.#sources) return [];
    return (await this.#sources.inbox())
      .filter(
        (record): record is typeof record & { stopReason: string } =>
          record.status === "stopped" && Boolean(record.stopReason),
      )
      .map((record) => ({
        key: record.key,
        title: record.title,
        ...(record.threadId ? { threadId: record.threadId } : {}),
        stopReason: record.stopReason,
        ...(record.stoppedAt ? { stoppedAt: record.stoppedAt } : {}),
      }));
  }

  async #pendingSchedules(): Promise<WaitingScheduleItem[]> {
    if (!this.#schedules) return [];
    return (await this.#schedules.list()).map((record) => ({
      id: record.id,
      threadId: record.threadId,
      mode: record.mode,
      sendAt: record.sendAt,
    }));
  }
}
