import { mkdir, open, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

import {
  WORKFLOW_RUN_LIMIT,
  WORKFLOW_TEMPLATE_LIMIT,
  workflowRunSchema,
  workflowTemplateSchema,
  type WorkflowRun,
  type WorkflowTemplate,
} from "@codexhost/shared-contracts";

import { replaceFile } from "./atomic-replace.js";
import { codexhostDataDirectory } from "./external-clients.js";

export interface DelegationWorkflowStore {
  loadTemplates(): Promise<WorkflowTemplate[]>;
  saveTemplates(templates: readonly WorkflowTemplate[]): Promise<void>;
  loadRuns(): Promise<WorkflowRun[]>;
  saveRuns(runs: readonly WorkflowRun[]): Promise<void>;
}

/** Durably replaces Host-owned JSON state. */
export async function writeJsonAtomically(filePath: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tempPath = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${randomUUID()}.tmp`,
  );
  const handle = await open(tempPath, "wx", 0o600);
  try {
    await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await replaceFile(tempPath, filePath);
  } finally {
    await rm(tempPath, { force: true });
  }
}

async function readJsonArray(
  filePath: string,
  diagnose?: (error: unknown) => void,
): Promise<unknown[]> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    diagnose?.(error);
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    diagnose?.(error);
    return [];
  }
}

export function defaultDelegationWorkflowDirectory(environment: NodeJS.ProcessEnv): string {
  return path.join(codexhostDataDirectory(environment), "delegation-workflows");
}

export class FileDelegationWorkflowStore implements DelegationWorkflowStore {
  readonly #templatesFile: string;
  readonly #runsFile: string;
  readonly #diagnose: ((error: unknown) => void) | undefined;

  constructor(directory: string, diagnose?: (error: unknown) => void) {
    this.#templatesFile = path.join(directory, "templates.json");
    this.#runsFile = path.join(directory, "runs.json");
    this.#diagnose = diagnose;
  }

  async loadTemplates(): Promise<WorkflowTemplate[]> {
    const entries = await readJsonArray(this.#templatesFile, this.#diagnose);
    const valid: WorkflowTemplate[] = [];
    for (const entry of entries) {
      const parsed = workflowTemplateSchema.safeParse(entry);
      if (parsed.success) valid.push(parsed.data);
      else this.#diagnose?.(`Skipping invalid workflow template: ${parsed.error.message}`);
    }
    return valid.slice(0, WORKFLOW_TEMPLATE_LIMIT);
  }

  async saveTemplates(templates: readonly WorkflowTemplate[]): Promise<void> {
    await writeJsonAtomically(this.#templatesFile, templates.slice(0, WORKFLOW_TEMPLATE_LIMIT));
  }

  async loadRuns(): Promise<WorkflowRun[]> {
    const entries = await readJsonArray(this.#runsFile, this.#diagnose);
    const valid: WorkflowRun[] = [];
    for (const entry of entries) {
      const parsed = workflowRunSchema.safeParse(entry);
      if (parsed.success) valid.push(parsed.data);
      else this.#diagnose?.(`Skipping invalid workflow run: ${parsed.error.message}`);
    }
    return valid.slice(0, WORKFLOW_RUN_LIMIT);
  }

  async saveRuns(runs: readonly WorkflowRun[]): Promise<void> {
    await writeJsonAtomically(this.#runsFile, runs.slice(0, WORKFLOW_RUN_LIMIT));
  }
}

export class MemoryDelegationWorkflowStore implements DelegationWorkflowStore {
  #templates: WorkflowTemplate[] = [];
  #runs: WorkflowRun[] = [];

  async loadTemplates(): Promise<WorkflowTemplate[]> {
    return structuredClone(this.#templates);
  }

  async saveTemplates(templates: readonly WorkflowTemplate[]): Promise<void> {
    this.#templates = structuredClone([...templates]);
  }

  async loadRuns(): Promise<WorkflowRun[]> {
    return structuredClone(this.#runs);
  }

  async saveRuns(runs: readonly WorkflowRun[]): Promise<void> {
    this.#runs = structuredClone([...runs]);
  }
}
