import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import type { HarnessAdapter, OpenSessionInput } from "@codexhost/harness-adapter";
import {
  harnessModelCatalogSchema,
  type HarnessModelCatalog,
  type HarnessModelSource,
  type HarnessModelSourceId,
} from "@codexhost/shared-contracts";

import { DELEGATION_THREAD_ID_ENV } from "./delegation-types.js";

const ANTHROPIC_HARNESSES = new Set(["claude-code"]);
const BLANK_ANTHROPIC_ENV = {
  ANTHROPIC_BASE_URL: "",
  ANTHROPIC_API_KEY: "",
  ANTHROPIC_AUTH_TOKEN: "",
} as const;

export interface LocalModelSourceView {
  id: string;
  signedIn: boolean;
  baseUrl?: string;
  apiKey?: string;
  models: readonly { id: string; name: string }[];
}

interface StoredHarnessSources {
  formatVersion: 1;
  selections: Record<string, HarnessModelSourceId>;
  threads: Record<string, HarnessModelSourceId>;
}

export interface AppliedHarnessSource {
  env: Record<string, string>;
  catalog?: HarnessModelCatalog;
}

/**
 * Per-agent model source. Official is the default. A local proxy is listed only when its wire
 * protocol matches the agent and the account is signed in. Claude Code also gets that choice
 * written into its user settings, and a Thread keeps the source it was created with.
 */
export class HarnessModelSourceStore {
  readonly #file: string;
  readonly #backupFile: string;
  readonly #sources: () => { providers: readonly LocalModelSourceView[] };
  #applier: HarnessAdapter["applyModelSourceEnv"] | undefined;
  #state: StoredHarnessSources | undefined;
  #loading: Promise<void> | undefined;
  #mtime = 0;

  constructor(options: {
    directory: string;
    sources: () => { providers: readonly LocalModelSourceView[] };
  }) {
    this.#file = path.join(options.directory, "harness-sources.json");
    this.#backupFile = path.join(options.directory, "claude-settings-backup.json");
    this.#sources = options.sources;
  }

  async get(harnessId: string): Promise<HarnessModelSource> {
    const state = await this.#ready();
    const options = this.#options(harnessId);
    const saved = state.selections[harnessId];
    return {
      sourceId: saved && options.some((option) => option.id === saved) ? saved : "official",
      options,
    };
  }

  async set(harnessId: string, sourceId: HarnessModelSourceId): Promise<HarnessModelSource> {
    const state = await this.#ready();
    const options = this.#options(harnessId);
    if (!options.some((option) => option.id === sourceId)) {
      throw new Error("这个 Agent 现在不能使用该模型来源");
    }
    state.selections[harnessId] = sourceId;
    await this.#save(state);
    await this.#publish(harnessId, sourceId);
    return { sourceId, options };
  }

  /** Re-apply a saved Claude Code choice after the adapter is loaded. */
  async syncConfigured(harnessId: string): Promise<void> {
    const state = await this.#ready();
    const selected = state.selections[harnessId];
    if (selected === "trae-cn" || selected === "official") await this.#publish(harnessId, selected);
  }

  async choiceForOpen(harnessId: string, input: OpenSessionInput): Promise<AppliedHarnessSource> {
    if (!ANTHROPIC_HARNESSES.has(harnessId)) return { env: {} };
    const state = await this.#ready();
    const threadId = input.environment?.[DELEGATION_THREAD_ID_ENV];
    const keepsThread = input.kind === "resume" || input.kind === "rollbackLastTurn";
    const remembered = threadId ? state.threads[threadId] : undefined;
    const selected = keepsThread
      ? remembered === "trae-cn" || remembered === "official"
        ? remembered
        : "unset"
      : this.#active(harnessId, state);
    if (!keepsThread && threadId && selected !== "unset") {
      state.threads[threadId] = selected;
      await this.#save(state);
    }
    return this.#applied(selected);
  }

  async catalogOverlay(
    harnessId: string,
    native: HarnessModelCatalog,
  ): Promise<HarnessModelCatalog | undefined> {
    await this.#ready();
    if (!ANTHROPIC_HARNESSES.has(harnessId) || this.#state?.selections[harnessId] !== "trae-cn") {
      return undefined;
    }
    const proxy = this.#proxy();
    return proxy ? proxyCatalog(proxy, native) : undefined;
  }

  bind(harnessId: string, adapter: HarnessAdapter): HarnessAdapter {
    if (!ANTHROPIC_HARNESSES.has(harnessId)) return adapter;
    if (adapter.applyModelSourceEnv) this.#applier = adapter.applyModelSourceEnv.bind(adapter);
    const open = adapter.open.bind(adapter);
    const inspect = adapter.inspect.bind(adapter);
    adapter.open = async (input) => {
      const choice = await this.choiceForOpen(harnessId, input);
      const environment = { ...(input.environment ?? {}), ...choice.env };
      const opened = await open({
        ...input,
        ...(input.environment || Object.keys(choice.env).length > 0 ? { environment } : {}),
      });
      if (opened.ok && choice.catalog) {
        (opened.value as { modelCatalog?: () => HarnessModelCatalog }).modelCatalog = () =>
          choice.catalog as HarnessModelCatalog;
      }
      return opened;
    };
    adapter.inspect = async (input) => {
      const inspection = await inspect(input);
      if (inspection.status !== "ready") return inspection;
      const catalog = await this.catalogOverlay(harnessId, inspection.catalog);
      return catalog ? { ...inspection, catalog } : inspection;
    };
    return adapter;
  }

