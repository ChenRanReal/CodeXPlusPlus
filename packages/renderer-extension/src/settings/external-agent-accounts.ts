import type {
  CodexAccountSummary,
  HarnessAccountDirectoryListResult,
  HarnessAccountDirectoryMutationParams,
  HarnessAccountListResult,
  HarnessDailyCheckinParams,
  HarnessDailyCheckinResult,
  HarnessId,
  HarnessPluginDescriptor,
} from "@codexplus/shared-contracts";

import { createRendererAgentIcon } from "../renderer-agent-icon.js";
import { codexAccountDisplayName } from "../renderer-codex-account-options.js";
import { accountDisplayText } from "./account-privacy.js";
import { accountPlanLabel } from "./accounts-list.js";
import {
  renderAccountBalancePanel,
  renderAccountCreditBalancePanel,
  renderAccountResetCredits,
  renderAccountUsagePanel,
  type AccountUsageDisplay,
  type AccountUsageViewState,
} from "./accounts-usage.js";
import type { RendererSettingsMessages } from "./localization.js";

export const HARNESS_ACCOUNT_DIRECTORY_CHANGED_EVENT =
  "codexplus:harness-account-directory-changed";

export function dispatchHarnessAccountDirectoryChanged(harnessId?: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent(HARNESS_ACCOUNT_DIRECTORY_CHANGED_EVENT, {
      ...(harnessId ? { detail: { harnessId } } : {}),
    }),
  );
}

export interface RendererAgentAccountClient {
  listHarnessAccountDirectory(): Promise<HarnessAccountDirectoryListResult>;
  addHarnessDirectoryAccount(
    input: HarnessAccountDirectoryMutationParams,
  ): Promise<HarnessAccountDirectoryListResult>;
  selectHarnessDirectoryAccount(
    input: HarnessAccountDirectoryMutationParams,
  ): Promise<HarnessAccountDirectoryListResult>;
  removeHarnessDirectoryAccount(
    input: HarnessAccountDirectoryMutationParams,
  ): Promise<HarnessAccountDirectoryListResult>;
  setHarnessDailyCheckin?(
    input: HarnessDailyCheckinParams,
  ): Promise<HarnessAccountDirectoryListResult>;
}

type DirectoryGroup = HarnessAccountDirectoryListResult["groups"][number];
type DirectoryAccount = DirectoryGroup["accounts"][number];
type HarnessAccountSnapshot = HarnessAccountListResult["accounts"][number];

export interface ExternalAgentDirectoryController {
  readonly groups: readonly DirectoryGroup[];
  readonly busy: boolean;
  readonly apiKeyEditorHarness: string | null;
  apiKeyLabelDraft: string;
  apiKeyValueDraft: string;
  errorFor(harnessId: string): string | undefined;
  noticeFor(harnessId: string): string | undefined;
  setError(harnessId: string, message: string): void;
  clearError(harnessId: string): void;
  openApiKeyEditor(harnessId: string): void;
  closeApiKeyEditor(): void;
  refresh(): void;
  addAccount(
    input: HarnessAccountDirectoryMutationParams,
    successNotice?: string,
  ): Promise<boolean>;
  selectAccount(harnessId: HarnessId, accountId: string): Promise<boolean>;
  removeAccount(harnessId: HarnessId, accountId: string): Promise<boolean>;
  setDailyCheckin(input: HarnessDailyCheckinParams): Promise<boolean>;
  claimDailyCheckin(input: { harnessId: HarnessId; accountId: string }): Promise<boolean>;
}

const finishedCheckin = new Set<HarnessDailyCheckinResult["status"]>([
  "pending",
  "claimed",
  "alreadySigned",
]);
const CHECKIN_DIRECTORY_MAX_AGE_MS = 30_000;
const CHINA_OFFSET_MS = 8 * 3_600_000;

/** Beijing calendar day, matching the check-in scheduler. */
export function chinaCalendarDay(now: number): string {
  return new Date(now + CHINA_OFFSET_MS).toISOString().slice(0, 10);
}

/** A finished result from an earlier Beijing day is not today's check-in. */
export function checkinDirectoryStale(loadedAt: number, now: number): boolean {
  if (!(loadedAt > 0)) return true;
  if (chinaCalendarDay(loadedAt) !== chinaCalendarDay(now)) return true;
  return now - loadedAt >= CHECKIN_DIRECTORY_MAX_AGE_MS;
}

/** Hide a cached result once Beijing time has moved to the next day. */
export function visibleDailyCheckinToday<T>(
  today: T | undefined,
  loadedAt: number,
  now: number,
): T | undefined {
  if (loadedAt > 0 && chinaCalendarDay(loadedAt) !== chinaCalendarDay(now)) return undefined;
  return today;
}

