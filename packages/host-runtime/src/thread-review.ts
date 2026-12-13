import { DelegationControlError } from "./delegation-types.js";

const NOTE_MAX = 2_000;
const NOTES_MAX = 40;
const CHECKS_MAX = 20;

/** One line-anchored review note, Orca-style batched into a single Turn. */
export interface ReviewLineNote {
  path: string;
  /** 1-based line number in the file. */
  line: number;
  note: string;
}

export interface CiCheckFailure {
  name: string;
  summary?: string;
  url?: string;
}

export interface ThreadReviewApi {
  /** Sends every note in one Turn so the agent answers the batch together. */
  notes(input: { threadId: string; notes: ReviewLineNote[] }): Promise<{ threadId: string }>;
  /**
   * Hands a CI failure back and asks the agent to propose a fix plan first.
   * The Host does not auto-apply anything; the agent must wait for confirmation.
   */
  ci(input: { threadId: string; checks: CiCheckFailure[]; context?: string }): Promise<{
    threadId: string;
  }>;
}

export interface ThreadReviewOptions {
  send: (threadId: string, text: string) => Promise<unknown>;
}

function invalid(message: string): DelegationControlError {
  return new DelegationControlError("INVALID_ARGUMENT", message);
}

function cleanPath(value: string): string {
  const trimmed = value.trim().replace(/\\/gu, "/");
  if (!trimmed) throw invalid("path is required");
  if (trimmed.length > 512) throw invalid("path is too long");
  return trimmed;
}

function cleanNote(value: string): string {
  const trimmed = value.trim().replace(/\s+/gu, " ");
  if (!trimmed) throw invalid("note is required");
  if (trimmed.length > NOTE_MAX) throw invalid(`note must be at most ${NOTE_MAX} characters`);
  return trimmed;
}

/** Builds the single prompt that carries every line note. */
export function buildReviewNotesPrompt(notes: readonly ReviewLineNote[]): string {
  if (notes.length === 0) throw invalid("at least one note is required");
  if (notes.length > NOTES_MAX) throw invalid(`at most ${NOTES_MAX} notes per batch`);
  const lines = notes.map((entry, index) => {
    const path = cleanPath(entry.path);
    if (!Number.isInteger(entry.line) || entry.line < 1)
      throw invalid(`notes[${String(index)}].line must be a positive integer`);
    return `${String(index + 1)}. ${path}:${String(entry.line)} — ${cleanNote(entry.note)}`;
  });
  return [
    "Review feedback on the current diff. Address every note in one reply.",
    "For each note: say whether you agree, what you will change (file and line), or why you will not.",
    "Do not start unrelated refactors. Prefer the smallest change that answers the notes.",
    "",
    "Notes:",
    ...lines,
  ].join("\n");
}

/**
 * CI handback prompt. Ask-then-fix: the agent must propose a plan and wait
 * before editing, matching the Orca-style confirmation loop.
 */
export function buildCiFailurePrompt(checks: readonly CiCheckFailure[], context?: string): string {
  if (checks.length === 0) throw invalid("at least one failed check is required");
  if (checks.length > CHECKS_MAX) throw invalid(`at most ${CHECKS_MAX} checks per handback`);
  const lines = checks.map((check, index) => {
    const name = check.name.trim();
    if (!name) throw invalid(`checks[${String(index)}].name is required`);
    const parts = [`${String(index + 1)}. ${name}`];
    if (check.summary?.trim()) parts.push(`   Summary: ${check.summary.trim().slice(0, 2_000)}`);
    if (check.url?.trim()) parts.push(`   URL: ${check.url.trim()}`);
    return parts.join("\n");
  });
  const sections = [
    "Continuous integration reported failures for this work.",
    "Do not edit files or push commits yet.",
    "First reply with:",
    "1. Which failures are real regressions caused by this change.",
    "2. A concrete fix plan naming files and checks to re-run.",
    "3. Anything that looks flaky or unrelated and should be ignored.",
    "Then stop and wait for confirmation before applying the fix.",
    "",
    "Failed checks:",
    ...lines,
  ];
  if (context?.trim()) {
    sections.push("", "Additional context:", context.trim().slice(0, 4_000));
  }
  return sections.join("\n");
}

/**
 * Turns batched line notes and CI failures into Turns on an existing Thread.
 * Composition only — the Host does not own a diff viewer or CI poller.
 */
export class ThreadReviewService implements ThreadReviewApi {
  readonly #send: ThreadReviewOptions["send"];

  constructor(options: ThreadReviewOptions) {
    this.#send = options.send;
  }

  async notes(input: { threadId: string; notes: ReviewLineNote[] }): Promise<{ threadId: string }> {
    const threadId = input.threadId.trim();
    if (!threadId) throw invalid("threadId is required");
    await this.#send(threadId, buildReviewNotesPrompt(input.notes));
    return { threadId };
  }

  async ci(input: {
    threadId: string;
    checks: CiCheckFailure[];
    context?: string;
  }): Promise<{ threadId: string }> {
    const threadId = input.threadId.trim();
    if (!threadId) throw invalid("threadId is required");
    await this.#send(threadId, buildCiFailurePrompt(input.checks, input.context));
    return { threadId };
  }
}
