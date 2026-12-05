/**
 * Delegation mention carrier shared by the Renderer `#` picker and the Host.
 *
 * The Renderer inserts Codex Desktop's native `agentMention` node, which
 * Desktop serializes into the prompt as a Markdown link. `subagent://` is the
 * scheme Desktop already restores and renders as an agent chip; the
 * `codexhost.` prefix keeps these targets apart from native custom agent
 * roles. The Host must rewrite every carrier before the prompt reaches a
 * Harness, so the raw link never leaks into a model turn.
 */
export const DELEGATION_MENTION_PATH_PREFIX = "subagent://codexhost.";

const HARNESS_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/u;
const MENTION_LINK_PATTERN =
  /\[@([^\]\n]+)\]\(<?subagent:\/\/codexhost\.([a-z0-9][a-z0-9-]*)>?\)/gu;

export interface DelegationMention {
  harnessId: string;
  label: string;
}

export function delegationMentionPath(harnessId: string): string {
  if (!HARNESS_ID_PATTERN.test(harnessId)) {
    throw new Error(`Invalid delegation mention Harness id: ${harnessId}`);
  }
  return `${DELEGATION_MENTION_PATH_PREFIX}${harnessId}`;
}

function sanitizeLabel(label: string): string {
  const cleaned = label
    .replace(/[[\]()\n\r]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return cleaned.length > 0 ? cleaned : "agent";
}

/** Markdown carrier Desktop restores into a native agent mention chip. */
export function formatDelegationMentionLink(mention: DelegationMention): string {
  return `[@${sanitizeLabel(mention.label)}](${delegationMentionPath(mention.harnessId)})`;
}

export interface DelegationMentionRewrite {
  text: string;
  mentions: DelegationMention[];
}

/**
 * Replace each carrier link with its readable `@Label` form. Returns the
 * mentioned targets in first-seen order, without duplicates.
 */
export function stripDelegationMentions(text: string): DelegationMentionRewrite {
  const mentions: DelegationMention[] = [];
  const seen = new Set<string>();
  const rewritten = text.replace(
    MENTION_LINK_PATTERN,
    (_match, label: string, harnessId: string) => {
      const trimmed = label.trim();
      if (!seen.has(harnessId)) {
        seen.add(harnessId);
        mentions.push({ harnessId, label: trimmed });
      }
      return `@${trimmed}`;
    },
  );
  return { text: rewritten, mentions };
}

/**
 * Harness command carrier. Selecting a command in the `#` menu inserts it as a
 * native agent mention chip instead of literal `/command` text, which would
 * open Desktop's own `/` menu. The Host restores it to a leading
 * invocation before native input routing or External Harness command matching.
 */
export const HARNESS_COMMAND_MENTION_PATH_PREFIX = "subagent://codexhost-command.";

const COMMAND_LINK_PATTERN =
  /([ \t]*)\[@([^\]\n]+)\]\(<?subagent:\/\/codexhost-command\.([^)\s>]+)>?\)([ \t]*)/gu;

export function harnessCommandMentionPath(invocation: string): string {
  const name = invocation.trim().replace(/^\//u, "");
  if (!name || /\s/u.test(name)) throw new Error(`Invalid Harness command: ${invocation}`);
  return `${HARNESS_COMMAND_MENTION_PATH_PREFIX}${encodeURIComponent(name).replace(
    /[()]/gu,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  )}`;
}

/**
 * Move the first command carrier to the front as `/command` or `$skill`, keeping
 * the rest of the text as its arguments. Other command carriers are dropped. Text
 * without a carrier is returned unchanged.
 */
export function restoreHarnessCommandMentions(text: string): string {
  let invocation: string | null = null;
  const rest = text.replace(
    COMMAND_LINK_PATTERN,
    (match, before: string, _label: string, encoded: string, after: string) => {
      if (invocation === null) {
        try {
          const name = decodeURIComponent(encoded);
          invocation = name.startsWith("$") ? name : `/${name}`;
        } catch {
          return match;
        }
      }
      // Normalize only the separator left by this chip, not argument whitespace.
      return before || after ? " " : "";
    },
  );
  if (invocation === null) return text;
  const argumentsText = rest.trim();
  return argumentsText ? `${invocation} ${argumentsText}` : invocation;
}

/**
 * Sequential Workflow mention carrier shared by the Renderer `#` picker and the Host.
 * Selecting a saved workflow template in the `#` menu inserts a native chip whose
 * `subagent://codexhost-workflow.<templateId>` path is rewritten by the Host before
 * reaching the model turn.
 */
export const WORKFLOW_MENTION_PATH_PREFIX = "subagent://codexhost-workflow.";

const WORKFLOW_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/u;
const WORKFLOW_MENTION_LINK_PATTERN =
  /\[@([^\]\n]+)\]\(<?subagent:\/\/codexhost-workflow\.([a-z0-9][a-z0-9-]{0,63})>?\)/gu;

export interface WorkflowMention {
  workflowId: string;
  label: string;
}

export interface WorkflowMentionRewrite {
  text: string;
  mentions: WorkflowMention[];
}

export function workflowMentionPath(workflowId: string): string {
  if (!WORKFLOW_ID_PATTERN.test(workflowId)) {
    throw new Error(`Invalid workflow mention id: ${workflowId}`);
  }
  return `${WORKFLOW_MENTION_PATH_PREFIX}${workflowId}`;
}

export function formatWorkflowMentionLink(mention: WorkflowMention): string {
  return `[@${sanitizeLabel(mention.label)}](${workflowMentionPath(mention.workflowId)})`;
}

export function stripWorkflowMentions(text: string): WorkflowMentionRewrite {
  const mentions: WorkflowMention[] = [];
  const seen = new Set<string>();
  const rewritten = text.replace(
    WORKFLOW_MENTION_LINK_PATTERN,
    (_match, label: string, workflowId: string) => {
      const trimmed = label.trim();
      if (!seen.has(workflowId)) {
        seen.add(workflowId);
        mentions.push({ workflowId, label: trimmed });
      }
      return `#${trimmed}`;
    },
  );
  return { text: rewritten, mentions };
}
