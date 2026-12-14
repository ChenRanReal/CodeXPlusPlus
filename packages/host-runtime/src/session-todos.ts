import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  SESSION_TODO_GROUP_LIMIT,
  SESSION_TODO_ITEM_LIMIT,
  hostThreadIdSchema,
  sessionTodoGroupSchema,
  sessionTodoRequestSchema,
  sessionTodoToolSchema,
  type SessionTodoGroup,
  type SessionTodoRequest,
  type SessionTodoSnapshot,
} from "@codexplus/shared-contracts";
import { z } from "zod";

import { DelegationControlError } from "./delegation-types.js";
import { writeJsonAtomically } from "./delegation-workflow-store.js";

const stateSchema = z.strictObject({
  enabled: z.boolean(),
  threads: z.record(z.string(), z.array(sessionTodoGroupSchema).max(SESSION_TODO_GROUP_LIMIT)),
  excludedNativeChildren: z.array(hostThreadIdSchema).optional(),
});
type State = z.infer<typeof stateSchema>;
type Item = SessionTodoGroup["items"][number];
type Change = Extract<SessionTodoRequest, { threadId: string }>;
type ResolveThread = (id: string) => Promise<{ title: string } | undefined>;

/** Read a JSON snapshot, defaulting to enabled only for an absent file. */
async function readState(file: string): Promise<State> {
  try {
    return stateSchema.parse(JSON.parse(await readFile(file, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return { enabled: true, threads: {} };
  }
}

/** Normalize a value for matching while retaining the original display text. */
function matchText(value: string): string {
  return value.trim().toLowerCase();
}

/** Serialize settings, completion and deletion against the same Host data file. */
export class SessionTodos {
  #state: State | undefined;
  #pending: Promise<unknown> = Promise.resolve();
  readonly #listeners = new Set<() => void>();

  constructor(
    private readonly file: string,
    private readonly resolveThread: ResolveThread,
  ) {}

  /** Subscribe to committed changes. */
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Read the current setting before injecting launch instructions. */
  enabled(): Promise<boolean> {
    return this.#run((state) => state.enabled);
  }

  /** Resolve eligibility using the current setting and durable Thread classification. */
  enabledFor(threadId: string): Promise<boolean> {
    return this.#run(async (state) => state.enabled && !!(await this.#mainThread(state, threadId)));
  }

  /** Keep a surviving native Delegation child ineligible after removing its parent link. */
  excludeNativeChild(threadId: string): Promise<void> {
    return this.#run(async (state) => {
      const children = state.excludedNativeChildren ?? [];
      const id = hostThreadIdSchema.parse(threadId);
      if (children.includes(id)) return;
      await this.#commit({ ...state, excludedNativeChildren: [...children, id] });
    });
  }

  /** Apply the same eligibility rule to the CLI, the Desktop and startup guidance. */
  #mainThread(state: State, threadId: string): ReturnType<ResolveThread> {
    if (state.excludedNativeChildren?.some((id) => id === threadId))
      return Promise.resolve(undefined);
    return this.resolveThread(threadId);
  }

  /** Apply one scoped tool call after checking the current setting and caller. */
  tool(threadId: unknown, input: unknown): Promise<SessionTodoGroup[]> {
    return this.#run(async (state) => {
      if (!state.enabled)
        throw new DelegationControlError("FORBIDDEN", "Recording session todos is disabled");
      const parsedId = hostThreadIdSchema.safeParse(threadId);
      const request = sessionTodoToolSchema.safeParse(input);
      if (!parsedId.success || !request.success)
        throw new DelegationControlError("INVALID_ARGUMENT", "Invalid session todo arguments");
      if (!(await this.#mainThread(state, parsedId.data)))
        throw new DelegationControlError("FORBIDDEN", "Session todos require a main Thread");
      return this.#change(state, { ...request.data, threadId: parsedId.data });
    });
  }

  /** Apply a Desktop operation and return the current view of its scope. */
  request(input: unknown): Promise<SessionTodoSnapshot> {
    const request = sessionTodoRequestSchema.parse(input);
    return this.#run(async (state) => {
      if (request.action === "setEnabled") {
        if (state.enabled !== request.enabled)
          await this.#commit({ ...state, enabled: request.enabled });
        return { enabled: request.enabled, threads: [] };
      }
      if (!state.enabled || request.action === "status")
        return { enabled: state.enabled, threads: [] };
      if (request.action === "overview") {
        const overview = await Promise.all(
          Object.entries(state.threads).map(async ([id, groups]) => {
            const open = groups
              .map((group) => ({
                ...group,
                items: group.items.filter((item) => !item.done),
              }))
              .filter((group) => group.items.length > 0);
            if (open.length === 0) return [];
            const identity = await this.#mainThread(state, id);
            return identity
              ? [{ threadId: hostThreadIdSchema.parse(id), title: identity.title, groups: open }]
              : [];
          }),
        );
        return { enabled: true, threads: overview.flat() };
      }
      const identity = await this.#mainThread(state, request.threadId);
      if (!identity) {
        if (request.action === "list") return { enabled: true, threads: [] };
        throw new DelegationControlError("FORBIDDEN", "Session todos require a main Thread");
      }
      const groups = await this.#change(state, request);
      return {
        enabled: true,
        threads: [{ threadId: request.threadId, title: identity.title, groups }],
      };
    });
  }

  /** Remove the deleted Thread's groups, even while recording is disabled. */
  forget(threadId: string): Promise<void> {
    return this.#run(async (state) => {
      const { excludedNativeChildren, ...current } = state;
      const children = excludedNativeChildren?.filter((id) => id !== threadId);
      if (
        !Object.hasOwn(state.threads, threadId) &&
        children?.length === excludedNativeChildren?.length
      )
        return;
      const threads = { ...state.threads };
      Reflect.deleteProperty(threads, threadId);
      await this.#commit({
        ...current,
        threads,
        ...(children?.length ? { excludedNativeChildren: children } : {}),
      });
    });
  }

  /** Apply a validated command to a copy so a rejected write leaves no partial state. */
  async #change(state: State, request: Change): Promise<SessionTodoGroup[]> {
    const groups = Object.hasOwn(state.threads, request.threadId)
      ? (state.threads[request.threadId] ?? [])
      : [];
    if (request.action === "list") return groups;
    const group = request.group
      ? groups.find((entry) => entry.id === request.group)
      : request.action === "add"
        ? groups.find(
            (entry) =>
              entry.items.some((item) => !item.done) &&
              matchText(entry.title) === matchText(request.title),
          )
        : undefined;
    if (request.group && !group)
      throw new DelegationControlError("INVALID_ARGUMENT", "Session todo group was not found");
    let next = groups.filter((entry) => entry.id !== group?.id);
    if (request.action === "add") {
      const items: Item[] = [...(group?.items ?? [])];
      const seen = new Set(items.map((item) => matchText(item.text)));
      for (const input of request.items) {
        const { text, owner } =
          typeof input === "string" ? { text: input, owner: "user" as const } : input;
        const key = matchText(text);
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({ id: randomUUID(), text, owner: owner ?? "user", done: false });
      }
      if (
        items.length > SESSION_TODO_ITEM_LIMIT ||
        (!group && groups.length >= SESSION_TODO_GROUP_LIMIT)
      )
        throw new DelegationControlError("INVALID_ARGUMENT", "Session todo limit exceeded");
      const note = request.note ?? group?.note;
      if (group && group.items.length === items.length && note === group.note) return groups;
      const added = {
        id: group?.id ?? randomUUID(),
        title: group?.title ?? request.title,
        ...(note !== undefined ? { note } : {}),
        items,
      };
      next = group ? groups.map((entry) => (entry === group ? added : entry)) : [...groups, added];
    } else if (group && request.action === "check") {
      if (request.item && !group.items.some((item) => item.id === request.item))
        throw new DelegationControlError("INVALID_ARGUMENT", "Session todo item was not found");
      const items = group.items.map((item) =>
        !request.item || request.item === item.id ? { ...item, done: request.done ?? true } : item,
      );
      next = groups.map((entry) => (entry === group ? { ...entry, items } : entry));
    } else if (group && request.action === "edit") {
      const seen = new Set<string>();
      const removed = new Set(request.removeItems);
      const items = request.items.map(({ id, text, owner }) => {
        const original = id && group.items.find((item) => item.id === id);
        if (id && (!original || seen.has(id) || removed.has(id)))
          throw new DelegationControlError("INVALID_ARGUMENT", "Invalid session todo item ID");
        if (id) seen.add(id);
        return {
          id: id ?? randomUUID(),
          text,
          owner: owner ?? "user",
          done: original ? original.done : false,
        };
      });
      items.push(...group.items.filter((item) => !seen.has(item.id) && !removed.has(item.id)));
      if (items.length > SESSION_TODO_ITEM_LIMIT)
        throw new DelegationControlError("INVALID_ARGUMENT", "Session todo item limit exceeded");
      next = groups.map((entry) =>
        entry === group
          ? {
              id: group.id,
              title: request.title,
              ...(request.note !== undefined ? { note: request.note } : {}),
              items,
            }
          : entry,
      );
    }
    const threads: State["threads"] = { ...state.threads, [request.threadId]: next };
    if (!next.length) Reflect.deleteProperty(threads, request.threadId);
    await this.#commit({ ...state, threads });
    return next;
  }

  /** Hold the operation until earlier changes have committed. */
  #run<T>(operation: (state: State) => T | Promise<T>): Promise<T> {
    const pending = this.#pending.then(async () =>
      operation((this.#state ??= await readState(this.file))),
    );
    this.#pending = pending.catch(() => {});
    return pending;
  }

  /** Publish only after the atomic write succeeds. */
  async #commit(state: State): Promise<void> {
    await writeJsonAtomically(this.file, state);
    this.#state = state;
    for (const notify of this.#listeners) notify();
  }
}
