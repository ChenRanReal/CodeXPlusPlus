import { CodeBuddyAdapter, type CodeBuddyAdapterOptions } from "@codexhost/adapter-codebuddy";
import type {
  HarnessModelCatalog,
  HarnessResult,
  HarnessSession,
  OpenSessionInput,
} from "@codexhost/harness-adapter";
import type { HarnessAccountSnapshot } from "@codexhost/shared-contracts";
import { readWorkBuddyCreditBalance } from "./account-credits.js";
import type { WorkBuddyAccountStore } from "./accounts.js";
import { workBuddyInvocation } from "./command.js";
import { WORKBUDDY_RUNTIME_PROFILE } from "./common.js";
import {
  loadWorkBuddyProductModels,
  mergeWorkBuddyProductModels,
  type WorkBuddyProductModel,
} from "./product-models.js";

export type WorkBuddyAdapterOptions = Omit<
  CodeBuddyAdapterOptions,
  "profile" | "invocationFactory" | "accountStore"
> & {
  accountStore?: WorkBuddyAccountStore;
  productModels?: () => Promise<readonly WorkBuddyProductModel[]>;
  platform?: NodeJS.Platform;
};

export class WorkBuddyAdapter extends CodeBuddyAdapter {
  readonly #productModels: () => Promise<readonly WorkBuddyProductModel[]>;
  readonly #billingAccountStore: WorkBuddyAccountStore | undefined;
  readonly #billingLifetime = new AbortController();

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
    this.#billingAccountStore = options.accountStore;
    const { accountStore } = options;
    if (accountStore && this.accountDirectory) {
      this.accountDirectory.setDailyCheckin = async (accountId, enabled) => {
        try {
          if (await accountStore.setDailyCheckin(accountId, enabled)) {
            return { ok: true, value: await accountStore.list() };
          }
          return {
            ok: false,
            error: {
              code: "invalidRequest",
              message: "WorkBuddy CN personal sign-in is required for daily check-in",
              retryable: false,
            },
          };
        } catch {
          return {
            ok: false,
            error: {
              code: "internalError",
              message: "Could not save WorkBuddy daily check-in settings",
              retryable: true,
            },
          };
        }
      };
      this.accountDirectory.claimDailyCheckin = async (accountId) => {
        try {
          if (await accountStore.claimDailyCheckin(accountId)) {
            return { ok: true, value: await accountStore.list() };
          }
          return {
            ok: false,
            error: {
              code: "invalidRequest",
              message: "WorkBuddy CN personal sign-in is required for daily check-in",
              retryable: false,
            },
          };
        } catch {
          return {
            ok: false,
            error: {
              code: "internalError",
              message: "Could not check in the WorkBuddy account",
              retryable: true,
            },
          };
        }
      };
    }
    this.#productModels =
      platform === "win32"
        ? (productModels ?? (() => loadWorkBuddyProductModels(environment)))
        : async () => [];
  }

  /** Read credits for the selected native personal account. */
  async inspectAccount(): Promise<HarnessAccountSnapshot | null> {
    const signal = this.#billingLifetime.signal;
    if (signal.aborted) return null;
    const login = this.#billingAccountStore?.personalBillingLogin();
    return login ? readWorkBuddyCreditBalance(login, signal) : null;
  }

  /** Cancel billing and scheduled check-ins together with WorkBuddy's native sessions. */
  override async close(): Promise<void> {
    this.#billingLifetime.abort();
    this.#billingAccountStore?.close();
    await super.close();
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