/** The account-card sentence for today's check-in result. */
export function formatDailyCheckinStatus(
  messages: RendererSettingsMessages,
  harnessName: string,
  enabled: boolean,
  today: HarnessDailyCheckinResult | undefined,
): string {
  if (!today) {
    return enabled ? messages.accountDailyCheckinSchedule : messages.accountDailyCheckinIdle;
  }
  if (today.status === "claimed" && today.credits !== undefined) {
    return messages.accountDailyCheckinReward.replace(
      "{amount}",
      today.credits.toLocaleString(messages.locale),
    );
  }
  if (today.detail) return today.detail;
  return (
    today.status === "unavailable" && today.nextAttemptAt
      ? messages.accountDailyCheckinReadRetry
      : messages.accountDailyCheckinStatuses[today.status]
  ).replace("{harness}", harnessName);
}

export function dailyCheckinClaimable(today: HarnessDailyCheckinResult | undefined): boolean {
  return !today || !finishedCheckin.has(today.status);
}

export interface UnifiedAccountsRenderInput {
  readonly container: HTMLElement;
  readonly messages: RendererSettingsMessages;
  readonly codexAccounts: readonly CodexAccountSummary[];
  readonly codexCurrentAccountId: string | null;
  readonly codexPhase: string;
  readonly codexUsageByAccountId: ReadonlyMap<string, AccountUsageViewState>;
  readonly expandedResetAccounts: Set<string>;
  readonly onRetryCodexUsage: (accountId: string) => void;
  readonly onResetExpanded: (accountId: string, open: boolean) => void;
  readonly directory: ExternalAgentDirectoryController;
  readonly harnessAccounts: readonly HarnessAccountSnapshot[];
  readonly usageDisplay: AccountUsageDisplay;
  readonly query: string;
  readonly hideEmails: boolean;
  readonly pluginFor: (id: string) => HarnessPluginDescriptor | undefined;
  readonly credentialImportButton: (harnessId: string, label: string) => HTMLElement | null;
}

export interface UnifiedAccountsRenderSummary {
  readonly totalAccountCount: number;
  readonly visibleGroupCount: number;
  readonly hasMultiAccountGroups: boolean;
}

let unifiedResetDetailsSequence = 0;

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim() ? error.message.trim() : fallback;
}

function normalizeIdentity(value: string | null | undefined): string {
  return value?.trim().toLocaleLowerCase() ?? "";
}

function looksLikeEmail(value: string | null | undefined): boolean {
  const trimmed = value?.trim() ?? "";
  return trimmed.includes("@") && !trimmed.includes(" ");
}

export function createExternalAgentDirectory(
  signal: AbortSignal,
  getClient: () => Partial<RendererAgentAccountClient> | null,
  messages: RendererSettingsMessages,
  onChange: () => void,
  onMutated?: () => void,
): ExternalAgentDirectoryController {
  let groups: readonly DirectoryGroup[] = [];
  let busy = false;
  let apiKeyEditorHarness: string | null = null;
  let apiKeyLabelDraft = "";
  let apiKeyValueDraft = "";
  const noticeByHarness = new Map<string, string>();
  const errorByHarness = new Map<string, string>();

  const client = (): Partial<RendererAgentAccountClient> | null =>
    signal.aborted ? null : getClient();

  const rejectClosed = (): Promise<HarnessAccountDirectoryListResult> =>
    Promise.reject(new Error(messages.externalAgentAccountFailed));

  const run = async (
    harnessId: string,
    action: () => Promise<HarnessAccountDirectoryListResult>,
    successNotice?: string,
    refreshQuota = true,
  ): Promise<boolean> => {
    busy = true;
    errorByHarness.delete(harnessId);
    noticeByHarness.delete(harnessId);
    onChange();
    try {
      const result = await action();
      if (signal.aborted) return false;
      groups = result.groups;
      dispatchHarnessAccountDirectoryChanged(harnessId);
      if (successNotice) noticeByHarness.set(harnessId, successNotice);
      if (refreshQuota) onMutated?.();
      return true;
    } catch (error) {
      if (!signal.aborted) {
        errorByHarness.set(harnessId, errorText(error, messages.externalAgentAccountFailed));
      }
      return false;
    } finally {
      if (!signal.aborted) {
        busy = false;
        onChange();
      }
    }
  };

  const refresh = (): void => {
    const current = client();
    if (!current?.listHarnessAccountDirectory) return;
    void current
      .listHarnessAccountDirectory()
      .then((result) => {
        if (signal.aborted || getClient() !== current) return;
        groups = result.groups;
        noticeByHarness.clear();
        errorByHarness.clear();
        onChange();
      })
      .catch(() => undefined);
  };

  if (typeof window !== "undefined") {
    const onDirectoryChanged = (): void => {
      if (busy || signal.aborted) return;
      refresh();
    };
    window.addEventListener(HARNESS_ACCOUNT_DIRECTORY_CHANGED_EVENT, onDirectoryChanged);
    signal.addEventListener(
      "abort",
      () => {
        window.removeEventListener(HARNESS_ACCOUNT_DIRECTORY_CHANGED_EVENT, onDirectoryChanged);
      },
      { once: true },
    );
  }

  return {
    get groups() {
      return groups;
    },
    get busy() {
      return busy;
    },
    get apiKeyEditorHarness() {
      return apiKeyEditorHarness;
    },
    get apiKeyLabelDraft() {
      return apiKeyLabelDraft;
    },
    set apiKeyLabelDraft(value: string) {
      apiKeyLabelDraft = value;
    },
    get apiKeyValueDraft() {
      return apiKeyValueDraft;
    },
    set apiKeyValueDraft(value: string) {
      apiKeyValueDraft = value;
    },
    errorFor(harnessId: string) {
      return errorByHarness.get(harnessId);
    },
    noticeFor(harnessId: string) {
      return noticeByHarness.get(harnessId);
    },
    setError(harnessId: string, message: string) {
      errorByHarness.set(harnessId, message);
      onChange();
    },
    clearError(harnessId: string) {
      errorByHarness.delete(harnessId);
    },
    openApiKeyEditor(harnessId: string) {
      errorByHarness.delete(harnessId);
      apiKeyEditorHarness = apiKeyEditorHarness === harnessId ? null : harnessId;
      apiKeyLabelDraft = "";
      apiKeyValueDraft = "";
      onChange();
    },
    closeApiKeyEditor() {
      apiKeyEditorHarness = null;
      apiKeyLabelDraft = "";
      apiKeyValueDraft = "";
      onChange();
    },
    refresh,
    addAccount(input: HarnessAccountDirectoryMutationParams, successNotice?: string) {
      return run(
        input.harnessId,
        () => {
          const add = client()?.addHarnessDirectoryAccount;
          return add ? add(input) : rejectClosed();
        },
        successNotice,
      );
    },
    selectAccount(harnessId: HarnessId, accountId: string) {
      return run(harnessId, () => {
        const select = client()?.selectHarnessDirectoryAccount;
        return select ? select({ harnessId, accountId }) : rejectClosed();
      });
    },
    removeAccount(harnessId: HarnessId, accountId: string) {
      return run(harnessId, () => {
        const remove = client()?.removeHarnessDirectoryAccount;
        return remove ? remove({ harnessId, accountId }) : rejectClosed();
      });
    },
    setDailyCheckin(input) {
      return run(
        input.harnessId,
        () => client()?.setHarnessDailyCheckin?.(input) ?? rejectClosed(),
        undefined,
        false,
      );
    },
    claimDailyCheckin(input) {
      return run(
        input.harnessId,
        () => client()?.setHarnessDailyCheckin?.({ ...input, claim: true }) ?? rejectClosed(),
        undefined,
        false,
      );
    },
  };
}

