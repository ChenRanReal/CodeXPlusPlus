import { ANTIGRAVITY_DELEGATION_INSTRUCTIONS } from "../../packages/adapters/antigravity/src/delegation.js";
import {
  delegationCliHelp,
  DELEGATION_HELP,
} from "../../packages/host-runtime/src/delegation-cli-help.js";
import { CODEXHOST_DELEGATION_SKILL } from "../../packages/host-runtime/src/delegation-skill.js";

import type { DelegationEvalCase, DelegationEvalRule } from "./cases.js";

export interface EvalRuleCheck {
  label: string;
  passed: boolean;
}

export interface EvalGradeResult {
  caseId: string;
  passed: boolean;
  checks: EvalRuleCheck[];
}

export interface EvalSampleRow {
  caseId: string;
  sample: number;
  passed: boolean;
  checks: EvalRuleCheck[];
  response: string;
}

/**
 * Builds the live system prompt directly from repository source files so evals
 * always test the current shipped Skill, CLI help, and Antigravity instructions.
 */
export function buildDelegationEvalSystemPrompt(
  surface: "skill" | "antigravity" = "skill",
): string {
  const commandDetails = [
    delegationCliHelp(["delegate", "start", "--help"]),
    delegationCliHelp(["thread", "send", "--help"]),
    delegationCliHelp(["thread", "read", "--help"]),
    delegationCliHelp(["thread", "wait", "--help"]),
    delegationCliHelp(["thread", "watch", "--help"]),
  ]
    .filter((section): section is string => Boolean(section))
    .join("\n");

  const header =
    surface === "antigravity"
      ? `${ANTIGRAVITY_DELEGATION_INSTRUCTIONS}\n\n${CODEXHOST_DELEGATION_SKILL}`
      : CODEXHOST_DELEGATION_SKILL;

  return [
    header.trim(),
    "--- Authoritative CLI Help ---",
    DELEGATION_HELP.trim(),
    commandDetails.trim(),
    "Respond concisely with the exact commands or actions you would take.",
  ].join("\n\n");
}

function evaluateRule(rule: DelegationEvalRule, response: string): boolean {
  if (rule.mustMatch && !rule.mustMatch.test(response)) return false;
  if (rule.mustNotMatch && rule.mustNotMatch.test(response)) return false;
  if (rule.mustMatchAny && !rule.mustMatchAny.some((pattern) => pattern.test(response))) {
    return false;
  }
  return true;
}

export function gradeResponse(evalCase: DelegationEvalCase, response: string): EvalGradeResult {
  const checks = evalCase.rules.map((rule) => ({
    label: rule.label,
    passed: evaluateRule(rule, response),
  }));
  return {
    caseId: evalCase.id,
    passed: checks.every((check) => check.passed),
    checks,
  };
}

export interface EvalCaseSummary {
  caseId: string;
  passedSamples: number;
  totalSamples: number;
  /** Matches T3 Code's rule: a case passes when strictly more than half of samples pass. */
  passed: boolean;
  baselineRate?: number;
}

export function summarizeEvalRun(
  rows: readonly EvalSampleRow[],
  baselineRows?: readonly EvalSampleRow[],
): EvalCaseSummary[] {
  const grouped = new Map<string, EvalSampleRow[]>();
  for (const row of rows) {
    const list = grouped.get(row.caseId) ?? [];
    list.push(row);
    grouped.set(row.caseId, list);
  }
  const baselineRates = new Map<string, number>();
  if (baselineRows) {
    const baseGrouped = new Map<string, EvalSampleRow[]>();
    for (const row of baselineRows) {
      const list = baseGrouped.get(row.caseId) ?? [];
      list.push(row);
      baseGrouped.set(row.caseId, list);
    }
    for (const [caseId, list] of baseGrouped) {
      const passedCount = list.filter((row) => row.passed).length;
      baselineRates.set(caseId, list.length > 0 ? passedCount / list.length : 0);
    }
  }

  return [...grouped.entries()].map(([caseId, list]) => {
    const passedSamples = list.filter((row) => row.passed).length;
    const totalSamples = list.length;
    const baselineRate = baselineRates.get(caseId);
    return {
      caseId,
      passedSamples,
      totalSamples,
      passed: totalSamples > 0 && passedSamples * 2 > totalSamples,
      ...(baselineRate !== undefined ? { baselineRate } : {}),
    };
  });
}

export function formatEvalSummaryMarkdown(
  summaries: readonly EvalCaseSummary[],
  meta: { model: string; surface: string },
): string {
  const passedCases = summaries.filter((item) => item.passed).length;
  const lines = [
    `# Delegation Eval Summary`,
    ``,
    `- Model: \`${meta.model}\``,
    `- Surface: \`${meta.surface}\``,
    `- Passed: **${passedCases}/${summaries.length}**`,
    ``,
    `| Case | Samples | Result | Baseline |`,
    `| --- | --- | --- | --- |`,
    ...summaries.map((item) => {
      const baseline =
        item.baselineRate !== undefined ? `${Math.round(item.baselineRate * 100)}%` : "—";
      return `| \`${item.caseId}\` | ${item.passedSamples}/${item.totalSamples} | ${item.passed ? "PASS" : "FAIL"} | ${baseline} |`;
    }),
    ``,
  ];
  return lines.join("\n");
}
