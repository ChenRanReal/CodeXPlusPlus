import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { DELEGATION_EVAL_CASES } from "./cases.js";
import {
  buildDelegationEvalSystemPrompt,
  formatEvalSummaryMarkdown,
  gradeResponse,
  summarizeEvalRun,
  type EvalSampleRow,
} from "./grader.js";

function parseArgs(argv: readonly string[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token?.startsWith("--")) continue;
    const eq = token.indexOf("=");
    if (eq >= 0) {
      result[token.slice(2, eq)] = token.slice(eq + 1);
    } else if (argv[i + 1] && !argv[i + 1]?.startsWith("--")) {
      result[token.slice(2)] = argv[i + 1] as string;
      i += 1;
    } else {
      result[token.slice(2)] = "true";
    }
  }
  return result;
}

async function callOpenAiCompatible(input: {
  url: string;
  apiKey: string;
  model: string;
  system: string;
  user: string;
}): Promise<string> {
  const response = await fetch(input.url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${input.apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: input.model,
      temperature: 0.2,
      messages: [
        { role: "system", content: input.system },
        { role: "user", content: input.user },
      ],
    }),
  });
  if (!response.ok) {
    throw new Error(`Eval model request failed (${response.status}): ${await response.text()}`);
  }
  const body = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return body.choices?.[0]?.message?.content ?? "";
}

async function loadJsonl(filePath: string): Promise<EvalSampleRow[]> {
  const raw = await readFile(filePath, "utf8");
  return raw
    .split(/\r?\n/u)
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as EvalSampleRow);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const outDir = args.out;
  if (!outDir) {
    console.error(
      "Usage: run.ts --out <dir> [--model <id>] [--surface skill|antigravity] [--case <id1,id2>] [--samples <n>] [--baseline <results.jsonl>]",
    );
    process.exitCode = 1;
    return;
  }
  const apiUrl =
    args["api-url"] ?? process.env.EVAL_API_URL ?? "https://api.openai.com/v1/chat/completions";
  const apiKey = process.env.EVAL_API_KEY ?? process.env.OPENAI_API_KEY;
  const model = args.model ?? process.env.EVAL_MODEL;
  if (!apiKey || !model) {
    console.error("Set EVAL_API_KEY (or OPENAI_API_KEY) and EVAL_MODEL (or --model).");
    process.exitCode = 1;
    return;
  }
  const surface = args.surface === "antigravity" ? "antigravity" : "skill";
  const samples = Math.max(1, Number(args.samples ?? "3") || 3);
  const selectedIds = args.case ? new Set(args.case.split(",").map((id) => id.trim())) : null;
  const cases = selectedIds
    ? DELEGATION_EVAL_CASES.filter((entry) => selectedIds.has(entry.id))
    : DELEGATION_EVAL_CASES;

  const systemPrompt = buildDelegationEvalSystemPrompt(surface);
  const rows: EvalSampleRow[] = [];

  for (const evalCase of cases) {
    for (let sample = 1; sample <= samples; sample += 1) {
      const response = await callOpenAiCompatible({
        url: apiUrl,
        apiKey,
        model,
        system: systemPrompt,
        user: evalCase.userPrompt,
      });
      const grade = gradeResponse(evalCase, response);
      rows.push({
        caseId: evalCase.id,
        sample,
        passed: grade.passed,
        checks: grade.checks,
        response,
      });
    }
  }

  const baseline = args.baseline ? await loadJsonl(args.baseline) : undefined;
  const summaries = summarizeEvalRun(rows, baseline);
  const markdown = formatEvalSummaryMarkdown(summaries, { model, surface });

  await mkdir(outDir, { recursive: true });
  await writeFile(
    path.join(outDir, "results.jsonl"),
    `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`,
    "utf8",
  );
  await writeFile(path.join(outDir, "summary.md"), markdown, "utf8");
  console.log(markdown);
  if (summaries.some((item) => !item.passed)) {
    process.exitCode = 1;
  }
}

void main();