function attachSnapshotsToDirectoryAccounts(
  accounts: readonly DirectoryAccount[],
  snapshots: readonly HarnessAccountSnapshot[],
): {
  byAccountId: Map<string, HarnessAccountSnapshot>;
  unmatched: HarnessAccountSnapshot[];
} {
  const byAccountId = new Map<string, HarnessAccountSnapshot>();
  const claimedAccounts = new Set<string>();
  const remaining: HarnessAccountSnapshot[] = [];

  for (const snapshot of snapshots) {
    if (snapshot.directoryAccountId) {
      if (accounts.some((account) => account.id === snapshot.directoryAccountId)) {
        byAccountId.set(snapshot.directoryAccountId, snapshot);
        claimedAccounts.add(snapshot.directoryAccountId);
      }
      continue;
    }
    const emailKey = normalizeIdentity(snapshot.email);
    const labelKey = normalizeIdentity(snapshot.label);
    const matched = accounts.find((account) => {
      if (claimedAccounts.has(account.id)) return false;
      const acctLabel = normalizeIdentity(account.label);
      const acctDetail = normalizeIdentity(account.detail);
      return (
        (emailKey !== "" && (acctLabel === emailKey || acctDetail.includes(emailKey))) ||
        (labelKey !== "" && acctLabel === labelKey)
      );
    });
    if (matched) {
      byAccountId.set(matched.id, snapshot);
      claimedAccounts.add(matched.id);
    } else {
      remaining.push(snapshot);
    }
  }

  const unmatched: HarnessAccountSnapshot[] = [];
  for (const snapshot of remaining) {
    if (snapshots.length === 1) {
      const current =
        accounts.find(
          (account) => account.current && account.signedIn && !claimedAccounts.has(account.id),
        ) ?? accounts.find((account) => account.current && !claimedAccounts.has(account.id));
      if (current) {
        const snapshotEmail = normalizeIdentity(snapshot.email);
        const currentLabel = normalizeIdentity(current.label);
        const conflictingEmails =
          looksLikeEmail(snapshotEmail) &&
          looksLikeEmail(currentLabel) &&
          snapshotEmail !== currentLabel;
        if (!conflictingEmails) {
          byAccountId.set(current.id, snapshot);
          claimedAccounts.add(current.id);
          continue;
        }
      }
    }
    unmatched.push(snapshot);
  }

  return { byAccountId, unmatched };
}

