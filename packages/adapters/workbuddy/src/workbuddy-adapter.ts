import { CodeBuddyAdapter, type CodeBuddyAdapterOptions } from "@codexhost/adapter-codebuddy";
import type {
  HarnessModelCatalog,
  HarnessResult,
  HarnessSession,
  OpenSessionInput,
} from "@codexhost/harness-adapter";
import { workBuddyInvocation } from "./command.js";
import { WORKBUDDY_RUNTIME_PROFILE } from "./common.js";
import {
  loadWorkBuddyProductModels,
  mergeWorkBuddyProductModels,
  type WorkBuddyProductModel,
} from "./product-models.js";

export type WorkBuddyAdapterOptions = Omit<
  CodeBuddyAdapterOptions,
  "profile" | "invocationFactory"
> & {
  productModels?: () => Promise<readonly WorkBuddyProductModel[]>;
  platform?: NodeJS.Platform;
};

export class WorkBuddyAdapter extends CodeBuddyAdapter {
  readonly #productModels: () => Promise<readonly WorkBuddyProductModel[]>;

  constructor(options: WorkBuddyAdapterOptions = {}) {
    const { productModels, platform = process.platform, ...codeBuddyOptions } = options;
    const environment = { ...(codeBuddyOptions.environment ?? process.env) };
    const windowsProfile = {
      ...WORKBUDDY_RUNTIME_PROFILE,
      allowUnlistedModelSelection: true,
    };
    super({
      ...codeBuddyOptions,
      profile: platform === "win32" ? windowsProfile : WORKBUDDY_RUNTIME_PROFILE,
      invocationFactory: workBuddyInvocation,
    });
    this.#productModels =
      platform === "win32"
        ? (productModels ?? (() => loadWorkBuddyProductModels(environment)))
        : async () => [];
  }

  /** Include the Windows product's selectable Model list before attaching native efforts. */
  protected override async extendInspectionCatalog(
    catalog: HarnessModelCatalog,
  ): Promise<HarnessModelCatalog> {
    const productModels = await this.#productModels().catch(() => []);
    return productModels.length ? mergeWorkBuddyProductModels(catalog, productModels) : catalog;
  }

  override async open(input: OpenSessionInput): Promise<HarnessResult<HarnessSession>> {
    if (
      input.kind === "create" &&
      input.executionPolicy === "unattended-full-access" &&
      input.permissionModeId &&
      input.permissionModeId !== "fullAccess"
    ) {
      return {
        ok: false,
        error: {
          code: "invalidRequest",
          message: "WorkBuddy: unattended execution requires native fullAccess permissions",
          retryable: false,
        },
      };
    }
    return super.open(input);
  }
}
