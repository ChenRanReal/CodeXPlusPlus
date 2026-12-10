import type { JsonObject } from "@codexhost/protocol-core";
import { decodeHarnessPluginRoute } from "@codexhost/shared-contracts";

/**
 * External Threads report the Host as their Model provider. Native Codex has no such
 * provider configured, so only the Host can answer for it.
 */
export const HOST_MODEL_PROVIDER = "codexhost";

const REASONING_EFFORTS = [
  { reasoningEffort: "low", description: "Fast responses with lighter reasoning" },
  {
    reasoningEffort: "medium",
    description: "Balances speed and reasoning depth for everyday tasks",
  },
  { reasoningEffort: "high", description: "Greater reasoning depth for complex problems" },
] as const satisfies readonly JsonObject[];

function transportModelLabels(transportModelId: string): {
  displayName: string;
  description: string;
} {
  let route: ReturnType<typeof decodeHarnessPluginRoute> = null;
  try {
    route = decodeHarnessPluginRoute(transportModelId);
  } catch {
    // Legacy Transport Model ids are not plugin routes and carry no Harness metadata.
  }
  if (!route) return { displayName: transportModelId, description: "External Harness Model" };
  return {
    displayName: route.model?.id ?? route.harnessId,
    description: `External Harness Model provided by ${route.harnessId}`,
  };
}

/**
 * One official `model/list` entry per Transport Model an External Thread reports. Desktop
 * resolves a Thread's Model, reasoning efforts, modalities and service tiers from this
 * catalog, so every entry keeps the full official shape instead of a partial one.
 */
export function hostModelCatalog(transportModelIds: readonly string[]): JsonObject[] {
  return [...new Set(transportModelIds)].map((transportModelId, index) => ({
    id: transportModelId,
    model: transportModelId,
    upgrade: null,
    upgradeInfo: null,
    availabilityNux: null,
    ...transportModelLabels(transportModelId),
    modelSpecialty: null,
    hidden: false,
    supportedReasoningEfforts: REASONING_EFFORTS.map((option) => ({ ...option })),
    defaultReasoningEffort: "medium",
    // Harness Models accept text and images; audio stays native-only.
    inputModalities: ["text", "image"],
    supportsPersonality: false,
    multiAgentVersion: null,
    additionalSpeedTiers: [],
    serviceTiers: [],
    defaultServiceTier: null,
    availableAccessPrograms: null,
    isDefault: index === 0,
  }));
}