function createGroupHeader(
  document: Document,
  messages: RendererSettingsMessages,
  input: {
    icon: Element;
    name: string;
    count: number;
    addButton?: HTMLButtonElement | null;
  },
): HTMLElement {
  const header = document.createElement("div");
  header.className = "settings-agent-accounts__header";

  const titleWrap = document.createElement("div");
  titleWrap.className = "settings-agent-accounts__title";
  const iconWrap = document.createElement("span");
  iconWrap.className = "settings-agent-accounts__icon";
  iconWrap.setAttribute("aria-hidden", "true");
  iconWrap.append(input.icon);
  const title = document.createElement("strong");
  title.textContent = input.name;
  title.translate = false;
  const count = document.createElement("span");
  count.className = "settings-agent-accounts__count";
  count.textContent = messages.externalAgentAccountCount.replace("{count}", String(input.count));
  titleWrap.append(iconWrap, title, count);

  header.append(titleWrap);
  if (input.addButton) header.append(input.addButton);
  return header;
}

function createPlanBadge(document: Document, plan: string, highlighted = false): HTMLSpanElement {
  const badge = document.createElement("span");
  badge.className = highlighted
    ? "settings-account-plan settings-account-plan--highlighted"
    : "settings-account-plan";
  badge.textContent = plan;
  badge.translate = false;
  return badge;
}

function appendExtras(
  container: HTMLElement,
  items: readonly (HTMLElement | null | undefined)[],
): void {
  const present = items.filter((item): item is HTMLElement => Boolean(item));
  if (present.length === 0) return;
  const extras = container.ownerDocument.createElement("div");
  extras.className = "settings-account-row__extras";
  extras.append(...present);
  container.append(extras);
}

function renderSnapshotUsage(
  document: Document,
  snapshot: HarnessAccountSnapshot,
  messages: RendererSettingsMessages,
  display: AccountUsageDisplay,
): HTMLElement | null {
  if (snapshot.credits) {
    return renderAccountUsagePanel(
      document,
      { status: "ready", credits: snapshot.credits, freshness: "live", observedAt: null },
      messages,
      display,
      () => undefined,
    );
  }
  if (snapshot.creditBalance) {
    return renderAccountCreditBalancePanel(document, messages, snapshot.creditBalance);
  }
  if (snapshot.balance) {
    return renderAccountBalancePanel(document, messages, snapshot.balance);
  }
  return null;
}

function renderCodexGroup(
  document: Document,
  input: UnifiedAccountsRenderInput,
  normalizedQuery: string,
): HTMLElement | null {
  if (input.codexAccounts.length === 0) return null;
  const groupMatches = normalizedQuery === "" || "codex".includes(normalizedQuery);
  const visible = groupMatches
    ? input.codexAccounts
    : input.codexAccounts.filter((account) =>
        `codex ${account.email ?? ""} ${account.label} ${accountPlanLabel(account.planType) ?? ""}`
          .toLocaleLowerCase()
          .includes(normalizedQuery),
      );
  if (visible.length === 0) return null;

  const wrapper = document.createElement("div");
  wrapper.className = "settings-agent-accounts__group-wrap";
  wrapper.dataset.harnessId = "codex";

  wrapper.append(
    createGroupHeader(document, input.messages, {
      icon: createRendererAgentIcon("codex", 19, document),
      name: "Codex",
      count: input.codexAccounts.length,
    }),
  );

  const card = document.createElement("div");
  card.className = "settings-agent-accounts__card";

  for (const account of visible) {
    const row = document.createElement("div");
    row.className = "settings-agent-accounts__row settings-account-row";
    row.dataset.accountId = account.accountId;
    row.dataset.accountFocus = `${account.accountId}:row`;
    row.tabIndex = -1;

    const fullName = codexAccountDisplayName(account).full;
    const displayName = accountDisplayText(fullName, input.hideEmails);
    row.setAttribute("aria-label", displayName);

    const rowMain = document.createElement("div");
    rowMain.className = "settings-agent-accounts__row-main";

    const identity = document.createElement("div");
    identity.className = "settings-agent-accounts__identity";

    const titleLine = document.createElement("div");
    titleLine.className = "settings-agent-accounts__name-line";
    const name = document.createElement("strong");
    name.className = "settings-agent-accounts__name";
    name.textContent = displayName;
    name.title = displayName;
    name.translate = false;
    titleLine.append(name);

    const planLabel = accountPlanLabel(account.planType);
    if (planLabel) {
      titleLine.append(
        createPlanBadge(
          document,
          planLabel,
          account.planType === "pro" || account.planType === "prolite",
        ),
      );
    }

    const isCurrent =
      input.codexPhase === "ready" && account.accountId === input.codexCurrentAccountId;
    if (isCurrent) {
      const currentPill = document.createElement("span");
      currentPill.className =
        "settings-agent-accounts__badge settings-agent-accounts__badge--current";
      currentPill.textContent = input.messages.accountDefaultBadge;
      currentPill.title = input.messages.accountDefaultHint;
      titleLine.append(currentPill);
    }

    identity.append(titleLine);

    const usageState = input.codexUsageByAccountId.get(account.accountId);
    const reset =
      usageState?.status === "ready"
        ? renderAccountResetCredits(document, usageState.credits, input.messages)
        : null;
    const importAction = input.credentialImportButton("codex", fullName);

    let resetDetailsBox: HTMLElement | null = null;
    if (reset) {
      const expanded = input.expandedResetAccounts.has(account.accountId);
      resetDetailsBox = document.createElement("div");
      resetDetailsBox.className = "settings-account-reset-box";
      resetDetailsBox.id = `settings-account-reset-${++unifiedResetDetailsSequence}`;
      resetDetailsBox.hidden = !expanded;
      resetDetailsBox.append(reset.details);
      reset.summary.dataset.accountFocus = `${account.accountId}:reset`;
      reset.summary.setAttribute("aria-controls", resetDetailsBox.id);
      reset.summary.setAttribute("aria-expanded", String(expanded));
      reset.summary.addEventListener("click", () => {
        if (!resetDetailsBox) return;
        resetDetailsBox.hidden = !resetDetailsBox.hidden;
        reset.summary.setAttribute("aria-expanded", String(!resetDetailsBox.hidden));
        input.onResetExpanded(account.accountId, !resetDetailsBox.hidden);
      });
    }

    appendExtras(identity, [reset?.summary, importAction]);
    rowMain.append(identity);
    row.append(rowMain);

    if (resetDetailsBox) row.append(resetDetailsBox);

    row.append(
      renderAccountUsagePanel(
        document,
        usageState,
        input.messages,
        input.usageDisplay,
        () => input.onRetryCodexUsage(account.accountId),
        account.planType === "pro" ? "weekly-only" : "all",
      ),
    );
    card.append(row);
  }

  wrapper.append(card);
  return wrapper;
}

