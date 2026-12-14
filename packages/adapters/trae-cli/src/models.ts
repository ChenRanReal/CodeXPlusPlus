import type { SessionConfigOption } from "@agentclientprotocol/sdk";
import type {
  HarnessModelCatalog,
  HarnessSessionCapabilities,
  HarnessSessionState,
} from "@codexplus/harness-adapter";
import {
  harnessModelRefSchema,
  harnessPermissionModeIdSchema,
  type HarnessPermissionModeCatalog,
} from "@codexplus/shared-contracts";

export interface TraeMode {
  id: string;
  name?: string;
  description?: string;
}

export interface TraeSessionInfo {
  sessionId: string;
  modes?: { currentModeId?: string; availableModes?: TraeMode[] };
  configOptions?: SessionConfigOption[];
  models?: {
    currentModelId?: string;
    availableModels?: Array<{ id?: string; name?: string }>;
  };
}

const EMPTY_CAPABILITIES: HarnessSessionCapabilities = {
  configuration: {
    selectModel: false,
    selectThinkingOption: false,
    selectPermissionMode: false,
    permissionModeScope: "live",
  },
  history: { fork: false, forkAcrossCwd: false, rollbackLastTurn: false },
  autonomousTurns: { observe: false },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function traeModelOption(info: TraeSessionInfo): SessionConfigOption | undefined {
  return info.configOptions?.find((option) => option.id === "model" && option.type === "select");
}

export function traeModeOption(info: TraeSessionInfo): SessionConfigOption | undefined {
  return info.configOptions?.find((option) => option.id === "mode" && option.type === "select");
}

export function traeCatalog(info: TraeSessionInfo): HarnessModelCatalog {
  const select = traeModelOption(info);
  const listed = new Map<string, string>();
  if (select?.type === "select") {
    for (const option of select.options) {
      if ("value" in option) {
        const id = option.value.trim();
        if (id) listed.set(id, option.name.trim() || id);
      } else {
        for (const child of option.options) {
          const id = child.value.trim();
          if (id && !listed.has(id)) listed.set(id, child.name.trim() || id);
        }
      }
    }
  }
  for (const model of info.models?.availableModels ?? []) {
    const id = model.id?.trim();
    if (id && !listed.has(id)) listed.set(id, model.name?.trim() || id);
  }
  const current =
    select?.type === "select" ? select.currentValue.trim() : info.models?.currentModelId?.trim();
  if (current && !listed.has(current)) listed.set(current, current);
  const models = [...listed].slice(0, 200).map(([id, label]) => ({
    ref: harnessModelRefSchema.parse({ id }),
    label: label.slice(0, 256),
  }));
  // TRAE always serves one current Model: Desktop needs it as the draft default,
  // and a stored per-Harness preference is not guaranteed to exist.
  const defaultModel = models.find((model) => model.ref.id === current)?.ref;
  return {
    models,
    ...(defaultModel ? { defaultModel } : {}),
    thinkingOptions: [],
  };
}

export function traeModes(info: TraeSessionInfo): HarnessPermissionModeCatalog | undefined {
  const native = info.modes?.availableModes ?? [];
  const modes = native.flatMap((mode) => {
    const id = mode.id.trim();
    if (!/^[A-Za-z0-9._~:-]+$/u.test(id)) return [];
    return [
      {
        id: harnessPermissionModeIdSchema.parse(id),
        label: (mode.name?.trim() || id).slice(0, 256),
        ...(mode.description?.trim()
          ? { description: mode.description.trim().slice(0, 1024) }
          : {}),
        ...(id === "bypass_permissions" ? { dangerous: true as const } : {}),
      },
    ];
  });
  const fallbackMode = modes[0];
  if (!fallbackMode) return undefined;
  const current = info.modes?.currentModeId?.trim();
  const defaultModeId = modes.some((mode) => mode.id === current)
    ? harnessPermissionModeIdSchema.parse(current)
    : fallbackMode.id;
  return { modes, defaultModeId };
}

export function traeCapabilities(info: TraeSessionInfo): HarnessSessionCapabilities {
  const modes = traeModes(info);
  return {
    ...EMPTY_CAPABILITIES,
    configuration: {
      selectModel: traeCatalog(info).models.length > 0,
      selectThinkingOption: false,
      selectPermissionMode: Boolean(modes),
      permissionModeScope: "live",
    },
  };
}

export function traeAvailabilityCapabilities(): HarnessSessionCapabilities {
  return EMPTY_CAPABILITIES;
}

/**
 * A successful config call is the confirmation. TRAE often omits the new value
 * from that response, and the create path must not discard the session for that.
 */
export function applyConfiguredSelection(
  info: TraeSessionInfo,
  configId: "model" | "mode",
  value: string,
): TraeSessionInfo {
  const configOptions = info.configOptions?.map((option) =>
    option.id === configId && option.type === "select"
      ? { ...option, currentValue: value }
      : option,
  );
  if (configId === "model") {
    const available = info.models?.availableModels ?? [];
    return {
      ...info,
      ...(configOptions ? { configOptions } : {}),
      models: {
        ...info.models,
        currentModelId: value,
        availableModels: available.some((model) => model.id === value)
          ? available
          : [...available, { id: value, name: value }],
      },
    };
  }
  const available = info.modes?.availableModes ?? [];
  return {
    ...info,
    ...(configOptions ? { configOptions } : {}),
    modes: {
      ...info.modes,
      currentModeId: value,
      availableModes: available.some((mode) => mode.id === value)
        ? available
        : [...available, { id: value, name: value }],
    },
  };
}

export function traeState(info: TraeSessionInfo): HarnessSessionState {
  const catalog = traeCatalog(info);
  const mode = traeModes(info);
  const current = traeModelOption(info);
  const modelId =
    current?.type === "select" ? current.currentValue.trim() : info.models?.currentModelId?.trim();
  const model = catalog.models.find((entry) => entry.ref.id === modelId);
  return {
    ...(model ? { effectiveModel: model.ref, resolvedModelLabel: model.label } : {}),
    ...(mode ? { effectivePermissionModeId: mode.defaultModeId } : {}),
  };
}

export function readTraeSession(value: unknown, fallbackSessionId?: string): TraeSessionInfo {
  const record = isRecord(value) ? value : {};
  const sessionId = typeof record.sessionId === "string" ? record.sessionId : fallbackSessionId;
  if (!sessionId?.trim()) throw new Error("TRAE CLI returned no native session ID");
  const modes = isRecord(record.modes) ? record.modes : undefined;
  const models = isRecord(record.models) ? record.models : undefined;
  return {
    sessionId,
    ...(modes
      ? {
          modes: {
            ...(typeof modes.currentModeId === "string"
              ? { currentModeId: modes.currentModeId }
              : {}),
            ...(Array.isArray(modes.availableModes)
              ? {
                  availableModes: modes.availableModes.filter(isRecord).map((mode) => ({
                    id: String(mode.id ?? ""),
                    ...(typeof mode.name === "string" ? { name: mode.name } : {}),
                    ...(typeof mode.description === "string"
                      ? { description: mode.description }
                      : {}),
                  })),
                }
              : {}),
          },
        }
      : {}),
    ...(Array.isArray(record.configOptions)
      ? { configOptions: record.configOptions as SessionConfigOption[] }
      : {}),
    ...(models
      ? {
          models: {
            ...(typeof models.currentModelId === "string"
              ? { currentModelId: models.currentModelId }
              : {}),
            ...(Array.isArray(models.availableModels)
              ? {
                  availableModels: models.availableModels.filter(isRecord).map((model) => ({
                    ...(typeof model.id === "string" ? { id: model.id } : {}),
                    ...(typeof model.name === "string" ? { name: model.name } : {}),
                  })),
                }
              : {}),
          },
        }
      : {}),
  };
}

export function traeUsage(result: unknown): {
  inputTokens?: number;
  outputTokens?: number;
  reasoningOutputTokens?: number;
  cachedInputTokens?: number;
  totalTokens?: number;
  contextWindowTokens?: number;
  contextUsedTokens?: number;
} | null {
  if (!isRecord(result)) return null;
  const usage = isRecord(result.usage) ? result.usage : undefined;
  const meta = isRecord(result._meta) ? result._meta : undefined;
  const context = isRecord(meta?.["_trae/contextUsage"]) ? meta["_trae/contextUsage"] : undefined;
  const numbers: {
    inputTokens?: number;
    outputTokens?: number;
    reasoningOutputTokens?: number;
    cachedInputTokens?: number;
    totalTokens?: number;
    contextWindowTokens?: number;
    contextUsedTokens?: number;
  } = {};
  const inputTokens = numberField(usage?.inputTokens);
  const outputTokens = numberField(usage?.outputTokens);
  const reasoningOutputTokens = numberField(usage?.thoughtTokens);
  const cachedInputTokens = numberField(usage?.cachedReadTokens);
  const totalTokens = numberField(usage?.totalTokens);
  const contextWindowTokens = numberField(context?.effectiveContextWindow);
  const contextUsedTokens = numberField(context?.activeContextTokens);
  if (inputTokens !== undefined) numbers.inputTokens = inputTokens;
  if (outputTokens !== undefined) numbers.outputTokens = outputTokens;
  if (reasoningOutputTokens !== undefined) numbers.reasoningOutputTokens = reasoningOutputTokens;
  if (cachedInputTokens !== undefined) numbers.cachedInputTokens = cachedInputTokens;
  if (totalTokens !== undefined) numbers.totalTokens = totalTokens;
  if (contextWindowTokens !== undefined) numbers.contextWindowTokens = contextWindowTokens;
  if (contextUsedTokens !== undefined) numbers.contextUsedTokens = contextUsedTokens;
  return Object.keys(numbers).length > 0 ? numbers : null;
}

function numberField(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}
