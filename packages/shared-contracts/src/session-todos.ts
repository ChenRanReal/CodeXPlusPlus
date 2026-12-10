import { z } from "zod";
import { hostThreadIdSchema } from "./ids.js";

export const SESSION_TODOS_METHOD = "codexhost/session-todos";
export const SESSION_TODOS_CHANGED_METHOD = "codexhost/session-todos/changed";
/** Per-launch prompt authored by the Host. The value contains no credentials. */
export const SESSION_TODO_INSTRUCTIONS_ENV = "CODEXHOST_SESSION_TODO_INSTRUCTIONS";
export const SESSION_TODO_LIMITS = {
  groups: 50,
  items: 30,
  title: 120,
  text: 500,
  note: 120,
} as const;

const id = z.uuid();
const title = z.string().trim().min(1).max(SESSION_TODO_LIMITS.title);
const note = z.string().trim().max(SESSION_TODO_LIMITS.note);
const text = z.string().trim().min(1).max(SESSION_TODO_LIMITS.text);
const owner = z.enum(["user", "agent"]);
const itemInput = z.union([text, z.strictObject({ text, owner: owner.optional() })]);
const item = z.strictObject({ id, text, owner, done: z.boolean() });

/** A durable checklist group owned by a single Host Thread. */
export const sessionTodoGroupSchema = z.strictObject({
  id,
  title,
  note: note.optional(),
  items: z.array(item).min(1).max(SESSION_TODO_LIMITS.items),
});

const add = z.strictObject({
  action: z.literal("add"),
  title,
  note: note.optional(),
  group: id.optional(),
  items: z.array(itemInput).min(1),
});
const check = z.strictObject({
  action: z.literal("check"),
  group: id,
  item: id.optional(),
  done: z.boolean().optional(),
});

/** Operations made available to the calling Agent. */
export const sessionTodoToolSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list") }),
  add,
  check,
]);

/** Renderer operations add an explicit Thread target and include manual edits and settings. */
export const sessionTodosRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("overview") }),
  z.strictObject({ action: z.literal("setting"), enabled: z.boolean() }),
  z.strictObject({ action: z.literal("list"), threadId: hostThreadIdSchema }),
  add.extend({ threadId: hostThreadIdSchema }),
  check.extend({ threadId: hostThreadIdSchema }),
  z.strictObject({
    action: z.literal("edit"),
    threadId: hostThreadIdSchema,
    group: id,
    title,
    note,
    items: z
      .array(item.omit({ done: true }).extend({ id: id.optional() }))
      .min(1)
      .max(SESSION_TODO_LIMITS.items),
  }),
  z.strictObject({ action: z.literal("remove"), threadId: hostThreadIdSchema, group: id }),
]);

export const sessionTodoThreadSchema = z.strictObject({
  threadId: hostThreadIdSchema,
  title: z.string(),
  groups: z.array(sessionTodoGroupSchema).max(SESSION_TODO_LIMITS.groups),
});

export const sessionTodosSnapshotSchema = z.strictObject({
  enabled: z.boolean(),
  threads: z.array(sessionTodoThreadSchema),
});

export type SessionTodoGroup = z.infer<typeof sessionTodoGroupSchema>;
export type SessionTodoThread = z.infer<typeof sessionTodoThreadSchema>;
export type SessionTodosRequest = z.input<typeof sessionTodosRequestSchema>;
export type SessionTodosSnapshot = z.infer<typeof sessionTodosSnapshotSchema>;