function renderApiKeyForm(
  document: Document,
  group: DirectoryGroup,
  directory: ExternalAgentDirectoryController,
  messages: RendererSettingsMessages,
): HTMLFormElement {
  const form = document.createElement("form");
  form.className = "settings-agent-accounts__api-form";
  const formTitle = document.createElement("strong");
  formTitle.textContent = messages.externalAgentAccountApiKeyTitle.replace(
    "{name}",
    group.harnessName,
  );
  const inputs = document.createElement("div");
  inputs.className = "settings-agent-accounts__api-inputs";
  const labelInput = document.createElement("input");
  labelInput.type = "text";
  labelInput.className = "settings-agent-accounts__input";
  labelInput.placeholder = messages.externalAgentAccountLabelPlaceholder;
  labelInput.value = directory.apiKeyLabelDraft;
  labelInput.addEventListener("input", () => {
    directory.apiKeyLabelDraft = labelInput.value;
  });
  const keyInput = document.createElement("input");
  keyInput.type = "password";
  keyInput.className = "settings-agent-accounts__input";
  keyInput.placeholder = messages.externalAgentAccountApiKeyPlaceholder;
  keyInput.autocomplete = "off";
  keyInput.value = directory.apiKeyValueDraft;
  keyInput.addEventListener("input", () => {
    directory.apiKeyValueDraft = keyInput.value;
  });
  inputs.append(labelInput, keyInput);

  const formActions = document.createElement("div");
  formActions.className = "settings-agent-accounts__actions";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "settings-command-button settings-command-button--secondary";
  cancel.textContent = messages.externalAgentAccountCancel;
  cancel.disabled = directory.busy;
  cancel.addEventListener("click", () => {
    directory.closeApiKeyEditor();
  });
  const save = document.createElement("button");
  save.type = "submit";
  save.className = "settings-command-button";
  save.textContent = messages.externalAgentAccountSave;
  save.disabled = directory.busy;
  formActions.append(cancel, save);

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const apiKey = directory.apiKeyValueDraft.trim();
    const label = directory.apiKeyLabelDraft.trim();
    if (!apiKey) {
      directory.setError(group.harnessId, messages.externalAgentAccountApiKeyPlaceholder);
      return;
    }
    void directory
      .addAccount({
        harnessId: group.harnessId,
        apiKey,
        ...(label ? { label } : {}),
      })
      .then((ok) => {
        if (ok) directory.closeApiKeyEditor();
      });
  });

  form.append(formTitle, inputs, formActions);
  return form;
}

