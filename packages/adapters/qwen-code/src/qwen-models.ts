import type {
  HarnessModelCatalog,
  HarnessModelRef,
  HarnessPermissionModeId,
  HarnessSessionState,
} from "@codexhost/harness-adapter";
import {
  catalogModelForRef,
  harnessModelRefSchema,
  harnessThinkingOptionIdSchema,
  type HarnessThinkingOptionId,
} from "@codexhost/shared-contracts";
import type { EffortTier } from "@qwen-code/sdk";

const EFFORT_LABELS = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
} satisfies Record<EffortTier, string>;
const THINKING_OPTIONS = Object.entries(EFFORT_LABELS).map(([id, label]) => ({
  id: harnessThinkingOptionIdSchema.parse(id),
  label,
}));

export function isQwenCodeEffort(id: string): id is EffortTier {
  return Object.hasOwn(EFFORT_LABELS, id);
}

export interface QwenCodeModelState {
  catalog: HarnessModelCatalog;
  currentModel: HarnessModelRef;
  contextWindowTokensByModel: ReadonlyMap<string, number>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonBlank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function legacyAliasBase(id: string): string {
  return id.replace(/[^A-Za-z0-9._~-]/gu, "-").replace(/^-+|-+$/gu, "") || "qwen-model";
}

export function normalizeStoredQwenCodeModelRef(
  ref: HarnessModelRef,
  catalog: HarnessModelCatalog,
): HarnessModelRef | undefined {
  if (ref.serviceTier) return undefined;
  const matches = catalog.models.filter(
    ({ ref: candidate }) => !candidate.serviceTier && legacyAliasBase(candidate.id) === ref.id,
  );
  return matches.length === 1 ? matches[0]?.ref : undefined;
}

export function parseQwenCodeModelState(value: unknown): QwenCodeModelState | null {
  if (
    !isRecord(value) ||
    typeof value.currentModelId !== "string" ||
    !Array.isArray(value.availableModels)
  ) {
    return null;
  }
  const contextWindowTokensByModel = new Map<string, number>();
  const models: HarnessModelCatalog["models"] = [];
  const thinkingIds = new Set<HarnessThinkingOptionId>();
  const seenNativeModelIds = new Set<string>();
  let currentModel: HarnessModelRef | null = null;
  let defaultThinkingOptionId: HarnessThinkingOptionId | undefined;
  for (const candidate of value.availableModels) {
    if (!isRecord(candidate) || !nonBlank(candidate.name)) continue;
    const ref = harnessModelRefSchema.safeParse({ id: candidate.modelId });
    if (!ref.success || seenNativeModelIds.has(ref.data.id)) continue;
    seenNativeModelIds.add(ref.data.id);
    const metadata = isRecord(candidate._meta) ? candidate._meta : {};
    if (
      typeof metadata.contextLimit === "number" &&
      Number.isSafeInteger(metadata.contextLimit) &&
      metadata.contextLimit > 0
    ) {
      contextWindowTokensByModel.set(ref.data.id, metadata.contextLimit);
    }
    const reasoning = isRecord(metadata.reasoning) ? metadata.reasoning : {};
    const nativeEfforts = reasoning.efforts;
    const supported = Array.isArray(nativeEfforts)
      ? THINKING_OPTIONS.filter(({ id }) => nativeEfforts.includes(id)).map(({ id }) => id)
      : [];
    for (const id of supported) thinkingIds.add(id);
    models.push({
      ref: ref.data,
      label: candidate.name,
      supportedThinkingOptionIds: supported,
    });
    if (candidate.modelId === value.currentModelId) {
      currentModel = ref.data;
      defaultThinkingOptionId = supported.find((id) => id === reasoning.defaultEffort);
    }
  }
  if (!currentModel) return null;
  return {
    currentModel,
    contextWindowTokensByModel,
    catalog: {
      models,
      defaultModel: currentModel,
      thinkingOptions: THINKING_OPTIONS.filter(({ id }) => thinkingIds.has(id)),
      ...(defaultThinkingOptionId ? { defaultThinkingOptionId } : {}),
    },
  };
}

export function qwenCodeThinkingOptions(modelState: QwenCodeModelState, model: HarnessModelRef) {
  const ids = catalogModelForRef(modelState.catalog, model)?.supportedThinkingOptionIds;
  return modelState.catalog.thinkingOptions.filter(({ id }) => ids?.includes(id));
}

export function stateForQwenCodeModel(
  modelState: QwenCodeModelState,
  nativeState: Pick<HarnessSessionState, "nativeRef">,
  model = modelState.currentModel,
  permissionModeId?: HarnessPermissionModeId,
  thinkingOptionId?: HarnessThinkingOptionId,
): HarnessSessionState {
  return {
    ...nativeState,
    effectiveModel: model,
    availableThinkingOptions: qwenCodeThinkingOptions(modelState, model),
    ...(thinkingOptionId ? { effectiveThinkingOptionId: thinkingOptionId } : {}),
    ...(permissionModeId ? { effectivePermissionModeId: permissionModeId } : {}),
  };
}
