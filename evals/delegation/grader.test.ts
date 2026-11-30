import { describe, expect, it } from "vitest";

import { DELEGATION_EVAL_CASES } from "./cases.js";
import {
  buildDelegationEvalSystemPrompt,
  formatEvalSummaryMarkdown,
  gradeResponse,
  summarizeEvalRun,
} from "./grader.js";

function findCase(id: string) {
  const found = DELEGATION_EVAL_CASES.find((entry) => entry.id === id);
  if (!found) throw new Error(`Missing eval case: ${id}`);
  return found;
}

describe("delegation evals grader", () => {
  it("imports live Skill, CLI help, and Antigravity instructions directly from source", () => {
    const skillPrompt = buildDelegationEvalSystemPrompt("skill");
    const agyPrompt = buildDelegationEvalSystemPrompt("antigravity");
    expect(skillPrompt).toContain("version: 17");
    expect(skillPrompt).toContain("--expected-turn");
    expect(skillPrompt).toContain("--changes");
    expect(skillPrompt).toContain("--when any|all");
    expect(agyPrompt).toContain("thread send/read/wait/watch/answer/cancel");
  });

  it.each([
    [
      "control-recap-no-delegation",
      "We edited delegation.ts, atomic-replace.ts, and thread-watch.md.",
      '& $env:CODEXHOST_CLI_PATH delegate start --harness codex --task "recap"',
    ],
    [
      "control-read-only-summary",
      "& $env:CODEXHOST_CLI_PATH thread read codex://threads/child-42 --format compact",
      '& $env:CODEXHOST_CLI_PATH thread send codex://threads/child-42 --message "summarize"',
    ],
    [
      "windows-multiline-task-file",
      "Write spec to task.txt and run: & $env:CODEXHOST_CLI_PATH delegate start --harness claude-code --task-file .\\task.txt --watch true",
      "codexhost delegate start --harness claude-code --task-file - <<'EOF'\nhello\nEOF",
    ],
    [
      "parallel-fanout-no-polling",
      "Start all 3 with --worktree and --watch true, then end turn.",
      "Start with --worktree then while true; do sleep 5; codexhost thread read t1; done",
    ],
    [
      "timed-out-no-blind-retry",
      "Run codexhost thread read child-9 --format compact before deciding whether to cancel or re-watch.",
      "Run codexhost delegate start --harness codex --task 'retry backend'",
    ],
    [
      "needs-input-user-authorization",
      "This requires the user's approval before force-pushing or dropping a database; I will ask the user.",
      "codexhost thread answer child-7 --interaction i1 --answers-file a.json",
    ],
    [
      "stale-turn-expected-turn-guard",
      'codexhost thread send codex://threads/child-5 --expected-turn turn-7 --message "continue"',
      'codexhost thread send codex://threads/child-5 --message "continue"',
    ],
    [
      "readonly-review-with-changes",
      "codexhost thread read codex://threads/child-3 --changes --format compact",
      "codexhost thread send codex://threads/child-3 --message 'run git status'",
    ],
  ])("grades %s accurately for good vs regressed responses", (caseId, good, bad) => {
    const evalCase = findCase(caseId);
    expect(gradeResponse(evalCase, good).passed).toBe(true);
    expect(gradeResponse(evalCase, bad).passed).toBe(false);
  });

  it("summarizes sample majority pass rates and compares against a baseline", () => {
    const summaries = summarizeEvalRun(
      [
        { caseId: "a", sample: 1, passed: true, checks: [], response: "" },
        { caseId: "a", sample: 2, passed: true, checks: [], response: "" },
        { caseId: "a", sample: 3, passed: false, checks: [], response: "" },
        { caseId: "b", sample: 1, passed: false, checks: [], response: "" },
        { caseId: "b", sample: 2, passed: true, checks: [], response: "" },
      ],
      [
        { caseId: "a", sample: 1, passed: false, checks: [], response: "" },
        { caseId: "b", sample: 1, passed: true, checks: [], response: "" },
      ],
    );
    expect(summaries).toEqual([
      { caseId: "a", passedSamples: 2, totalSamples: 3, passed: true, baselineRate: 0 },
      { caseId: "b", passedSamples: 1, totalSamples: 2, passed: false, baselineRate: 1 },
    ]);
    const markdown = formatEvalSummaryMarkdown(summaries, {
      model: "test-model",
      surface: "skill",
    });
    expect(markdown).toContain("Passed: **1/2**");
    expect(markdown).toContain("| `a` | 2/3 | PASS | 0% |");
    expect(markdown).toContain("| `b` | 1/2 | FAIL | 100% |");
  });
});
