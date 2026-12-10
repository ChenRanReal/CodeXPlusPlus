import {
  catalogModelForRef,
  type HarnessModelCatalog,
  type HarnessModelRef,
  type HarnessThinkingOptionId,
} from "@codexhost/shared-contracts";

/** Last Model list painted for one Host, Harness, and working directory. */
export interface RendererModelCatalogFrame {
  catalog: HarnessModelCatalog;
  selected?: HarnessModelRef;
  selectedThinkingOptionId?: HarnessThinkingOptionId;
  resolvedModelLabel?: string;
}

export class RendererModelCatalogFrames {
  readonly #frames = new Map<string, RendererModelCatalogFrame>();

  get(
    hostId: string,
    harnessId: string,
    cwd: string | undefined,
  ): RendererModelCatalogFrame | undefined {
    return this.#frames.get(RendererModelCatalogFrames.key(hostId, harnessId, cwd));
  }

  remember(
    hostId: string,
    harnessId: string,
    cwd: string | undefined,
    frame: RendererModelCatalogFrame,
  ): void {
    if (frame.catalog.models.length === 0) return;
    const selected = frame.selected && catalogModelForRef(frame.catalog, frame.selected);
    this.#frames.set(RendererModelCatalogFrames.key(hostId, harnessId, cwd), {
      catalog: frame.catalog,
      ...(selected ? { selected: frame.selected } : {}),
      ...(selected && frame.selectedThinkingOptionId
        ? { selectedThinkingOptionId: frame.selectedThinkingOptionId }
        : {}),
      ...(frame.resolvedModelLabel ? { resolvedModelLabel: frame.resolvedModelLabel } : {}),
    });
  }

  static key(hostId: string, harnessId: string, cwd: string | undefined): string {
    return `${hostId}\0${harnessId}\0${cwd ?? ""}`;
  }
}
