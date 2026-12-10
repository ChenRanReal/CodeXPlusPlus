import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  SESSION_TODO_LIMITS,
  sessionTodosRequestSchema,
  sessionTodosSnapshotSchema,
  sessionTodoToolSchema,
  type SessionTodoGroup,
  type SessionTodoThread,
  type SessionTodosSnapshot,
} from "@codexhost/shared-contracts";
import { DelegationControlError } from "./delegation-types.js";
import { writeJsonAtomically } from "./delegation-workflow-store.js";

type ThreadTitle = (threadId: string) => Promise<string | null>;
const normalized = (value: string) => value.trim().toLowerCase();

/** Serialize settings, checklist mutations and Thread removal through the same Host store. */
export class SessionTodos {
  #state: Promise<SessionTodosSnapshot>;
  #queue: Promise<unknown> = Promise.resolve();
  readonly #listeners = new Set<() => void>();

  constructor(
    readonly file: string,
    readonly threadTitle: ThreadTitle,
  ) {
    this.#state = readFile(file, "utf8").then(
      (raw) => sessionTodosSnapshotSchema.parse(JSON.parse(raw)),
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return { enabled: true, threads: [] };
        throw error;
      },
    );
    void this.#state.catch(() => undefined);
  }

  /** Take a settings snapshot for a new Harness launch. */
  async enabled(): Promise<boolean> {
    return (await this.#state).enabled;
  }

  /** Notify attached clients after a successful durable change. */
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /** Apply a request scoped to the caller, or a user request from the Desktop. */
  request(
    raw: unknown,
    caller?: string,
    resolveTitle: ThreadTitle = this.threadTitle,
  ): Promise<SessionTodosSnapshot> {
    return this.#run(async (state) => {
      if (caller !== undefined && !state.enabled) {
        throw new DelegationControlError("UNSUPPORTED", "Recording session todos is disabled");
      }
      const parsed = sessionTodosRequestSchema.safeParse(
        caller === undefined ? raw : { ...parseTodoTool(raw), threadId: caller },
      );
      if (!parsed.success)
        throw new DelegationControlError("INVALID_ARGUMENT", parsed.error.message);
      const request = parsed.data;
      if (request.action === "setting") {
        if (request.enabled !== state.enabled)
          await this.#save({ ...state, enabled: request.enabled });
        return { enabled: request.enabled, threads: [] };
      }
      if (!state.enabled) return { enabled: false, threads: [] };
      if (request.action === "overview") {
        const threads = state.threads.flatMap((thread) => {
          const groups = thread.groups.flatMap((group) => {
            const items = group.items.filter((entry) => !entry.done);
            return items.length ? [{ ...group, items }] : [];
          });
          return groups.length ? [{ ...thread, groups }] : [];
        });
        return {
          enabled: true,
          threads: await Promise.all(
            threads.map(async (thread) => ({
              ...thread,
              title: (await resolveTitle(thread.threadId).catch(() => null)) ?? thread.title,
            })),
          ),
        };
      }
      const { threadId } = request;
      const title = await resolveTitle(threadId);
      if (title === null) {
        if (caller === undefined && request.action === "list")
          return { enabled: true, threads: [] };
        throw new DelegationControlError(
          "UNSUPPORTED",
          "Session todos are available only in a main Thread",
        );
      }
      const threadIndex = state.threads.findIndex((entry) => entry.threadId === threadId);
      const thread = { ...state.threads[threadIndex], threadId, title };
      const groups = [...(thread.groups ?? [])];
      if (request.action === "list") return { enabled: true, threads: [{ ...thread, groups }] };

      const index = request.group
        ? groups.findIndex((group) => group.id === request.group)
        : request.action === "add"
          ? groups.findIndex(
              (group) =>
                normalized(group.title) === normalized(request.title) &&
                group.items.some((entry) => !entry.done),
            )
          : -1;
      const existing = groups[index];
      if (request.group && !existing)
        throw new DelegationControlError("INVALID_ARGUMENT", "Todo group does not exist");
      if (request.action === "add") {
        const group: SessionTodoGroup = existing ?? {
          id: randomUUID(),
          title: request.title,
          items: [],
        };
        const items = [...group.items];
        const seen = new Set(items.map((entry) => normalized(entry.text)));
        for (const entry of request.items) {
          const task = typeof entry === "string" ? { text: entry } : entry;
          const key = normalized(task.text);
          if (seen.has(key)) continue;
          seen.add(key);
          items.push({
            id: randomUUID(),
            text: task.text,
            owner: task.owner ?? "user",
            done: false,
          });
        }
        if (items.length > SESSION_TODO_LIMITS.items)
          throw new DelegationControlError(
            "INVALID_ARGUMENT",
            "A todo group can contain up to 30 items",
          );
        if (
          existing &&
          items.length === existing.items.length &&
          (request.note === undefined || request.note === existing.note)
        )
          return { enabled: true, threads: [{ ...thread, groups }] };
        const merged = {
          ...group,
          items,
          ...(request.note === undefined ? {} : { note: request.note }),
        };
        if (existing) groups[index] = merged;
        else {
          if (groups.length >= SESSION_TODO_LIMITS.groups)
            throw new DelegationControlError(
              "INVALID_ARGUMENT",
              "A Thread can contain up to 50 todo groups",
            );
          groups.push(merged);
        }
      } else if (existing) {
        switch (request.action) {
          case "remove":
            groups.splice(index, 1);
            break;
          case "edit": {
            const ids = new Set(existing.items.map((entry) => entry.id));
            const items = request.items.map((entry) => {
              if (entry.id && !ids.delete(entry.id))
                throw new DelegationControlError(
                  "INVALID_ARGUMENT",
                  "Todo item does not exist or is duplicated",
                );
              return {
                ...entry,
                id: entry.id ?? randomUUID(),
                done: existing.items.find((item) => item.id === entry.id)?.done ?? false,
              };
            });
            groups[index] = { id: existing.id, title: request.title, note: request.note, items };
            break;
          }
          case "check":
            if (request.item && !existing.items.some((entry) => entry.id === request.item))
              throw new DelegationControlError("INVALID_ARGUMENT", "Todo item does not exist");
            groups[index] = {
              ...existing,
              items: existing.items.map((entry) =>
                !request.item || entry.id === request.item
                  ? { ...entry, done: request.done ?? true }
                  : entry,
              ),
            };
            break;
        }
      }
      const updated: SessionTodoThread = { threadId, title, groups };
      const threads = [...state.threads];
      if (threadIndex < 0) threads.push(updated);
      else if (groups.length) threads[threadIndex] = updated;
      else threads.splice(threadIndex, 1);
      await this.#save({ ...state, threads });
      return { enabled: true, threads: [updated] };
    });
  }

  /** Remove the checklist when its Thread is deleted, including while recording is off. */
  forget(threadId: string): Promise<void> {
    return this.#run(async (state) => {
      const threads = state.threads.filter((entry) => entry.threadId !== threadId);
      if (threads.length !== state.threads.length) await this.#save({ ...state, threads });
    });
  }

  #run<T>(operation: (state: SessionTodosSnapshot) => Promise<T>): Promise<T> {
    const result = this.#queue.then(async () => operation(await this.#state));
    this.#queue = result.catch(() => undefined);
    return result;
  }

  async #save(state: SessionTodosSnapshot): Promise<void> {
    await writeJsonAtomically(this.file, state);
    this.#state = Promise.resolve(state);
    for (const listener of this.#listeners) listener();
  }
}

/** Validate the Agent's limited command set before adding its Thread target. */
function parseTodoTool(raw: unknown) {
  const parsed = sessionTodoToolSchema.safeParse(raw);
  if (!parsed.success) throw new DelegationControlError("INVALID_ARGUMENT", parsed.error.message);
  return parsed.data;
}