function renderSnapshotRow(
  document: Document,
  snapshot: HarnessAccountSnapshot,
  input: UnifiedAccountsRenderInput,
): HTMLElement {
  const row = document.createElement("div");
  row.className = "settings-agent-accounts__row settings-account-row";
  row.dataset.harnessId = snapshot.harnessId;
  row.tabIndex = -1;

  const rawName = snapshot.email ?? snapshot.label ?? snapshot.harnessName;
  const displayName = accountDisplayText(rawName, input.hideEmails);
  row.setAttribute("aria-label", displayName);

  const rowMain = document.createElement("div");
  rowMain.className = "settings-agent-accounts__row-main";

  const identity = document.createElement("div");
  identity.className = "settings-agent-accounts__identity";
  identity.title = input.messages.accountNativeManagementHint.replace(
    "{harness}",
    snapshot.harnessName,
  );

  const titleLine = document.createElement("div");
  titleLine.className = "settings-agent-accounts__name-line";
  const name = document.createElement("strong");
  name.className = "settings-agent-accounts__name";
  name.textContent = displayName;
  name.title = displayName;
  name.translate = false;
  titleLine.append(name);

  if (snapshot.plan) {
    titleLine.append(createPlanBadge(document, snapshot.plan));
  }

  const currentPill = document.createElement("span");
  currentPill.className = "settings-agent-accounts__badge settings-agent-accounts__badge--current";
  currentPill.textContent = input.messages.externalAgentAccountCurrent;
  titleLine.append(currentPill);

  identity.append(titleLine);

  const importAction = input.credentialImportButton(snapshot.harnessId, rawName);
  appendExtras(identity, [importAction]);

  rowMain.append(identity);
  row.append(rowMain);

  const usagePanel = renderSnapshotUsage(document, snapshot, input.messages, input.usageDisplay);
  if (usagePanel) row.append(usagePanel);

  return row;
}

