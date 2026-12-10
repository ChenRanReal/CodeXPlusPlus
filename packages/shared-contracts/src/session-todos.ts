import { z } from "zod";

import { hostThreadIdSchema } from "./ids.js";

/** Session todo operations and invalidation on the existing Host Desktop connection. */
export const SESSION_TODOS_METHOD = "codexhost/session-todos";
export const SESSION_TODOS_CHANGED = "codexhost/session-todos/changed";

/** Maximum groups retained per Thread, including completed groups. */
export const SESSION_TODO_GROUP_LIMIT = 50;
/** Maximum items in a group. */
export const SESSION_TODO_ITEM_LIMIT = 30;

const title = z
  .string()
  .max(120)
  .refine((value) => value.trim().length > 0);
const text = z
  .string()
  .max(500)
  .refine((value) => value.trim().length > 0);
const note = z.string().max(120);
const owner = z.enum(["user", "agent"]);
const id = z.uuid();
const itemInput = z.strictObject({ text, owner: owner.optional() });
const fields = { title, note: note.optional() };

/** Durable group content, with stable item identities for completion updates. */
export const sessionTodoGroupSchema = z.strictObject({
  id,
  ...fields,
  items: z
    .array(z.strictObject({ id, text, owner, done: z.boolean() }))
    .min(1)
    .max(SESSION_TODO_ITEM_LIMIT),
});

/** Operations available to the calling Harness on its own Thread. */
export const sessionTodoToolSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list") }),
  z.strictObject({
    action: z.literal("add"),
    ...fields,
    group: id.optional(),
    items: z
      .array(z.union([text, itemInput]))
      .min(1)
      .max(SESSION_TODO_ITEM_LIMIT),
  }),
  z.strictObject({
    action: z.literal("check"),
    group: id,
    item: id.optional(),
    done: z.boolean().optional(),
  }),
]);

/** Operations available to the Desktop, including manual edits and settings. */
export const sessionTodoRequestSchema = z.discriminatedUnion("action", [
  sessionTodoToolSchema.options[0].extend({ threadId: hostThreadIdSchema }),
  sessionTodoToolSchema.options[1].extend({ threadId: hostThreadIdSchema }),
  sessionTodoToolSchema.options[2].extend({ threadId: hostThreadIdSchema }),
  z.strictObject({ action: z.literal("status") }),
  z.strictObject({ action: z.literal("overview") }),
  z.strictObject({ action: z.literal("setEnabled"), enabled: z.boolean() }),
  z.strictObject({
    action: z.literal("edit"),
    threadId: hostThreadIdSchema,
    group: id,
    ...fields,
    items: z
      .array(itemInput.extend({ id: id.optional() }))
      .min(1)
      .max(SESSION_TODO_ITEM_LIMIT),
    removeItems: z.array(id).max(SESSION_TODO_ITEM_LIMIT).optional(),
  }),
  z.strictObject({ action: z.literal("delete"), threadId: hostThreadIdSchema, group: id }),
]);

/** Thread heading and groups presented by Desktop. */
export const sessionTodoThreadSchema = z.strictObject({
  threadId: hostThreadIdSchema,
  title: z.string(),
  groups: z.array(sessionTodoGroupSchema).max(SESSION_TODO_GROUP_LIMIT),
});

/** Snapshot for the selected Thread or for the overview. */
export const sessionTodoSnapshotSchema = z.strictObject({
  enabled: z.boolean(),
  threads: z.array(sessionTodoThreadSchema),
});

/** Durable group. */
export type SessionTodoGroup = z.infer<typeof sessionTodoGroupSchema>;
/** Desktop operation. */
export type SessionTodoRequest = z.infer<typeof sessionTodoRequestSchema>;
/** Desktop snapshot. */
export type SessionTodoSnapshot = z.infer<typeof sessionTodoSnapshotSchema>;
