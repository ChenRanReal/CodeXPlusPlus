import { describe, expect, it } from "vitest";

import {
  rewriteDelegationMentionInput,
  rewriteDelegationMentionText,
} from "../src/delegation-mention-rewrite.js";

const skill = {
  name: "codexplus-delegation",
  path: "/home/u/.agents/skills/codexplus-delegation/SKILL.md",
};
const link = "[@Claude Code](subagent://codexplus.claude-code)";

describe("delegation mention rewrite", () => {
  it("forwards native input untouched without a carrier", () => {
    expect(rewriteDelegationMentionInput([{ type: "text", text: "hello" }], skill)).toBeNull();
  });

  it("replaces the carrier, adds an explicit instruction and the native Skill item", () => {
    const image = { type: "localImage", path: "/tmp/a.png" };
    const rewritten = rewriteDelegationMentionInput(
      [{ type: "text", text: `${link} review this change` }, image],
      skill,
    );
    expect(rewritten).toHaveLength(3);
    const [text, second, third] = rewritten ?? [];
    expect(second).toEqual(image);
    expect(third).toEqual({ type: "skill", ...skill });
    const body = (text as { text: string }).text;
    expect(body.startsWith("@Claude Code review this change\n\n[codexplus delegation]")).toBe(true);
    expect(body).toContain("Harness `claude-code`");
    expect(body).not.toContain("subagent://");
  });

  it("falls back to the text instruction when the managed Skill is unavailable", () => {
    const rewritten = rewriteDelegationMentionInput([{ type: "text", text: link }], null);
    expect(rewritten).toHaveLength(1);
    expect((rewritten?.[0] as { text: string }).text).toMatch(
      /^@Claude Code\n\n\[codexplus delegation\]/u,
    );
  });

  it("does not attach the Skill twice", () => {
    const rewritten = rewriteDelegationMentionInput(
      [
        { type: "text", text: link },
        { type: "skill", ...skill },
      ],
      skill,
    );
    expect(rewritten?.filter((item) => (item as { type: string }).type === "skill")).toHaveLength(
      1,
    );
  });

  it("rewrites External Harness text", () => {
    const text = rewriteDelegationMentionText(`${link} fix the test`);
    expect(text).toContain("@Claude Code fix the test");
    expect(text).toContain("codexplus-delegation");
    expect(text).toContain("through the executable in CODEXPLUS_CLI_PATH");
    expect(text).not.toContain("`codexplus delegate");
    expect(rewriteDelegationMentionText("plain")).toBe("plain");
  });

  it("rewrites sequential workflow mention carriers to workflow run instructions", () => {
    const wf = "[@Plan Pipeline](subagent://codexplus-workflow.plan-implement-test-accept)";
    const rewritten = rewriteDelegationMentionInput(
      [{ type: "text", text: `${wf} add CSV export` }],
      skill,
    );
    expect(rewritten).toHaveLength(2);
    const body = (rewritten?.[0] as { text: string }).text;
    expect(body).toContain("#Plan Pipeline add CSV export");
    expect(body).toContain("[codexplus workflow]");
    expect(body).toContain("workflow run --template plan-implement-test-accept");
    expect(body).toContain("Do NOT call `delegate start` for individual stages yourself");
    expect(body).not.toContain("subagent://");
  });

  it("avoids forcing parallel fan-out when multiple Harnesses are mentioned sequentially", () => {
    const text = rewriteDelegationMentionText(
      "[@Cursor](subagent://codexplus.cursor-cli) implement, then [@WorkBuddy](subagent://codexplus.workbuddy) test",
    );
    expect(text).toContain("DO NOT launch all Harnesses in parallel");
    expect(text).toContain("workflow run --spec-file");
  });
});
