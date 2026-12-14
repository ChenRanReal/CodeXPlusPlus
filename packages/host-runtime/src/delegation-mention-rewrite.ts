import {
  stripDelegationMentions,
  stripWorkflowMentions,
  type DelegationMention,
  type WorkflowMention,
} from "@codexplus/shared-contracts";
import type { JsonObject, JsonValue } from "@codexplus/protocol-core";

import { DELEGATION_SKILL_NAME } from "./delegation-skill.js";

/** Native Codex `skill` UserInput pointing at the managed delegation Skill. */
export interface DelegationSkillReference {
  name: string;
  path: string;
}

function describeTargets(mentions: readonly DelegationMention[]): string {
  return mentions.map(({ harnessId, label }) => `@${label} (Harness \`${harnessId}\`)`).join(", ");
}

function describeWorkflows(workflows: readonly WorkflowMention[]): string {
  return workflows
    .map(({ workflowId, label }) => `"${label}" (template \`${workflowId}\`)`)
    .join(", ");
}

/**
 * Explicit, model-facing delegation request derived from `#` mention chips.
 * The target Harness is resolved by the Host, so the model does not guess it.
 */
export function delegationMentionInstruction(mentions: readonly DelegationMention[]): string {
  if (mentions.length === 1) {
    return [
      `[codexplus delegation] The user mentioned ${describeTargets(mentions)}.`,
      `Use the ${DELEGATION_SKILL_NAME} skill to delegate this request to that Harness`,
      "with `delegate start --harness <id>` through the executable in CODEXPLUS_CLI_PATH, instead of doing the task yourself.",
    ].join(" ");
  }
  return [
    `[codexplus delegation] The user mentioned multiple Harnesses in order: ${describeTargets(mentions)}.`,
    `Use the ${DELEGATION_SKILL_NAME} skill through the executable in CODEXPLUS_CLI_PATH.`,
    "If the user describes a sequential pipeline or stage dependencies (such as plan -> implement -> test -> accept), DO NOT launch all Harnesses in parallel;",
    "run them strictly in order via `workflow run --spec-file <stages.json> --task-file <file>` (or delegate one stage at a time with `--watch true` and wait for completion before launching the next).",
    "Only start multiple `delegate start --harness <id>` calls together when the subtasks are genuinely independent.",
  ].join(" ");
}

export function workflowMentionInstruction(workflows: readonly WorkflowMention[]): string {
  const first = workflows[0];
  if (!first) return "";
  return [
    `[codexplus workflow] The user selected sequential workflow ${describeWorkflows(workflows)}.`,
    `Use the ${DELEGATION_SKILL_NAME} skill through the executable in CODEXPLUS_CLI_PATH to start this workflow once with`,
    `\`workflow run --template ${first.workflowId} --task-file <utf8-file>\` (include any relevant context or prior plan in the task file, and pass \`--from-stage <n>\` if the user asks to start from a later stage), then end your Turn.`,
    "Do NOT call `delegate start` for individual stages yourself; the Host Runtime runs each stage strictly in order, handles fallbacks and rework rounds, and notifies this Thread on gates, questions, failure, or completion.",
  ].join(" ");
}

function appendInstructions(
  text: string,
  mentions: readonly DelegationMention[],
  workflows: readonly WorkflowMention[],
): string {
  const parts: string[] = [];
  if (workflows.length > 0) parts.push(workflowMentionInstruction(workflows));
  if (mentions.length > 0) parts.push(delegationMentionInstruction(mentions));
  const combined = parts.join("\n");
  return text.trim().length === 0 ? combined : `${text}\n\n${combined}`;
}

/** External Harness Turns carry plain text only. */
export function rewriteDelegationMentionText(text: string): string {
  const workflowResult = stripWorkflowMentions(text);
  const agentResult = stripDelegationMentions(workflowResult.text);
  if (workflowResult.mentions.length === 0 && agentResult.mentions.length === 0) return text;
  return appendInstructions(agentResult.text, agentResult.mentions, workflowResult.mentions);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Rewrite a native Codex `turn/start` / `turn/steer` input array. Returns null
 * when no delegation or workflow mention is present so the original frame is
 * forwarded untouched. When the managed Skill is available it is attached as a
 * native `skill` input item so Codex loads it deterministically.
 */
export function rewriteDelegationMentionInput(
  input: readonly JsonValue[],
  skill: DelegationSkillReference | null,
): JsonValue[] | null {
  const mentions: DelegationMention[] = [];
  const workflows: WorkflowMention[] = [];
  const seenAgents = new Set<string>();
  const seenWorkflows = new Set<string>();
  let lastTextIndex = -1;
  const rewritten = input.map((item, index): JsonValue => {
    if (!isRecord(item) || item.type !== "text" || typeof item.text !== "string") return item;
    lastTextIndex = index;
    const workflowResult = stripWorkflowMentions(item.text);
    const agentResult = stripDelegationMentions(workflowResult.text);
    for (const wf of workflowResult.mentions) {
      if (seenWorkflows.has(wf.workflowId)) continue;
      seenWorkflows.add(wf.workflowId);
      workflows.push(wf);
    }
    for (const mention of agentResult.mentions) {
      if (seenAgents.has(mention.harnessId)) continue;
      seenAgents.add(mention.harnessId);
      mentions.push(mention);
    }
    return workflowResult.mentions.length === 0 && agentResult.mentions.length === 0
      ? item
      : ({ ...item, text: agentResult.text } as JsonObject);
  });
  if (mentions.length === 0 && workflows.length === 0) return null;

  const target = rewritten[lastTextIndex];
  if (isRecord(target) && typeof target.text === "string") {
    rewritten[lastTextIndex] = {
      ...target,
      text: appendInstructions(target.text, mentions, workflows),
    } as JsonObject;
  }
  const hasSkill = rewritten.some(
    (item) => isRecord(item) && item.type === "skill" && item.name === skill?.name,
  );
  if (skill && !hasSkill) rewritten.push({ type: "skill", name: skill.name, path: skill.path });
  return rewritten;
}
