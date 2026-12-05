import type { InitializeResponse } from "@agentclientprotocol/sdk";
import {
  normalizeLegacyBase64ModelRef,
  type HarnessContextWindowOption,
  type HarnessContextWindowOptionId,
  type HarnessModelCatalog,
  type HarnessModelRef,
  type HarnessPermissionModeId,
  type HarnessSessionState,
  type HarnessThinkingOption,
  type HarnessThinkingOptionId,
} from "@codexhost/harness-adapter";
import {
  catalogModelForRef,
  harnessContextWindowOptionIdSchema,
  harnessModelRefSchema,
  harnessThinkingOptionIdSchema,
} from "@codexhost/shared-contracts";

export interface GrokModelState {
  catalog: HarnessModelCatalog;
  currentModel: HarnessModelRef;
  currentThinkingOptionId?: HarnessThinkingOptionId;
  currentContextWindowOptionId?: HarnessContextWindowOptionId;
  contextWindowTokensByModel: ReadonlyMap<string, number>;
  defaultContextWindowTokensByModel: ReadonlyMap<string, number>;
}

export function parseGrokContextWindowTokens(
  id: HarnessContextWindowOptionId | string | undefined,
): number | undefined {
  if (!id || !/^\d+$/u.test(id)) return undefined;
  const tokens = Number(id);
  return Number.isSafeInteger(tokens) && tokens > 0 ? tokens : undefined;
}

function formatGrokContextWindowLabel(tokens: number): string {
  if (tokens >= 1_000_000 && tokens % 1_000_000 === 0) return `${tokens / 1_000_000}M`;
  if (tokens >= 1_000 && tokens % 1_000 === 0) return `${tokens / 1_000}K`;
  return String(tokens);
}