  async #publish(harnessId: string, sourceId: HarnessModelSourceId): Promise<void> {
    if (!this.#applier || harnessId !== "claude-code") return;
    if (sourceId === "trae-cn") {
      const proxy = this.#proxy();
      if (!proxy?.baseUrl || !proxy.apiKey) return;
      await this.#applier(
        {
          ANTHROPIC_BASE_URL: proxy.baseUrl,
          ANTHROPIC_API_KEY: proxy.apiKey,
          ANTHROPIC_AUTH_TOKEN: proxy.apiKey,
        },
        this.#backupFile,
      );
      return;
    }
    await this.#applier(null, this.#backupFile);
  }

  #options(harnessId: string): HarnessModelSource["options"] {
    const options: HarnessModelSource["options"] = [{ id: "official" }];
    if (ANTHROPIC_HARNESSES.has(harnessId) && this.#proxy()) options.push({ id: "trae-cn" });
    return options;
  }

  #active(harnessId: string, state: StoredHarnessSources): "unset" | HarnessModelSourceId {
    const saved = state.selections[harnessId];
    if (saved === "trae-cn" && this.#proxy()) return "trae-cn";
    if (saved === "official" || saved === "trae-cn") return "official";
    return "unset";
  }

  #applied(sourceId: "unset" | HarnessModelSourceId): AppliedHarnessSource {
    if (sourceId === "unset") return { env: {} };
    if (sourceId === "official") return { env: { ...BLANK_ANTHROPIC_ENV } };
    const proxy = this.#proxy();
    if (!proxy?.baseUrl || !proxy.apiKey) return { env: { ...BLANK_ANTHROPIC_ENV } };
    const catalog = proxyCatalog(proxy, undefined);
    return {
      env: {
        ANTHROPIC_BASE_URL: proxy.baseUrl,
        ANTHROPIC_API_KEY: proxy.apiKey,
        ANTHROPIC_AUTH_TOKEN: proxy.apiKey,
      },
      ...(catalog ? { catalog } : {}),
    };
  }

  #proxy(): LocalModelSourceView | undefined {
    const provider = this.#sources().providers.find((item) => item.id === "trae-cn");
    if (
      !provider?.signedIn ||
      !provider.baseUrl ||
      !provider.apiKey ||
      provider.models.length === 0
    ) {
      return undefined;
    }
    return provider;
  }

  async #load(): Promise<void> {
    try {
      const parsed = JSON.parse(
        await readFile(this.#file, "utf8"),
      ) as Partial<StoredHarnessSources>;
      if (parsed.formatVersion === 1) {
        this.#state = {
          formatVersion: 1,
          selections: recordOf(parsed.selections),
          threads: recordOf(parsed.threads),
        };
        return;
      }
    } catch {
      // A missing file means every agent stays on its official source.
    }
    this.#state = { formatVersion: 1, selections: {}, threads: {} };
  }

  async #save(state: StoredHarnessSources): Promise<void> {
    await mkdir(path.dirname(this.#file), { recursive: true });
    const temporary = `${this.#file}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(state), { mode: 0o600 });
    try {
      await rename(temporary, this.#file);
    } catch {
      await rm(this.#file, { force: true });
      await rename(temporary, this.#file);
    }
    this.#mtime = await this.#modifiedAt();
  }

  async #ready(): Promise<StoredHarnessSources> {
    const modifiedAt = await this.#modifiedAt();
    if (this.#state && (modifiedAt === 0 || modifiedAt === this.#mtime)) return this.#state;
    this.#loading ??= this.#load().finally(() => {
      this.#loading = undefined;
    });
    await this.#loading;
    this.#mtime = modifiedAt;
    return this.#state ?? { formatVersion: 1, selections: {}, threads: {} };
  }

  async #modifiedAt(): Promise<number> {
    try {
      return (await stat(this.#file)).mtimeMs;
    } catch {
      return 0;
    }
  }
}

function recordOf(value: unknown): Record<string, HarnessModelSourceId> {
  if (!value || typeof value !== "object") return {};
  const entries = Object.entries(value).filter(
    (entry): entry is [string, HarnessModelSourceId] =>
      entry[1] === "official" || entry[1] === "trae-cn",
  );
  return Object.fromEntries(entries);
}

function proxyCatalog(
  provider: LocalModelSourceView,
  native: HarnessModelCatalog | undefined,
): HarnessModelCatalog | undefined {
  const models = provider.models.slice(0, 200).flatMap((model) => {
    const id = model.id.trim();
    const label = (model.name.trim() || id).slice(0, 256);
    if (!id || !label) return [];
    return [{ ref: { id }, label }];
  });
  if (models.length === 0) return undefined;
  const parsed = harnessModelCatalogSchema.safeParse({
    models,
    defaultModel: models[0]?.ref,
    thinkingOptions: native?.thinkingOptions ?? [],
    ...(native?.defaultThinkingOptionId
      ? { defaultThinkingOptionId: native.defaultThinkingOptionId }
      : {}),
  });
  return parsed.success ? parsed.data : undefined;
}