function renderExternalGroup(
  document: Document,
  harnessId: string,
  harnessName: string,
  directoryGroup: DirectoryGroup | undefined,
  snapshots: readonly HarnessAccountSnapshot[],
  input: UnifiedAccountsRenderInput,
  normalizedQuery: string,
): { element: HTMLElement | null; totalCount: number } {
  const attached = directoryGroup
    ? attachSnapshotsToDirectoryAccounts(directoryGroup.accounts, snapshots)
    : { byAccountId: new Map<string, HarnessAccountSnapshot>(), unmatched: [...snapshots] };

  const totalCount = (directoryGroup?.accounts.length ?? 0) + attached.unmatched.length;

  const groupHeaderMatches =
    normalizedQuery === "" ||
    `${harnessName} ${harnessId}`.toLocaleLowerCase().includes(normalizedQuery);

  const matchesDirAccount = (account: DirectoryAccount): boolean => {
    const snap = attached.byAccountId.get(account.id);
    return `${harnessName} ${harnessId} ${account.label} ${account.detail ?? ""} ${snap?.email ?? ""} ${snap?.label ?? ""} ${snap?.plan ?? ""}`
      .toLocaleLowerCase()
      .includes(normalizedQuery);
  };

  const matchesSnapshot = (snapshot: HarnessAccountSnapshot): boolean =>
    `${snapshot.harnessName} ${snapshot.harnessId} ${snapshot.email ?? ""} ${snapshot.label ?? ""} ${snapshot.plan ?? ""}`
      .toLocaleLowerCase()
      .includes(normalizedQuery);

  const visibleDirAccounts = directoryGroup
    ? groupHeaderMatches
      ? directoryGroup.accounts
      : directoryGroup.accounts.filter(matchesDirAccount)
    : [];

  const visibleUnmatched = groupHeaderMatches
    ? attached.unmatched
    : attached.unmatched.filter(matchesSnapshot);

  if (
    normalizedQuery !== "" &&
    !groupHeaderMatches &&
    visibleDirAccounts.length === 0 &&
    visibleUnmatched.length === 0
  ) {
    return { element: null, totalCount };
  }

  const wrapper = document.createElement("div");
  wrapper.className = "settings-agent-accounts__group-wrap";
  wrapper.dataset.harnessId = harnessId;

  let addButton: HTMLButtonElement | null = null;
  if (directoryGroup) {
    addButton = document.createElement("button");
    addButton.type = "button";
    addButton.className = "settings-command-button settings-command-button--secondary";
    addButton.dataset.accountAction = "add";
    addButton.textContent = input.messages.externalAgentAccountAddFor.replace(
      "{name}",
      directoryGroup.harnessName,
    );
    addButton.disabled = input.directory.busy;
    addButton.addEventListener("click", () => {
      input.directory.clearError(directoryGroup.harnessId);
      if (directoryGroup.addMode === "apiKey") {
        input.directory.openApiKeyEditor(directoryGroup.harnessId);
        return;
      }
      void input.directory.addAccount(
        { harnessId: directoryGroup.harnessId },
        input.messages.externalAgentAccountPending,
      );
    });
  }

  wrapper.append(
    createGroupHeader(document, input.messages, {
      icon: createRendererAgentIcon(harnessId, 19, document, input.pluginFor(harnessId)),
      name: harnessName,
      count: totalCount,
      addButton,
    }),
  );

  const card = document.createElement("div");
  card.className = "settings-agent-accounts__card";

  if (directoryGroup) {
    const errorMessage = input.directory.errorFor(directoryGroup.harnessId);
    if (errorMessage) {
      const alert = document.createElement("p");
      alert.className = "settings-agent-accounts__error";
      alert.setAttribute("role", "alert");
      alert.textContent = errorMessage;
      card.append(alert);
    }

    const noticeMessage = input.directory.noticeFor(directoryGroup.harnessId);
    if (noticeMessage) {
      const pendingBar = document.createElement("div");
      pendingBar.className = "settings-agent-accounts__notice-bar";
      const pendingText = document.createElement("span");
      pendingText.className = "settings-agent-accounts__notice";
      pendingText.textContent = noticeMessage;
      const refreshBtn = document.createElement("button");
      refreshBtn.type = "button";
      refreshBtn.className = "settings-command-button settings-command-button--secondary";
      refreshBtn.textContent = input.messages.externalAgentAccountRefresh;
      refreshBtn.disabled = input.directory.busy;
      refreshBtn.addEventListener("click", () => input.directory.refresh());
      pendingBar.append(pendingText, refreshBtn);
      card.append(pendingBar);
    }

    if (
      directoryGroup.addMode === "apiKey" &&
      input.directory.apiKeyEditorHarness === directoryGroup.harnessId
    ) {
      card.append(renderApiKeyForm(document, directoryGroup, input.directory, input.messages));
    }

    if (visibleDirAccounts.length === 0 && visibleUnmatched.length === 0) {
      const empty = document.createElement("p");
      empty.className = "settings-agent-accounts__empty";
      empty.textContent = input.messages.externalAgentAccountEmpty;
      card.append(empty);
    }

    for (const account of visibleDirAccounts) {
      const matchedSnapshot = attached.byAccountId.get(account.id);
      const row = document.createElement("div");
      row.className = "settings-agent-accounts__row settings-account-row";
      row.dataset.accountId = `${directoryGroup.harnessId}:${account.id}`;
      row.dataset.harnessId = directoryGroup.harnessId;
      row.tabIndex = -1;

      const rowMain = document.createElement("div");
      rowMain.className = "settings-agent-accounts__row-main";

      const identity = document.createElement("div");
      identity.className = "settings-agent-accounts__identity";

      const titleLine = document.createElement("div");
      titleLine.className = "settings-agent-accounts__name-line";
      const name = document.createElement("strong");
      name.className = "settings-agent-accounts__name";
      const isGenericLabel = account.label === "本机账号" || account.label === "本机配置";
      const resolvedRawLabel =
        isGenericLabel && (matchedSnapshot?.email || matchedSnapshot?.label)
          ? (matchedSnapshot.email ?? matchedSnapshot.label ?? account.label)
          : account.label;
      const displayedLabel = accountDisplayText(resolvedRawLabel, input.hideEmails);
      name.textContent = displayedLabel;
      name.title = displayedLabel;
      name.translate = false;
      titleLine.append(name);

      if (matchedSnapshot?.plan) {
        titleLine.append(createPlanBadge(document, matchedSnapshot.plan));
      }

      if (account.current) {
        const currentPill = document.createElement("span");
        currentPill.className =
          "settings-agent-accounts__badge settings-agent-accounts__badge--current";
        currentPill.textContent = input.messages.externalAgentAccountCurrent;
        titleLine.append(currentPill);
      }

      const statusPill = document.createElement("span");
      statusPill.className = account.signedIn
        ? "settings-agent-accounts__badge settings-agent-accounts__badge--signed-in"
        : "settings-agent-accounts__badge settings-agent-accounts__badge--pending";
      statusPill.textContent = account.signedIn
        ? input.messages.externalAgentAccountSignedIn
        : input.messages.externalAgentAccountPendingState;
      titleLine.append(statusPill);

      identity.append(titleLine);

      if (account.detail) {
        const detail = document.createElement("span");
        detail.className = "settings-agent-accounts__detail";
        detail.textContent = accountDisplayText(account.detail, input.hideEmails);
        identity.append(detail);
      }

      if (matchedSnapshot) {
        const importAction = input.credentialImportButton(
          matchedSnapshot.harnessId,
          matchedSnapshot.email ?? matchedSnapshot.label ?? account.label,
        );
        appendExtras(identity, [importAction]);
      }

      const actions = document.createElement("div");
      actions.className = "settings-agent-accounts__actions";

      if (!account.current) {
        const use = document.createElement("button");
        use.type = "button";
        use.className = "settings-command-button settings-command-button--secondary";
        use.dataset.accountAction = "select";
        use.textContent = input.messages.externalAgentAccountUse;
        use.disabled = input.directory.busy || !account.signedIn;
        use.addEventListener("click", () => {
          void input.directory.selectAccount(directoryGroup.harnessId, account.id);
        });
        actions.append(use);
      }

      if (account.removable !== false) {
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className =
          "settings-command-button settings-command-button--secondary settings-agent-accounts__remove";
        remove.dataset.accountAction = "remove";
        remove.textContent = input.messages.externalAgentAccountRemove;
        remove.disabled = input.directory.busy;
        remove.addEventListener("click", () => {
          void input.directory.removeAccount(directoryGroup.harnessId, account.id);
        });
        actions.append(remove);
      }

      rowMain.append(identity);
      if (actions.childElementCount > 0) rowMain.append(actions);
      row.append(rowMain);

      if (matchedSnapshot) {
        const usagePanel = renderSnapshotUsage(
          document,
          matchedSnapshot,
          input.messages,
          input.usageDisplay,
        );
        if (usagePanel) row.append(usagePanel);
      }

      if (account.dailyCheckin) {
        const { enabled, today } = account.dailyCheckin;
        const settings = document.createElement("div");
        settings.className = "settings-agent-accounts__checkin";
        const label = document.createElement("label");
        const toggle = document.createElement("input");
        toggle.type = "checkbox";
        toggle.dataset.accountFocus = `${row.dataset.accountId}:daily-checkin`;
        toggle.checked = enabled;
        toggle.disabled = input.directory.busy;
        toggle.addEventListener("change", () => {
          void input.directory.setDailyCheckin({
            harnessId: directoryGroup.harnessId,
            accountId: account.id,
            enabled: toggle.checked,
          });
        });
        label.append(toggle, input.messages.accountDailyCheckin);
        settings.append(label);
        if (enabled || today) {
          const detail = document.createElement("span");
          detail.className = "settings-agent-accounts__detail";
          detail.textContent = formatDailyCheckinStatus(
            input.messages,
            directoryGroup.harnessName,
            enabled,
            today,
          );
          settings.append(detail);
        }
        const claim = document.createElement("button");
        claim.type = "button";
        claim.className =
          "settings-command-button settings-command-button--secondary settings-agent-accounts__checkin-now";
        claim.textContent = input.messages.accountDailyCheckinNow;
        claim.disabled = input.directory.busy || !dailyCheckinClaimable(today);
        claim.addEventListener("click", () => {
          void input.directory.claimDailyCheckin({
            harnessId: directoryGroup.harnessId,
            accountId: account.id,
          });
        });
        settings.append(claim);
        row.append(settings);
      }

      card.append(row);
    }
  }

  for (const snapshot of visibleUnmatched) {
    card.append(renderSnapshotRow(document, snapshot, input));
  }

  wrapper.append(card);
  return { element: wrapper, totalCount };
}