function contextWindowOptionsFromMetadata(
  value: unknown,
): Array<{ id: HarnessContextWindowOptionId; label: string; tokens: number }> {
  if (!Array.isArray(value)) return [];
  const entries = new Map<
    HarnessContextWindowOptionId,
    { id: HarnessContextWindowOptionId; label: string; tokens: number }
  >();
  for (const candidate of value) {
    if (typeof candidate !== "number" || !Number.isSafeInteger(candidate) || candidate <= 0) {
      continue;
    }
    const parsed = harnessContextWindowOptionIdSchema.safeParse(String(candidate));
    if (!parsed.success) continue;
    entries.set(parsed.data, {
      id: parsed.data,
      label: formatGrokContextWindowLabel(candidate),
      tokens: candidate,
    });
  }
  return [...entries.values()].sort((a, b) => a.tokens - b.tokens);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonBlank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function normalizeStoredGrokModelRef(
  ref: HarnessModelRef,
  catalog: HarnessModelCatalog,
): HarnessModelRef | undefined {
  return normalizeLegacyBase64ModelRef(ref, catalog, "grok-model-v1.");
}

function thinkingOptions(value: unknown): HarnessThinkingOption[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const options: HarnessThinkingOption[] = [];
  for (const candidate of value) {
    if (!isRecord(candidate) || !nonBlank(candidate.label)) continue;
    const id = harnessThinkingOptionIdSchema.safeParse(candidate.id ?? candidate.value);
    if (!id.success || seen.has(id.data)) continue;
    seen.add(id.data);
    options.push({ id: id.data, label: candidate.label });
  }
  return options;
}

export function parseGrokModelState(value: unknown): GrokModelState | null {
  if (
    !isRecord(value) ||
    typeof value.currentModelId !== "string" ||
    !Array.isArray(value.availableModels)
  ) {
    return null;
  }
  let currentModel: HarnessModelRef;
  try {
    currentModel = harnessModelRefSchema.parse({ id: value.currentModelId });
  } catch {
    return null;
  }

  const allThinking = new Map<string, HarnessThinkingOption>();
  const allContextWindows = new Map<
    string,
    { id: HarnessContextWindowOptionId; label: string; tokens: number }
  >();
  const contextWindowTokensByModel = new Map<string, number>();
  const defaultContextWindowTokensByModel = new Map<string, number>();
  const models: HarnessModelCatalog["models"] = [];
  let currentThinkingOptionId: HarnessThinkingOptionId | undefined;
  let currentContextWindowOptionId: HarnessContextWindowOptionId | undefined;
  let defaultContextWindowOptionId: HarnessContextWindowOptionId | undefined;
  for (const candidate of value.availableModels) {
    if (!isRecord(candidate) || !nonBlank(candidate.name)) continue;
    let ref: HarnessModelRef;
    try {
      ref = harnessModelRefSchema.parse({ id: candidate.modelId });
    } catch {
      continue;
    }
    const metadata = isRecord(candidate._meta) ? candidate._meta : {};
    const options = thinkingOptions(metadata.reasoningEfforts);
    const contextWindows = contextWindowOptionsFromMetadata(metadata.contextWindows);
    for (const option of contextWindows) allContextWindows.set(option.id, option);
    if (Array.isArray(metadata.contextWindows) && metadata.contextWindows.includes(500_000)) {
      defaultContextWindowTokensByModel.set(ref.id, 500_000);
    }
    if (
      typeof metadata.totalContextTokens === "number" &&
      Number.isSafeInteger(metadata.totalContextTokens) &&
      metadata.totalContextTokens > 0
    ) {
      contextWindowTokensByModel.set(ref.id, metadata.totalContextTokens);
    }
    for (const option of options) allThinking.set(option.id, option);
    if (candidate.modelId === value.currentModelId) {
      if (nonBlank(metadata.reasoningEffort)) {
        const parsed = harnessThinkingOptionIdSchema.safeParse(metadata.reasoningEffort);
        if (parsed.success && options.some(({ id }) => id === parsed.data)) {
          currentThinkingOptionId = parsed.data;
        }
      }
      if (contextWindows.length > 0) {
        const preferredDefault = defaultContextWindowTokensByModel.get(ref.id);
        const total = contextWindowTokensByModel.get(ref.id);
        const matched =
          (preferredDefault !== undefined
            ? contextWindows.find(({ tokens }) => tokens === preferredDefault)?.id
            : undefined) ??
          (total !== undefined
            ? contextWindows.find(({ tokens }) => tokens === total)?.id
            : undefined) ??
          contextWindows[0]?.id;
        if (matched) {
          currentContextWindowOptionId = matched;
          defaultContextWindowOptionId = matched;
        }
      }
    }
    models.push({
      ref,
      label: candidate.name,
      ...(options.length > 0 ? { supportedThinkingOptionIds: options.map(({ id }) => id) } : {}),
      ...(contextWindows.length > 0
        ? { supportedContextWindowOptionIds: contextWindows.map(({ id }) => id) }
        : {}),
    });
  }
  if (!models.some(({ ref }) => ref.id === currentModel.id)) return null;
  const options = [...allThinking.values()];
  const contextWindowOptions: HarnessContextWindowOption[] = [...allContextWindows.values()]
    .sort((a, b) => a.tokens - b.tokens)
    .map(({ id, label }) => ({ id, label }));
  return {
    currentModel,
    contextWindowTokensByModel,
    defaultContextWindowTokensByModel,
    ...(currentThinkingOptionId ? { currentThinkingOptionId } : {}),
    ...(currentContextWindowOptionId ? { currentContextWindowOptionId } : {}),
    catalog: {
      models,
      defaultModel: currentModel,
      thinkingOptions: options,
      ...(currentThinkingOptionId ? { defaultThinkingOptionId: currentThinkingOptionId } : {}),
      ...(contextWindowOptions.length > 0 ? { contextWindowOptions } : {}),
      ...(defaultContextWindowOptionId ? { defaultContextWindowOptionId } : {}),
    },
  };
}

export function modelStateFromInitialize(response: InitializeResponse): GrokModelState | null {
  return parseGrokModelState(isRecord(response._meta) ? response._meta.modelState : undefined);
}

export function modelStateFromSessionResponse(response: unknown): GrokModelState | null {
  return parseGrokModelState(isRecord(response) ? response.models : undefined);
}

export function stateForGrokModel(
  modelState: GrokModelState,
  nativeState: Pick<HarnessSessionState, "nativeRef">,
  model = modelState.currentModel,
  thinkingOptionId = modelState.currentThinkingOptionId,
  permissionModeId?: HarnessPermissionModeId,
  contextWindowOptionId = modelState.currentContextWindowOptionId,
): HarnessSessionState {
  const selectedModel = model;
  const catalogModel = catalogModelForRef(modelState.catalog, selectedModel);
  const availableThinkingOptions = catalogModel?.supportedThinkingOptionIds?.flatMap((id) => {
    const option = modelState.catalog.thinkingOptions.find((candidate) => candidate.id === id);
    return option ? [option] : [];
  });
  const availableContextWindowOptions = catalogModel?.supportedContextWindowOptionIds?.flatMap(
    (id) => {
      const option = modelState.catalog.contextWindowOptions?.find(
        (candidate) => candidate.id === id,
      );
      return option ? [option] : [];
    },
  );
  const effectiveContextWindowOptionId =
    contextWindowOptionId &&
    availableContextWindowOptions?.some(({ id }) => id === contextWindowOptionId)
      ? contextWindowOptionId
      : undefined;
  return {
    ...nativeState,
    effectiveModel: selectedModel,
    ...(thinkingOptionId ? { effectiveThinkingOptionId: thinkingOptionId } : {}),
    ...(effectiveContextWindowOptionId ? { effectiveContextWindowOptionId } : {}),
    ...(permissionModeId ? { effectivePermissionModeId: permissionModeId } : {}),
    ...(availableThinkingOptions ? { availableThinkingOptions } : {}),
    ...(availableContextWindowOptions && availableContextWindowOptions.length > 0
      ? { availableContextWindowOptions }
      : {}),
  };
}