export function renderUnifiedAccountGroups(
  input: UnifiedAccountsRenderInput,
): UnifiedAccountsRenderSummary {
  const document = input.container.ownerDocument;
  input.container.replaceChildren();
  const normalizedQuery = input.query.trim().toLocaleLowerCase();

  let totalAccountCount = input.codexAccounts.length;
  let visibleGroupCount = 0;

  const codexGroup = renderCodexGroup(document, input, normalizedQuery);
  if (codexGroup) {
    input.container.append(codexGroup);
    visibleGroupCount += 1;
  }

  const directoryByHarness = new Map<string, DirectoryGroup>();
  for (const group of input.directory.groups) {
    directoryByHarness.set(group.harnessId, group);
  }

  const snapshotsByHarness = new Map<string, HarnessAccountSnapshot[]>();
  for (const snapshot of input.harnessAccounts) {
    const existing = snapshotsByHarness.get(snapshot.harnessId) ?? [];
    existing.push(snapshot);
    snapshotsByHarness.set(snapshot.harnessId, existing);
  }

  const harnessIds = new Set<string>([...directoryByHarness.keys(), ...snapshotsByHarness.keys()]);

  const sortedEntries = [...harnessIds]
    .map((harnessId) => {
      const directoryGroup = directoryByHarness.get(harnessId);
      const snapshots = snapshotsByHarness.get(harnessId) ?? [];
      const harnessName = directoryGroup?.harnessName ?? snapshots[0]?.harnessName ?? harnessId;
      return { harnessId, harnessName, directoryGroup, snapshots };
    })
    .sort((left, right) => {
      const nameOrder = left.harnessName.localeCompare(right.harnessName, undefined, {
        sensitivity: "base",
      });
      return nameOrder !== 0 ? nameOrder : left.harnessId.localeCompare(right.harnessId);
    });

  for (const entry of sortedEntries) {
    const { element, totalCount } = renderExternalGroup(
      document,
      entry.harnessId,
      entry.harnessName,
      entry.directoryGroup,
      entry.snapshots,
      input,
      normalizedQuery,
    );
    totalAccountCount += totalCount;
    if (element) {
      input.container.append(element);
      visibleGroupCount += 1;
    }
  }

  if (visibleGroupCount === 0) {
    const emptyCard = document.createElement("div");
    emptyCard.className = "settings-agent-accounts__card";
    const empty = document.createElement("p");
    empty.className = "settings-account-empty settings-account-empty--card";
    empty.textContent = normalizedQuery
      ? input.messages.accountNoMatches
      : input.messages.accountEmpty;
    emptyCard.append(empty);
    input.container.append(emptyCard);
  }

  return {
    totalAccountCount,
    visibleGroupCount,
    hasMultiAccountGroups: input.directory.groups.length > 0,
  };
}
