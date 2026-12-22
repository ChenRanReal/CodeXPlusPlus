import {
  credentialImportEnglish,
  credentialImportChinese,
  type CredentialImportMessages,
} from "./credential-import-messages.js";
import {
  delegationEnglish,
  delegationChinese,
  type DelegationMessages,
} from "./delegation-messages.js";
import {
  desktopExtensionsEnglish,
  desktopExtensionsChinese,
  type DesktopExtensionsMessages,
} from "./desktop-extensions-messages.js";
import type { HarnessDailyCheckinResult } from "@codexplus/shared-contracts";
import type { DefaultRendererSettingsPageId } from "./pages.js";
import {
  harnessVersionEnglish,
  harnessVersionChinese,
  type HarnessVersionMessages,
} from "./harness-version-messages.js";

export const RENDERER_SETTINGS_LOCALES = ["en", "zh-CN"] as const;
export const RENDERER_SETTINGS_BRAND_NAME = "CodeX++";
export type RendererSettingsLocale = (typeof RENDERER_SETTINGS_LOCALES)[number];

export const RENDERER_SETTINGS_LANGUAGE_SELECTIONS = ["automatic", "en", "zh-CN", "other"] as const;
export type RendererSettingsLanguageSelection =
  (typeof RENDERER_SETTINGS_LANGUAGE_SELECTIONS)[number];
export type RendererSettingsWritableLanguageSelection = Exclude<
  RendererSettingsLanguageSelection,
  "other"
>;

export interface RendererSettingsLanguageControl {
  readonly available: boolean;
  readonly selection: RendererSettingsLanguageSelection;
  setSelection(selection: RendererSettingsWritableLanguageSelection): Promise<void>;
}

export interface RendererSettingsMessages {
  readonly credentialImports: CredentialImportMessages;
  readonly delegation: DelegationMessages;
  readonly desktopExtensions: DesktopExtensionsMessages;
  readonly locale: RendererSettingsLocale;
  readonly title: string;
  readonly close: string;
  readonly restartAction: string;
  readonly restartActionTitle: string;
  readonly restartConfirmTitle: string;
  readonly restartConfirmDetail: string;
  readonly restartConfirmCancel: string;
  readonly restartConfirmButton: string;
  readonly restartInProgress: string;
  readonly restartInProgressDetail: string;
  readonly restartUnavailable: string;
  readonly restartFailed: string;
  readonly starOnGitHub: string;
  readonly sectionsLabel: string;
  readonly agentsSection: string;
  readonly generalSection: string;
  readonly pluginsSection: string;
  readonly otherSection: string;
  readonly appearanceDescription: string;
  readonly appearanceGroup: string;
  readonly startupDescription: string;
  readonly startupGroup: string;
  readonly startupTitle: string;
  readonly startupDetail: string;
  readonly startupConflict: string;
  readonly startupUnavailable: string;
  readonly startupInvalid: string;
  readonly startupFailed: string;
  readonly loadedSessions: {
    title: string;
    description: string;
    columns: readonly string[];
    empty: string;
    failed: string;
    unavailable: string;
    loading: string;
    minutes: string;
    states: Record<"idle" | "running" | "busy" | "closing" | "failed" | "blocked", string>;
    reasons: Record<
      | "none"
      | "disabled"
      | "timeout"
      | "operation"
      | "background"
      | "identity"
      | "persistence"
      | "closeFailed",
      string
    >;
  };
  readonly idleReleaseSection: string;
  readonly idleReleaseTitle: string;
  readonly idleReleaseDescription: string;
  readonly idleReleaseHelpLabel: string;
  readonly idleReleaseHelp: readonly string[];
  readonly idleReleaseTimeout: string;
  readonly idleReleaseTimeoutDescription: string;
  readonly idleReleaseMinutes: string;
  readonly idleReleaseInvalid: string;
  readonly idleReleasePending: string;
  readonly idleReleaseUnavailable: string;
  readonly idleReleaseFailed: string;
  readonly reasoningSoftWrapTitle: string;
  readonly reasoningSoftWrapDescription: string;
  readonly pageUnavailable: string;
  readonly inDevelopment: string;
  readonly notAvailable: string;
  readonly runtimeCapabilityNotInstalled: string;
  readonly sessionImportHarness: string;
  readonly sessionImportSelectHost: string;
  readonly sessionImportDescription: string;
  readonly sessionImportAvailabilityNote: string;
  readonly sessionImportRefresh: string;
  readonly sessionImportRefreshing: string;
  readonly sessionImportUnavailable: string;
  readonly sessionImportEmpty: string;
  readonly sessionImportSearch: string;
  readonly sessionImportSearchPlaceholder: string;
  readonly sessionImportNoMatches: string;
  readonly sessionImportPageSize: string;
  readonly sessionImportPrevious: string;
  readonly sessionImportNext: string;
  readonly sessionImportPageSummary: string;
  readonly sessionImportLoadFailed: string;
  readonly sessionImportFailed: string;
  readonly sessionImportUntitled: string;
  readonly sessionImportUpdatedAt: string;
  readonly sessionImportSessionId: string;
  readonly sessionImportRunning: string;
  readonly sessionImportRunningHint: string;
  readonly sessionImportAction: string;
  readonly sessionImportImporting: string;
  readonly sessionImportImported: string;
  readonly sessionImportImportedInCodex: string;
  readonly sessionImportOpenFailed: string;
  readonly sessionImportCopyProjectPath: string;
  readonly sessionImportPathCopied: string;
  readonly sessionImportPathCopyFailed: string;
  readonly sessionImportRetryOpen: string;
  readonly sessionImportRetrying: string;
  readonly connectionsDescription: string;
  readonly accountColumnAccount: string;
  readonly accountConnected: string;
  readonly accountDefaultBadge: string;
  readonly accountSearch: string;
  readonly accountEmpty: string;
  readonly externalAgentAccountsTitle: string;
  readonly externalAgentAccountsDescription: string;
  readonly externalAgentAccountAdd: string;
  readonly externalAgentAccountAddFor: string;
  readonly externalAgentAccountCount: string;
  readonly externalAgentAccountCurrent: string;
  readonly externalAgentAccountSignedIn: string;
  readonly externalAgentAccountSignedOut: string;
  readonly externalAgentAccountPendingState: string;
  readonly externalAgentAccountUse: string;
  readonly externalAgentAccountRemove: string;
  readonly externalAgentAccountPending: string;
  readonly externalAgentAccountRefresh: string;
  readonly externalAgentAccountFailed: string;
  readonly externalAgentAccountApiKeyTitle: string;
  readonly externalAgentAccountLabelPlaceholder: string;
  readonly externalAgentAccountApiKeyPlaceholder: string;
  readonly externalAgentAccountSave: string;
  readonly externalAgentAccountCancel: string;
  readonly externalAgentAccountEmpty: string;
  readonly externalAgentManageAccounts: string;
  /** Left-rail ring target: which account and quota window the ring follows. */
  readonly railQuotaMonitorLabel: string;
  readonly railQuotaMonitorAuto: string;
  readonly railQuotaMonitorBadge: string;
  readonly railQuotaMonitorHint: string;
  readonly railQuotaMonitorAutoWindow: string;
  readonly externalAgentAutoUpdateToggle: string;
  readonly accountsPageDescription: string;
  readonly accountQuotaSectionTitle: string;
  readonly accountSwitchFaqTitle: string;
  readonly accountSwitchFaqBody: string;
  readonly accountNoMatches: string;
  readonly accountNativeManagementHint: string;
  readonly accountDefaultHint: string;
  readonly accountCreditsRemaining: string;
  readonly accountCreditsRemainingQuota: string;
  readonly accountCreditsUsedQuota: string;
  readonly accountBalanceRemaining: string;
  /** Formatted balance in the Harness's non-monetary credits. */
  readonly accountCreditBalanceRemaining: string;
  /** Remaining points and the date when that amount expires. */
  readonly accountCreditBalanceExpiration: string;
  /** Link to the provider's credit expiry details. */
  readonly accountCreditBalanceExpiryDetails: string;
  readonly accountDailyCheckin: string;
  readonly accountDailyCheckinNow: string;
  readonly accountDailyCheckinStatusAction: string;
  readonly accountDailyCheckinIdle: string;
  readonly accountDailyCheckinSchedule: string;
  readonly accountDailyCheckinReward: string;
  /** Shown while a failed status read still has another attempt today. */
  readonly accountDailyCheckinReadRetry: string;
  readonly accountDailyCheckinStatuses: Readonly<
    Record<HarnessDailyCheckinResult["status"], string>
  >;
  readonly accountCreditsLoading: string;
  readonly accountCreditsEmpty: string;
  readonly accountCreditsFailed: string;
  readonly accountCreditsRetry: string;
  readonly accountCreditsRefresh: string;
  readonly accountEmailsHide: string;
  readonly accountEmailsShow: string;
  readonly accountLoadFailed: string;
  readonly accountCreditsUsed: string;
  readonly accountCreditsResetAt: string;
  readonly accountCreditsResetIn: string;
  readonly accountCreditsResetPending: string;
  readonly accountCreditsResetPendingHint: string;
  readonly accountCreditsPeriodWeekly: string;
  readonly accountCreditsPeriodMonthly: string;
  readonly accountCreditsPeriodFiveHour: string;
  readonly accountCreditsPeriodSevenDay: string;
  readonly accountCreditsPeriodUnknown: string;
  readonly accountCreditsBuild: string;
  readonly accountResetCredits: string;
  readonly accountResetCreditsDetails: string;
  readonly accountResetCreditsCardExpiry: string;
  readonly connectionAdapter: string;
  readonly connectionHosts: string;
  readonly connectionLocalHost: string;
  readonly connectionRemoteHost: string;
  readonly connectionActiveHost: string;
  readonly connectionReason: string;
  readonly connectionRefresh: string;
  readonly connectionRefreshing: string;
  /** Action to repeat the check for one Harness. */
  readonly connectionRecheck: string;
  readonly connectionViewError: string;
  readonly connectionCopyDetails: string;
  readonly connectionCopied: string;
  readonly connectionCopyFailed: string;
  readonly connectionErrorMessage: string;
  readonly connectionNoRuntime: string;
  readonly connectionStatusReady: string;
  readonly connectionStatusConnected: string;
  readonly connectionLoginRequired: string;
  readonly connectionConfigurationRequired: string;
  readonly connectionConfigurationDescription: string;
  readonly connectionLoginDescription: string;
  readonly connectionStatusChecking: string;
  readonly connectionStatusNotInstalled: string;
  readonly connectionStatusUnavailable: string;
  readonly connectionStatusError: string;
  readonly connectionStatusInstalling: string;
  readonly connectionStatusUninstalling: string;
  readonly harnessUninstall: string;
  readonly harnessUninstallTitle: string;
  readonly harnessUninstallDetail: string;
  readonly harnessUninstallCancel: string;
  readonly harnessUninstallFailed: string;
  readonly connectionStatusUpdating: string;
  readonly connectionStatusUnsupported: string;
  readonly connectionComponent: string;
  readonly connectionStatus: string;
  readonly connectionHostsScrollLeft: string;
  readonly connectionHostsScrollRight: string;
  readonly launchPathLabel: string;
  readonly launchPathPlaceholder: string;
  readonly launchPathWorkbuddyHelp: string;
  readonly launchPathZcodePlaceholder: string;
  readonly launchPathZcodeHelp: string;
  readonly launchPathSave: string;
  readonly launchPathReset: string;
  readonly launchPathRestart: string;
  readonly launchPathSaved: string;
  readonly launchPathAutomatic: string;
  readonly launchPathSaving: string;
  readonly launchPathLoading: string;
  readonly launchPathLoadError: string;
  readonly launchPathSaveError: string;
  readonly connectionOfficialWebsite: string;
  readonly connectionOpenHarnessWeb: string;
  readonly connectionDeepSeekTestedVersions: string;
  readonly connectionInstall: string;
  readonly connectionInstallDescription: string;
  readonly connectionInstallRunning: string;
  readonly harnessVersion: HarnessVersionMessages;
  readonly harnessVersionTitle: string;
  readonly harnessVersionApplicationTitle: string;
  readonly harnessVersionCurrent: string;
  readonly harnessVersionLatest: string;
  readonly harnessVersionChecking: string;
  readonly harnessVersionAvailable: string;
  readonly harnessVersionUpdate: string;
  readonly harnessVersionDownloadUpdate: string;
  readonly harnessUpdateAll: string;
  readonly harnessUpdateAllProgress: string;
  readonly harnessUpdateAllDescription: string;
  readonly harnessUpdateAllResult: string;
  readonly harnessUpdateAllSkipped: string;
  readonly harnessUpdateUnverifiedTitle: string;
  readonly harnessUpdateUnverifiedDetail: string;
  readonly harnessUpdateTargetChangedTitle: string;
  readonly harnessUpdateTargetChangedDetail: string;
  readonly harnessUpdateSkip: string;
  readonly harnessUpdateAnyway: string;
  readonly harnessAutoUpdateSection: string;
  readonly harnessAutoUpdateTitle: string;
  readonly harnessAutoUpdateDescription: string;
  readonly harnessAutoUpdateInterval: string;
  readonly harnessAutoUpdateIntervalDescription: string;
  readonly harnessAutoUpdateHourly: string;
  readonly harnessAutoUpdateEvery6Hours: string;
  readonly harnessAutoUpdateEvery12Hours: string;
  readonly harnessAutoUpdateDaily: string;
  readonly harnessAutoUpdateWeekly: string;
  readonly harnessAutoUpdateTime: string;
  readonly harnessAutoUpdateTimeDescription: string;
  readonly harnessAutoUpdateWeekday: string;
  readonly harnessAutoUpdateWeekdayDescription: string;
  readonly harnessAutoUpdateWeekdays: readonly string[];
  readonly harnessAutoUpdateFailed: string;
  readonly harnessVersionUpdating: string;
  readonly harnessVersionUpToDate: string;
  readonly harnessVersionUpdated: string;
  readonly harnessVersionFailed: string;
  readonly harnessVersionUnsupported: string;
  readonly harnessVersionManual: string;
  readonly harnessVersionNote: string;
  readonly connectionErrorTitle: string;
  readonly connectionErrorLog: string;
  readonly connectionOpenIssue: string;
  readonly connectionIssueDescription: string;
  readonly connectionReadyDescription: string;
  readonly connectionUnavailableDescription: string;
  readonly connectionGroupMoreLabel: string;
  readonly connectionGroupMoreHintTitle: string;
  readonly connectionGroupMoreHintBody: string;
  readonly connectionGroupMoveToMore: string;
  readonly connectionGroupMoveToMain: string;
  readonly connectionGroupDragHandle: string;
  readonly connectionGroupReset: string;
  readonly connectionGroupLoading: string;
  readonly connectionGroupSaving: string;
  readonly connectionGroupSyncFailed: string;
  readonly connectionGroupUnavailable: string;
  readonly connectionLocalHarnessUnsupported: string;
  readonly pickerMoreAgentsLabel: string;
  readonly pickerManageLink: string;
  readonly pickerHideUnusedAgentsCta: string;
  readonly enabled: string;
  readonly disabled: string;
  readonly openSettings: string;
  readonly settingsButtonTitle: string;
  readonly settingsUnavailableTitle: string;
  readonly updateCurrentVersion: string;
  readonly updateInstallation: string;
  readonly updateInstallationNpm: string;
  readonly updateInstallationWindowsInstaller: string;
  readonly updateInstallationMacOsDmg: string;
  readonly updateInstallationLinuxArchive: string;
  readonly updateInstallationUnknown: string;
  readonly updateLatestVersion: string;
  readonly updateUpToDate: string;
  readonly updateAvailable: string;
  readonly updateAndRestart: string;
  readonly updateChecking: string;
  readonly updateDownloading: string;
  readonly updatePreparing: string;
  readonly updateWaitingForExit: string;
  readonly updateInstalling: string;
  readonly updateInstallingNpm: string;
  readonly updateRequestTimeout: string;
  readonly updateServiceUnavailable: string;
  readonly updateReconnecting: string;
  readonly updateResultUnavailable: string;
  readonly updateRestarting: string;
  readonly updateSucceeded: string;
  readonly updateFailed: string;
  readonly updateRecoverySucceeded: string;
  readonly updateRecoveryFailed: string;
  readonly updateWaitingForRegistry: string;
  readonly updateRetry: string;
  readonly updateManualNpmDescription: string;
  readonly updateWindowsInstallerDescription: string;
  readonly updateManualTitle: string;
  readonly updateManualFallbackDescription: string;
  readonly updateCopyCommand: string;
  readonly updateCommandCopied: string;
  readonly updateCopyFailed: string;
  readonly updateDownloadFromReleases: string;
  readonly updateDownloadWindowsInstaller: string;
  readonly updateViewAnnouncement: string;
  readonly releaseAnnouncement: {
    readonly title: string;
    readonly acknowledge: string;
    readonly fullNotes: string;
  };
  readonly updateStarCallout: string;
  readonly updateStarLink: string;
  readonly aboutTagline: string;
  readonly aboutParagraphs: readonly string[];
  readonly aboutOpenSource: string;
  readonly aboutStarCallout: string;
  readonly aboutRepository: string;
  readonly aboutUpstream: string;
  readonly aboutUpstreamRepository: string;
  readonly aboutConsole: string;
  readonly aboutConsoleOpen: string;
  readonly aboutConsoleOpening: string;
  readonly aboutConsoleFailed: string;
  readonly pageLabels: Readonly<Record<DefaultRendererSettingsPageId, string>>;
}

const ENGLISH_MESSAGES: RendererSettingsMessages = Object.freeze({
  credentialImports: credentialImportEnglish,
  delegation: delegationEnglish,
  desktopExtensions: desktopExtensionsEnglish,
  locale: "en",
  title: "Settings",
  close: "Close settings",
  restartAction: `Restart ${RENDERER_SETTINGS_BRAND_NAME}`,
  restartActionTitle: `Restart ${RENDERER_SETTINGS_BRAND_NAME} and Host service`,
  restartConfirmTitle: `Restart ${RENDERER_SETTINGS_BRAND_NAME}?`,
  restartConfirmDetail: `This closes the current window, restarts the background Host service, and reopens ${RENDERER_SETTINGS_BRAND_NAME} automatically. Running tasks will be interrupted; session data is kept.`,
  restartConfirmCancel: "Cancel",
  restartConfirmButton: "Restart",
  restartInProgress: "Restarting…",
  restartInProgressDetail: `Restarting ${RENDERER_SETTINGS_BRAND_NAME} and Host service…`,
  restartUnavailable: "Local Host is currently unavailable. Please try again.",
  restartFailed: "Restart failed. Please try again.",
  starOnGitHub: "Star to support",
  sectionsLabel: "Settings sections",
  agentsSection: "Agents",
  generalSection: "General",
  pluginsSection: "Plugin Pages",
  otherSection: "Other",
  appearanceDescription: "Conversation display and local resource management.",
  appearanceGroup: "Appearance",
  startupDescription: "Open CodeX++ automatically after you sign in.",
  startupGroup: "Start at login",
  startupTitle: "Open CodeX++ at login",
  startupDetail:
    "Opens CodeX++ with the default launch surface and ensures the background Host and Web run. This is separate from background Web autostart.",
  startupConflict:
    "Official Codex Desktop also starts at login. Both would start separately, so turn off Codex's own login item first.",
  startupUnavailable:
    "This Host cannot manage the login item. A local Launcher is required, and remote SSH hosts are not supported.",
  startupInvalid: "The login item is invalid: {reason}",
  startupFailed: "Could not read or save the login startup setting. Try again.",
  loadedSessions: {
    title: "Loaded sessions",
    description:
      "Local external Harnesses only. Refreshes every 10 seconds without waking sessions or resetting activity. Released sessions disappear from this list.",
    columns: ["Session", "Harness", "State", "Since last activity", "Release constraint"],
    empty: "No loaded external sessions.",
    failed: "Could not load session status.",
    unavailable: "Local Host does not support session status or is unavailable.",
    loading: "Loading session status…",
    minutes: "{minutes} min",
    states: {
      idle: "Idle",
      running: "Running",
      busy: "Busy",
      closing: "Releasing",
      failed: "Release failed",
      blocked: "Blocked",
    },
    reasons: {
      none: "—",
      disabled: "Automatic release is off",
      timeout: "Timeout not reached",
      operation: "Turn or Host operation in progress",
      background: "Subagent, steering, command or interaction pending",
      identity: "Session identity unavailable or snapshot-only session",
      persistence: "Persistence or output error",
      closeFailed: "Restart Desktop before retrying",
    },
  },
  idleReleaseSection: "Resource management",
  idleReleaseTitle: "Release idle sessions",
  idleReleaseDescription:
    "Close background instances after the idle timeout; they resume on next use.",
  idleReleaseHelpLabel: "About releasing idle sessions",
  idleReleaseHelp: Object.freeze([
    "After an Agent finishes replying, its background process may continue running and using memory. Keeping more sessions open may increase resource usage.",
    "When enabled, CodeX++ periodically checks sessions and closes background instances once the idle timeout is reached and no tasks or interactions are pending, reducing resource usage. Chat history is not deleted. Opening the session again or sending a message restarts the process.",
  ]),
  idleReleaseTimeout: "Idle timeout",
  idleReleaseTimeoutDescription: "5–1440 minutes.",
  idleReleaseMinutes: "min",
  idleReleaseInvalid: "Enter a whole number from 5 to 1440.",
  idleReleasePending: "Syncing…",
  idleReleaseUnavailable: "Not supported by this Host",
  idleReleaseFailed: "Sync failed, try again",
  reasoningSoftWrapTitle: "Wrap thinking text",
  reasoningSoftWrapDescription: "Wrap long lines in thinking blocks. Shell output is unaffected.",
  pageUnavailable: "Page unavailable",
  inDevelopment: "In development",
  notAvailable: "Not available",
  runtimeCapabilityNotInstalled: "This runtime capability is not installed yet.",
  sessionImportHarness: "Harness",
  sessionImportSelectHost: "Select the Host to import sessions from",
  sessionImportDescription:
    "Sessions keep their original project path. If a folder is not in the Codex sidebar, add it as a project first. Original history remains managed by the Harness.",
  sessionImportAvailabilityNote:
    "Available Harnesses come from the selected Host. If activity is unknown, close the session in its native client before importing to avoid concurrent writes.",
  sessionImportRefresh: "Refresh",
  sessionImportRefreshing: "Loading sessions from the selected Host...",
  sessionImportUnavailable:
    "Session import is unavailable for this Harness or the selected Host protocol. Update the Host/plugin or choose another Harness.",
  sessionImportEmpty: "No sessions are available to import on the selected Host.",
  sessionImportSearch: "Search",
  sessionImportSearchPlaceholder: "Search titles, session IDs or project paths",
  sessionImportNoMatches: "No sessions match your search.",
  sessionImportPageSize: "Per page",
  sessionImportPrevious: "Previous",
  sessionImportNext: "Next",
  sessionImportPageSummary: "Page {page} of {pages} · {total} sessions",
  sessionImportLoadFailed:
    "Sessions could not be loaded from the selected Host. Check directory access or duplicate session IDs, then retry.",
  sessionImportFailed: "The session could not be imported.",
  sessionImportUntitled: "Untitled session",
  sessionImportUpdatedAt: "Updated",
  sessionImportSessionId: "Session ID",
  sessionImportRunning: "Running",
  sessionImportRunningHint:
    "Close this session in its native client before importing, then refresh.",
  sessionImportAction: "Import and open",
  sessionImportImporting: "Importing...",
  sessionImportImported: "Session imported",
  sessionImportImportedInCodex: "Session imported. View it in Codex.",
  sessionImportOpenFailed:
    "The Codex sidebar has not shown it yet. Make sure the folder below is added as a project, then try opening it again.",
  sessionImportCopyProjectPath: "Copy project path",
  sessionImportPathCopied: "Copied",
  sessionImportPathCopyFailed: "Copy failed",
  sessionImportRetryOpen: "Try opening again",
  sessionImportRetrying: "Opening...",
  connectionsDescription:
    "Manage installation, login, and runtime status for external agents on each Host.",
  accountConnected: "Accounts",
  accountDefaultBadge: "Current",
  accountColumnAccount: "Account",
  accountSearch: "Search accounts or Agents…",
  accountEmpty:
    "No current identities found. Sign in through Codex Desktop or your Harness's native client.",
  externalAgentAccountsTitle: "Multi-account agents",
  externalAgentAccountsDescription:
    "Sign in to multiple accounts for Antigravity, TRAE CLI, CodeBuddy, or Claude Code, or add WorkBuddy API Keys. New sessions use the current account.",
  externalAgentAccountAdd: "Add account",
  externalAgentAccountAddFor: "Add {name} account",
  externalAgentAccountCount: "{count} accounts",
  externalAgentAccountCurrent: "Current",
  externalAgentAccountSignedIn: "Signed in",
  externalAgentAccountSignedOut: "Not signed in",
  externalAgentAccountPendingState: "Waiting for sign-in",
  externalAgentAccountUse: "Set current",
  externalAgentAccountRemove: "Remove",
  externalAgentAccountPending: "Sign-in window opened. Click Refresh after signing in.",
  externalAgentAccountRefresh: "Refresh status",
  externalAgentAccountFailed: "Account update failed.",
  externalAgentAccountApiKeyTitle: "Add {name} API Key",
  externalAgentAccountLabelPlaceholder: "Label (optional)",
  externalAgentAccountApiKeyPlaceholder: "Enter API Key",
  externalAgentAccountSave: "Save",
  externalAgentAccountCancel: "Cancel",
  externalAgentAccountEmpty: "No accounts added yet.",
  externalAgentManageAccounts: "Manage accounts",
  railQuotaMonitorLabel: "Monitored",
  railQuotaMonitorAuto: "Auto · current account, tightest limit",
  railQuotaMonitorBadge: "Monitored",
  railQuotaMonitorHint:
    "Choose which account and quota window this ring follows. Auto follows the account marked Current and its tightest limit.",
  railQuotaMonitorAutoWindow: "Auto · tightest limit",
  externalAgentAutoUpdateToggle: "Auto-update settings",
  accountsPageDescription:
    "Manage multiple accounts for external agents and view live quota snapshots for Codex and Harnesses.",
  accountQuotaSectionTitle: "Quota & native identities",
  accountSwitchFaqTitle: "How does switching accounts affect sessions?",
  accountSwitchFaqBody:
    "New sessions start with the account marked Current. Existing or active sessions keep the account and credentials they were launched with. When a Harness has more than one signed-in account, the model menu lists accounts before the model: a draft switches to the selected account, and an open chat starts a new chat on it. Credentials stay locally in each agent's own home directory.",
  accountNoMatches: "No matching accounts.",
  accountNativeManagementHint:
    "This account comes from {harness}'s native authentication. This page only displays identity and limits; manage sign-in, sign-out and switching in the native client.",
  accountDefaultHint: "This is the current identity for all Codex Threads.",
  accountCreditsRemaining: "Remaining",
  accountCreditsRemainingQuota: "Remaining quota",
  accountCreditsUsedQuota: "Used quota",
  accountBalanceRemaining: "remaining balance",
  accountCreditBalanceRemaining: "{amount} credits remaining",
  accountCreditBalanceExpiration: "{amount} credits expire {date}",
  accountCreditBalanceExpiryDetails: "View credit expirations",
  accountDailyCheckin: "Daily check-in",
  accountDailyCheckinNow: "Check in now",
  accountDailyCheckinStatusAction: "Check-in status",
  accountDailyCheckinIdle: "No check-in recorded today",
  accountDailyCheckinSchedule: "Runs daily from 08:00 China time while the Host is running.",
  accountDailyCheckinReward: "Checked in and earned {amount} credits today",
  accountDailyCheckinReadRetry:
    "Today's check-in status could not be read. The Host will try again later.",
  accountDailyCheckinStatuses: {
    pending: "Checking in…",
    claimed: "Checked in today",
    alreadySigned: "Already checked in today",
    ineligible: "Daily check-in is unavailable for this account today",
    unavailable: "Could not read today's check-in status. Check your {harness} sign-in.",
    unconfirmed: "Today's check-in result could not be confirmed. Check in {harness}.",
    busy: "The check-in service is busy. Try again later.",
    retryScheduled: "The check-in service is busy. The Host will retry later.",
    rejected: "{harness} rejected today's automatic check-in.",
  },
  accountCreditsLoading: "Loading limits…",
  accountCreditsEmpty: "No limit data available",
  accountCreditsFailed: "Could not load limits",
  accountCreditsRetry: "Retry",
  accountCreditsRefresh: "Refresh limits",
  accountEmailsHide: "Hide emails",
  accountEmailsShow: "Show emails",
  accountLoadFailed: "Could not load Codex Accounts.",
  accountCreditsUsed: "Used",
  accountCreditsResetAt: "Quota resets: {time}",
  accountCreditsResetIn: "Quota resets in {time}",
  accountCreditsResetPending: "Awaiting refresh",
  accountCreditsResetPendingHint: "The reset time has passed; refresh to check the actual quota.",
  accountCreditsPeriodWeekly: "Weekly limit",
  accountCreditsPeriodMonthly: "Monthly limit",
  accountCreditsPeriodFiveHour: "5-hour",
  accountCreditsPeriodSevenDay: "7-day",
  accountCreditsPeriodUnknown: "Limit",
  accountCreditsBuild: "Build",
  accountResetCredits: "Reset cards",
  accountResetCreditsDetails: "Reset card details",
  accountResetCreditsCardExpiry: "Card {index} · expires {time}",
  connectionAdapter: "Renderer adapter",
  connectionHosts: "Hosts",
  connectionLocalHost: "Local",
  connectionRemoteHost: "Remote Host",
  connectionActiveHost: "Current",
  connectionReason: "Reason",
  connectionRefresh: "Run connection diagnostics",
  connectionRefreshing: "Running diagnostics...",
  connectionRecheck: "Check again",
  connectionViewError: "View error",
  connectionCopyDetails: "Copy diagnostics",
  connectionCopied: "Copied",
  connectionCopyFailed: "Copy failed",
  connectionErrorMessage: "Error message",
  connectionNoRuntime: "The renderer request bridge is not available yet.",
  connectionStatusReady: "Ready",
  connectionStatusConnected: "Connected",
  connectionLoginRequired: "Login required",
  connectionConfigurationRequired: "Setup required",
  connectionConfigurationDescription:
    "Configure a Provider and its required credentials in this Harness on the selected Host, then check the connection again.",
  connectionLoginDescription:
    "Complete login or authentication setup in this Harness on the selected Host, then check the connection again.",
  connectionStatusChecking: "Checking",
  connectionStatusNotInstalled: "Not installed",
  connectionStatusUnavailable: "Unavailable",
  connectionStatusError: "Error",
  connectionStatusInstalling: "Installing",
  connectionStatusUninstalling: "Uninstalling…",
  harnessUninstall: "Uninstall automatically",
  harnessUninstallTitle: "Uninstall {name}?",
  harnessUninstallDetail:
    "This removes the selected installation from {host}. Your settings and conversation history are kept.",
  harnessUninstallCancel: "Cancel",
  harnessUninstallFailed:
    "Could not confirm the uninstall. Check the CLI installation and try again.",
  connectionStatusUpdating: "Updating",
  connectionStatusUnsupported: "Unsupported",
  connectionComponent: "Component",
  connectionStatus: "Status",
  connectionHostsScrollLeft: "Show previous Hosts",
  connectionHostsScrollRight: "Show more Hosts",
  launchPathLabel: "Installed application path",
  launchPathPlaceholder: "Installation folder, e.g. D:\\program\\WorkBuddy",
  launchPathWorkbuddyHelp:
    "This integration requires the WorkBuddy app. If it is not detected automatically, enter its installation folder. CodeX++ locates the required files inside it. Restart CodeX++ after saving to apply.",
  launchPathZcodePlaceholder:
    "Application path, e.g. /Applications/ZCode.app or D:\\program\\ZCode",
  launchPathZcodeHelp:
    "This integration requires the ZCode Desktop app. If it is not detected automatically, enter its application path (the .app bundle on macOS, the installation folder on Windows and Linux). CodeX++ locates the required files inside it. Restart CodeX++ after saving to apply.",
  launchPathSave: "Save path",
  launchPathReset: "Clear override",
  launchPathRestart: "Saved. Restart CodeX++ to apply; running sessions are unchanged.",
  launchPathSaved: "This Host is using the saved override. Availability is checked separately.",
  launchPathAutomatic:
    "No saved override. Uses environment configuration, then automatic discovery.",
  launchPathSaving: "Saving…",
  launchPathLoading: "Loading launch settings…",
  launchPathLoadError:
    "Could not load launch settings. Save an installation directory or reset to automatic discovery to replace them.",
  launchPathSaveError:
    "Could not save. Enter an existing absolute installation folder on this Host and check configuration permissions.",
  connectionOfficialWebsite: "Visit official website",
  connectionOpenHarnessWeb: "Open DeepSeek Harness Web",
  connectionDeepSeekTestedVersions:
    "Supported DSH versions: 0.1.7-rc.1, 0.1.7-rc.2, 0.2.0-rc.1, 0.2.0-rc.2, 0.2.1-rc.1, 0.2.1-rc.2, 0.2.1-rc.3, 0.2.1-rc.4, 0.2.1-rc.5, 0.2.2-rc.1 and 0.2.2-rc.2. Versions newer than 0.2.2-rc.2 can be tried, but compatibility may be limited; versions older than 0.1.7-rc.1 must be upgraded first.",
  connectionInstall: "Install",
  connectionInstallDescription: "This Harness was not detected.",
  connectionInstallRunning:
    "Installing on the selected Host. You can leave this page; login or setup may still be required afterward.",
  harnessVersion: harnessVersionEnglish,
  harnessVersionTitle: "Harness CLI version",
  harnessVersionApplicationTitle: "Application version",
  harnessVersionCurrent: "Current version",
  harnessVersionLatest: "Latest version",
  harnessVersionChecking: "Checking versions…",
  harnessVersionAvailable: "Update available",
  harnessVersionUpdate: "Update",
  harnessVersionDownloadUpdate: "Download update",
  harnessUpdateAll: "Update all",
  harnessUpdateAllProgress: "Updating",
  harnessUpdateAllDescription: "Update all eligible Harnesses on the selected Host.",
  harnessUpdateAllResult: "Updated {succeeded}; failed {failed}.",
  harnessUpdateAllSkipped: "Skipped {skipped}.",
  harnessUpdateUnverifiedTitle: "Update to an unverified version?",
  harnessUpdateUnverifiedDetail:
    "{name} {target} has not been verified with this adapter. The latest verified version is {verified}.",
  harnessUpdateTargetChangedTitle: "Confirm the new update target",
  harnessUpdateTargetChangedDetail: "The update target changed to {name} {target}.",
  harnessUpdateSkip: "Skip this update",
  harnessUpdateAnyway: "Update anyway",
  harnessAutoUpdateSection: "Update settings",
  harnessAutoUpdateTitle: "Automatic updates",
  harnessAutoUpdateDescription:
    "Check this computer on the selected schedule and install Harness updates that can be applied here. A notice appears at the top of the window and in the system notification area when something changes.",
  harnessAutoUpdateInterval: "Frequency",
  harnessAutoUpdateIntervalDescription: "How often to check.",
  harnessAutoUpdateHourly: "Every hour",
  harnessAutoUpdateEvery6Hours: "Every 6 hours",
  harnessAutoUpdateEvery12Hours: "Every 12 hours",
  harnessAutoUpdateDaily: "Every day",
  harnessAutoUpdateWeekly: "Every week",
  harnessAutoUpdateTime: "Time",
  harnessAutoUpdateTimeDescription:
    "Daily and weekly runs use this time. Shorter intervals repeat from it.",
  harnessAutoUpdateWeekday: "Day",
  harnessAutoUpdateWeekdayDescription: "Used for the weekly schedule.",
  harnessAutoUpdateWeekdays: [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
  ],
  harnessAutoUpdateFailed: "Could not save update settings.",
  harnessVersionUpdating: "Updating…",
  harnessVersionUpToDate: "Up to date",
  harnessVersionUpdated:
    "Update verified. New sessions that reuse a running Harness process may still use the old version until that process restarts.",
  harnessVersionFailed:
    "Could not complete the operation. Check the network connection or native installation.",
  harnessVersionUnsupported: "This Host or plugin does not support CLI version management.",
  harnessVersionManual: "Use the original installer to update this installation.",
  harnessVersionNote:
    "Updates only the Harness CLI on the selected Host. Existing sessions keep running, and the update continues if you leave this page.",
  connectionErrorTitle: "Connection check failed",
  connectionErrorLog: "Error log",
  connectionOpenIssue: "Open GitHub Issue",
  connectionIssueDescription:
    "Copy the error log and include the Host and reproduction steps when reporting the issue.",
  connectionReadyDescription: "This component is available on the selected Host.",
  connectionUnavailableDescription:
    "This component is not currently available on the selected Host.",
  connectionGroupMoreLabel: "More",
  connectionGroupMoreHintTitle: "Drag Agents here to collapse the ones you rarely use",
  connectionGroupMoreHintBody: "They fold into the picker's “More Agents” group",
  connectionGroupMoveToMore: "Move to More",
  connectionGroupMoveToMain: "Move back to Main",
  connectionGroupDragHandle: "Drag to reorder",
  connectionGroupReset: "Reset order",
  connectionGroupLoading: "Loading shared Harness order…",
  connectionGroupSaving: "Saving shared Harness order…",
  connectionGroupSyncFailed:
    "Could not sync Harness order. The last confirmed order is shown; check CodeX++ and retry your change.",
  connectionGroupUnavailable:
    "Harness order is read-only because the local connection does not support it. The last confirmed order is kept.",
  connectionLocalHarnessUnsupported:
    "This local connection does not support external Harnesses. You can still use Codex. On Windows, if Agent environment is set to WSL, switch it to Windows in Codex Settings → General, then restart Desktop through CodeX++. To use Harnesses installed in WSL, connect to WSL through Remote SSH instead.",
  pickerMoreAgentsLabel: "More agents",
  pickerManageLink: "Manage",
  pickerHideUnusedAgentsCta: "Hide unused agents",
  enabled: "Enabled",
  disabled: "Disabled",
  openSettings: `Open ${RENDERER_SETTINGS_BRAND_NAME} settings`,
  settingsButtonTitle: `${RENDERER_SETTINGS_BRAND_NAME} settings`,
  settingsUnavailableTitle: `${RENDERER_SETTINGS_BRAND_NAME} settings unavailable`,
  updateCurrentVersion: "Current version",
  updateInstallation: "Installation method",
  updateInstallationNpm: "npm",
  updateInstallationWindowsInstaller: "Windows installer",
  updateInstallationMacOsDmg: "macOS DMG",
  updateInstallationLinuxArchive: "Linux archive (.tar.gz)",
  updateInstallationUnknown: "Unknown",
  updateLatestVersion: "Latest version",
  updateUpToDate: "You are up to date.",
  updateAvailable: "A new version is available.",
  updateAndRestart: "Update",
  updateChecking: "Checking for updates...",
  updateDownloading: "Downloading update...",
  updatePreparing: "Preparing update...",
  updateWaitingForExit: "Waiting for the application to close...",
  updateInstalling: "Installing update...",
  updateInstallingNpm: "Installing update through npm...",
  updateRequestTimeout:
    "The update service did not respond. Download the latest version from GitHub Releases below.",
  updateServiceUnavailable:
    "Automatic updates are unavailable right now. Download the latest version from GitHub Releases below.",
  updateReconnecting: "Waiting for the update service to reconnect...",
  updateResultUnavailable:
    "The update result could not be confirmed. Reopen Updates later to check its status.",
  updateRestarting: "Restarting to finish the update...",
  updateSucceeded: "Update installed successfully.",
  updateFailed: "Update failed.",
  updateRecoverySucceeded: "The previous version was restarted and is still available.",
  updateRecoveryFailed:
    "The previous version could not be restarted either; update manually as described below.",
  updateWaitingForRegistry:
    "This version is released, but your npm registry does not have it yet. Try again later.",
  updateRetry: "Retry",
  updateManualNpmDescription:
    "To update manually, quit CodeX++, then copy and run the update command in a terminal.",
  updateWindowsInstallerDescription:
    "To update manually, download and run the installer for this system.",
  updateManualTitle: "Manual update",
  updateManualFallbackDescription:
    "The automatic update did not complete. Copy and run the update command in a terminal, then quit Codex and relaunch it through CodeX++.",
  updateCopyCommand: "Copy command",
  updateCommandCopied: "Copied",
  updateCopyFailed: "Copy failed",
  updateDownloadFromReleases: "Download from GitHub Releases",
  updateDownloadWindowsInstaller: "Download Windows installer",
  updateViewAnnouncement: "View release announcement",
  releaseAnnouncement: Object.freeze({
    title: "Release announcement",
    acknowledge: "Got it",
    fullNotes: "View full release notes",
  }),
  updateStarCallout: "If CodeX++ has helped you, please Star it on GitHub. It means a lot to us 👉",
  updateStarLink: "GitHub",
  aboutTagline: "Run local Agents in Codex Desktop and let them collaborate",
  aboutParagraphs: Object.freeze([
    "CodeX++ is a personal branch of CodexHost v0.26.1. On Windows it opens Codex Desktop from its launcher and keeps data in .codexplus-lite.",
    "CodexHost is maintained by BytePioneer-AI. It runs Pi, Claude Code, and other Agent Harnesses inside Codex Desktop, keeps the official interface and each Harness's native capabilities, and uses # to delegate a separate chat in the same project. This branch follows that design. Thanks to the original authors.",
    "This branch includes the Harnesses adapted in that version, plus a task board, workflows, automatic tasks, quota display, and Harness account selection from the model menu. Each Agent uses the local program and its own login and model settings.",
  ]),
  aboutOpenSource: "Source for this branch:",
  aboutStarCallout: "⭐ If this project helps you, please give us a Star! ⭐",
  aboutRepository: "CodeX++ repository",
  aboutUpstream: "Referenced project:",
  aboutUpstreamRepository: "CodexHost",
  aboutConsole:
    "The CodeX++ console runs outside Codex Desktop. It shows startup diagnostics and logs, and can update CodeX++ even when Codex cannot start.",
  aboutConsoleOpen: "Open console",
  aboutConsoleOpening: "Opening…",
  aboutConsoleFailed: "The console could not be opened",
  pageLabels: Object.freeze({
    connections: "External Agents",
    "host-schedules": "Automatic tasks",
    workflows: "Workflows",
    "mobile-web": "Phone & browser",
    "remote-connections": "Other computers (SSH)",
    appearance: "General",
    startup: "Startup",
    "desktop-extensions": "Plugins",
    accounts: "Accounts",
    delegation: "Multi-Agent",
    "session-import": "Session Import",
    "usage-statistics": "Usage statistics",
    updates: "Updates",
    about: "About",
  }),
});

const CHINESE_MESSAGES: RendererSettingsMessages = Object.freeze({
  credentialImports: credentialImportChinese,
  delegation: delegationChinese,
  desktopExtensions: desktopExtensionsChinese,
  locale: "zh-CN",
  title: "设置",
  close: "关闭设置",
  restartAction: `重启 ${RENDERER_SETTINGS_BRAND_NAME}`,
  restartActionTitle: `一键重启 ${RENDERER_SETTINGS_BRAND_NAME} 与后台 Host 服务`,
  restartConfirmTitle: `重启 ${RENDERER_SETTINGS_BRAND_NAME}？`,
  restartConfirmDetail: `将关闭当前窗口并重启后台 Host 服务，然后自动重新打开 ${RENDERER_SETTINGS_BRAND_NAME}。正在运行的任务会被中断，会话数据会保留。`,
  restartConfirmCancel: "取消",
  restartConfirmButton: "确认重启",
  restartInProgress: "正在重启…",
  restartInProgressDetail: `正在重启 ${RENDERER_SETTINGS_BRAND_NAME} 与 Host 服务，请稍候…`,
  restartUnavailable: "本地 Host 当前不可用，请稍后重试。",
  restartFailed: "重启失败，请稍后重试。",
  starOnGitHub: "Star 支持",
  sectionsLabel: "设置分类",
  agentsSection: "智能体",
  generalSection: "通用",
  pluginsSection: "插件页面",
  otherSection: "其他",
  appearanceDescription: "会话显示与本地资源管理。",
  appearanceGroup: "外观",
  startupDescription: "登录系统后自动打开 CodeX++。",
  startupGroup: "开机启动",
  startupTitle: "登录时打开 CodeX++",
  startupDetail:
    "按默认启动方式打开 CodeX++，并确保后台 Host 与 Web 已运行。它与后台 Web 自启是两项独立设置。",
  startupConflict:
    "官方 Codex Desktop 也开启了开机启动。两者会在登录时各启动一份，请先在 Codex 中关闭它自己的开机启动。",
  startupUnavailable: "当前 Host 无法管理开机启动。需要本地 Launcher，远程 SSH 主机不支持。",
  startupInvalid: "开机启动项无效：{reason}",
  startupFailed: "无法读取或保存开机启动设置，请重试。",
  loadedSessions: {
    title: "已加载会话",
    description:
      "仅显示本地外部 Harness。每 10 秒刷新，不唤醒会话、不重置活动时间。释放后的会话从列表移除。",
    columns: ["会话", "Harness", "状态", "距最后活动", "暂不能释放的原因"],
    empty: "暂无已加载的外部会话。",
    failed: "无法加载会话状态。",
    unavailable: "本地 Host 不支持会话状态查询或当前不可用。",
    loading: "正在加载会话状态…",
    minutes: "{minutes} 分钟",
    states: {
      idle: "空闲",
      running: "执行中",
      busy: "忙碌",
      closing: "释放中",
      failed: "释放失败",
      blocked: "不可释放",
    },
    reasons: {
      none: "—",
      disabled: "自动释放已关闭",
      timeout: "尚未达到超时",
      operation: "任务或 Host 操作尚未结束",
      background: "存在子任务、转向、命令或待处理交互",
      identity: "缺少可恢复身份或仅有快照",
      persistence: "持久化或输出异常",
      closeFailed: "需重启 Desktop 后重试",
    },
  },
  idleReleaseSection: "资源管理",
  idleReleaseTitle: "自动释放空闲会话",
  idleReleaseDescription: "空闲超时后关闭后台实例，再次使用时自动恢复。",
  idleReleaseHelpLabel: "自动释放空闲会话说明",
  idleReleaseHelp: Object.freeze([
    "Agent 回复结束后，后台进程可能仍在运行并占用内存。打开的会话越多，资源占用可能越大。",
    "开启后，CodeX++ 会定期检查，在会话空闲达到设定时间、且没有任务或待处理交互时，自动关闭后台实例，减少资源占用。聊天记录不会删除，再次打开或发送消息时会重新启动该进程。",
  ]),
  idleReleaseTimeout: "空闲超时",
  idleReleaseTimeoutDescription: "5～1440 分钟。",
  idleReleaseMinutes: "分钟",
  idleReleaseInvalid: "请输入 5～1440 之间的整数。",
  idleReleasePending: "同步中…",
  idleReleaseUnavailable: "当前 Host 不支持",
  idleReleaseFailed: "同步失败，请重试",
  reasoningSoftWrapTitle: "换行显示思考文本",
  reasoningSoftWrapDescription: "思考块中的长行自动换行，不影响 Shell 输出。",
  pageUnavailable: "页面不可用",
  inDevelopment: "开发中",
  notAvailable: "暂不可用",
  runtimeCapabilityNotInstalled: "运行时尚未安装该项能力，因此暂不可用。",
  sessionImportHarness: "Harness",
  sessionImportSelectHost: "请选择要导入会话的 Host",
  sessionImportDescription:
    "会话将保留原始项目路径；若该文件夹尚未出现在 Codex 侧栏，请先将其添加为项目。原始历史仍由 Harness 管理。",
  sessionImportAvailabilityNote:
    "可选 Harness 来自当前 Host。运行状态未知时，请先在原生客户端关闭该会话再导入，避免同时写入。",
  sessionImportRefresh: "刷新",
  sessionImportRefreshing: "正在读取当前 Host 上的会话……",
  sessionImportUnavailable:
    "该 Harness 或当前 Host 协议暂不支持会话导入，请更新 Host/插件或选择其他 Harness。",
  sessionImportEmpty: "当前 Host 上没有可导入的会话。",
  sessionImportSearch: "搜索",
  sessionImportSearchPlaceholder: "搜索标题、会话 ID 或项目路径",
  sessionImportNoMatches: "没有匹配的会话。",
  sessionImportPageSize: "每页",
  sessionImportPrevious: "上一页",
  sessionImportNext: "下一页",
  sessionImportPageSummary: "第 {page} / {pages} 页 · 共 {total} 条",
  sessionImportLoadFailed: "无法读取当前 Host 上的会话，请检查目录访问权限或重复的会话 ID 后重试。",
  sessionImportFailed: "无法导入该会话。",
  sessionImportUntitled: "未命名会话",
  sessionImportUpdatedAt: "更新时间",
  sessionImportSessionId: "会话 ID",
  sessionImportRunning: "运行中",
  sessionImportRunningHint: "请先在原生客户端关闭该会话，再刷新并导入。",
  sessionImportAction: "导入并打开",
  sessionImportImporting: "正在导入……",
  sessionImportImported: "会话已导入",
  sessionImportImportedInCodex: "导入成功，请在 Codex 中查看。",
  sessionImportOpenFailed: "Codex 侧栏尚未显示该会话。请确认以下文件夹已添加为项目，然后重试打开。",
  sessionImportCopyProjectPath: "复制项目路径",
  sessionImportPathCopied: "已复制",
  sessionImportPathCopyFailed: "复制失败",
  sessionImportRetryOpen: "重试打开",
  sessionImportRetrying: "正在打开……",
  connectionsDescription:
    "管理 Claude Code、TRAE CLI、Antigravity、CodeBuddy 等外部智能体的安装、登录和可用状态。",
  accountConnected: "账号",
  accountDefaultBadge: "当前",
  accountColumnAccount: "账号",
  accountSearch: "搜索账号或 Agent…",
  accountEmpty: "尚未识别到当前身份，请在 Codex Desktop 或对应 Harness 的原生客户端登录。",
  externalAgentAccountsTitle: "外部智能体多账号",
  externalAgentAccountsDescription:
    "为 Antigravity、TRAE CLI、CodeBuddy、Claude Code 添加多个登录账号，或添加 WorkBuddy 的 API Key；新建会话自动使用当前账号。",
  externalAgentAccountAdd: "添加账号",
  externalAgentAccountAddFor: "添加 {name} 账号",
  externalAgentAccountCount: "{count} 个账号",
  externalAgentAccountCurrent: "当前",
  externalAgentAccountSignedIn: "已登录",
  externalAgentAccountSignedOut: "未登录",
  externalAgentAccountPendingState: "待登录",
  externalAgentAccountUse: "设为当前",
  externalAgentAccountRemove: "移除",
  externalAgentAccountPending: "已打开登录流程，完成登录后点击“刷新状态”。",
  externalAgentAccountRefresh: "刷新状态",
  externalAgentAccountFailed: "账号操作失败，请重试。",
  externalAgentAccountApiKeyTitle: "添加 {name} API Key",
  externalAgentAccountLabelPlaceholder: "账号备注（可选）",
  externalAgentAccountApiKeyPlaceholder: "请输入 API Key",
  externalAgentAccountSave: "保存",
  externalAgentAccountCancel: "取消",
  externalAgentAccountEmpty: "尚未添加账号，点击右上角按钮添加。",
  externalAgentManageAccounts: "管理账号",
  railQuotaMonitorLabel: "默认监控",
  railQuotaMonitorAuto: "自动 · 当前账号 · 最紧张额度",
  railQuotaMonitorBadge: "监控中",
  railQuotaMonitorHint:
    "选择左侧圆环跟随的账号与额度窗口。自动会跟随标为“当前”的账号及其最紧张的额度窗口。",
  railQuotaMonitorAutoWindow: "自动 · 最紧张额度",
  externalAgentAutoUpdateToggle: "自动更新设置",
  accountsPageDescription: "管理多个外部智能体账号，并查看 Codex 与各 Harness 的实时额度。",
  accountQuotaSectionTitle: "额度与原生登录",
  accountSwitchFaqTitle: "账号切换如何影响会话？",
  accountSwitchFaqBody:
    "新建会话会自动使用标为“当前”的账号；已经打开或运行中的会话会继续使用启动时的账号和配置目录，互不干扰。某个 Harness 有多个已登录账号时，选模型菜单会在模型项之前列出账号：草稿改用所选账号，已打开的对话会另开一个使用所选账号的新对话。凭据仅保存在本地原生目录中。",
  accountNoMatches: "没有匹配的账号。",
  accountNativeManagementHint:
    "此账号来自 {harness} 的原生登录。这里只读展示身份与额度；登录、退出和切换请在其原生客户端中完成。",
  accountDefaultHint: "所有 Codex 会话当前使用此身份。",
  accountCreditsRemaining: "剩余",
  accountCreditsRemainingQuota: "剩余额度",
  accountCreditsUsedQuota: "已用额度",
  accountBalanceRemaining: "剩余余额",
  accountCreditBalanceRemaining: "剩余 {amount} 积分",
  accountCreditBalanceExpiration: "{date} 到期 {amount} 积分",
  accountCreditBalanceExpiryDetails: "查看积分到期明细",
  accountDailyCheckin: "每日自动签到",
  accountDailyCheckinNow: "立即签到",
  accountDailyCheckinStatusAction: "签到状态",
  accountDailyCheckinIdle: "今天还没有签到记录",
  accountDailyCheckinSchedule: "Host 运行时，每天北京时间 08:00 后执行。",
  accountDailyCheckinReward: "今日已签到，领取 {amount} 积分",
  accountDailyCheckinReadRetry: "暂时无法读取今天的签到状态，Host 稍后会再试。",
  accountDailyCheckinStatuses: {
    pending: "正在签到…",
    claimed: "今日已签到",
    alreadySigned: "今天已经签到",
    ineligible: "此账号今天无法参加签到",
    unavailable: "无法读取今天的签到状态，请检查 {harness} 登录。",
    unconfirmed: "无法确认今天的签到结果，请在 {harness} 中查看。",
    busy: "签到服务当前繁忙，请稍后再试。",
    retryScheduled: "签到服务当前繁忙，Host 稍后会自动重试。",
    rejected: "{harness} 拒绝了今天的自动签到请求。",
  },
  accountCreditsLoading: "正在读取额度…",
  accountCreditsEmpty: "暂无额度数据",
  accountCreditsFailed: "额度读取失败",
  accountCreditsRetry: "重试",
  accountCreditsRefresh: "刷新额度",
  accountEmailsHide: "隐藏邮箱",
  accountEmailsShow: "显示邮箱",
  accountLoadFailed: "无法加载 Codex 账号。",
  accountCreditsUsed: "已用",
  accountCreditsResetAt: "额度重置时间：{time}",
  accountCreditsResetIn: "距重置还有 {time}",
  accountCreditsResetPending: "待刷新",
  accountCreditsResetPendingHint: "重置时间已到，请刷新以确认实际额度。",
  accountCreditsPeriodWeekly: "周额度",
  accountCreditsPeriodMonthly: "月额度",
  accountCreditsPeriodFiveHour: "5 小时",
  accountCreditsPeriodSevenDay: "7 天",
  accountCreditsPeriodUnknown: "额度",
  accountCreditsBuild: "Build",
  accountResetCredits: "重置卡",
  accountResetCreditsDetails: "重置卡详情",
  accountResetCreditsCardExpiry: "第 {index} 张 · {time}到期",
  connectionAdapter: "Renderer 适配器",
  connectionHosts: "Host 列表",
  connectionLocalHost: "本地",
  connectionRemoteHost: "远程 Host",
  connectionActiveHost: "当前",
  connectionReason: "原因",
  connectionRefresh: "重新诊断连接",
  connectionRefreshing: "正在诊断...",
  connectionRecheck: "重新检查",
  connectionViewError: "查看错误",
  connectionCopyDetails: "复制诊断信息",
  connectionCopied: "已复制",
  connectionCopyFailed: "复制失败",
  connectionErrorMessage: "错误信息",
  connectionNoRuntime: "Renderer 请求桥尚未可用。",
  connectionStatusReady: "正常",
  connectionStatusConnected: "已连接",
  connectionLoginRequired: "需要登录",
  connectionConfigurationRequired: "需要配置",
  connectionConfigurationDescription:
    "请在所选 Host 上配置该 Harness 的 Provider 及所需认证信息，然后重新检测连接。",
  connectionLoginDescription: "请在所选 Host 上完成该 Harness 的登录或认证配置，然后重新检测连接。",
  connectionStatusChecking: "检查中",
  connectionStatusNotInstalled: "未安装",
  connectionStatusUnavailable: "不可用",
  connectionStatusError: "错误",
  connectionStatusInstalling: "安装中",
  connectionStatusUninstalling: "卸载中…",
  harnessUninstall: "一键卸载",
  harnessUninstallTitle: "卸载 {name}？",
  harnessUninstallDetail: "这会从「{host}」卸载当前检测到的安装，并保留设置和对话记录。",
  harnessUninstallCancel: "取消",
  harnessUninstallFailed: "无法确认卸载结果。请检查 CLI 的安装状态后重试。",
  connectionStatusUpdating: "更新中",
  connectionStatusUnsupported: "不支持",
  connectionComponent: "组件",
  connectionStatus: "状态",
  connectionHostsScrollLeft: "查看前面的 Host",
  connectionHostsScrollRight: "查看更多 Host",
  launchPathLabel: "应用安装路径",
  launchPathPlaceholder: "填写安装目录，例如 D:\\program\\WorkBuddy",
  launchPathWorkbuddyHelp:
    "此接入依赖 WorkBuddy 应用。若未自动识别，请填写应用安装目录，CodeX++ 会自动定位所需文件。保存后重启 CodeX++ 生效。",
  launchPathZcodePlaceholder: "填写应用路径，例如 /Applications/ZCode.app 或 D:\\program\\ZCode",
  launchPathZcodeHelp:
    "此接入依赖 ZCode Desktop 应用。若未自动识别，请填写应用路径（macOS 为 .app，Windows 和 Linux 为安装目录），CodeX++ 会自动定位所需文件。保存后重启 CodeX++ 生效。",
  launchPathSave: "保存路径",
  launchPathReset: "清除自定义路径",
  launchPathRestart: "已保存，重启 CodeX++ 后生效；当前运行中的会话不受影响。",
  launchPathSaved: "此 Host 正在使用已保存的路径；是否可用仍以连接检测结果为准。",
  launchPathAutomatic: "未设置自定义路径，使用环境变量配置或自动发现。",
  launchPathSaving: "正在保存…",
  launchPathLoading: "正在读取启动设置…",
  launchPathLoadError: "无法读取启动设置。保存安装目录或恢复自动发现即可替换。",
  launchPathSaveError: "保存失败。请填写此 Host 上实际存在的安装目录绝对路径，并确认配置目录可写。",
  connectionOfficialWebsite: "访问官网",
  connectionOpenHarnessWeb: "打开 DeepSeek Harness Web",
  connectionDeepSeekTestedVersions:
    "支持 DSH 版本：0.1.7-rc.1、0.1.7-rc.2、0.2.0-rc.1、0.2.0-rc.2、0.2.1-rc.1、0.2.1-rc.2、0.2.1-rc.3、0.2.1-rc.4、0.2.1-rc.5、0.2.2-rc.1 和 0.2.2-rc.2。高于 0.2.2-rc.2 的版本可以尝试连接，但适配度可能有限；低于 0.1.7-rc.1 的版本需要先升级。",
  connectionInstall: "安装",
  connectionInstallDescription: "尚未检测到该 Harness。",
  connectionInstallRunning: "正在所选 Host 上安装，离开页面不会中断。安装后可能仍需登录或配置。",
  harnessVersion: harnessVersionChinese,
  harnessVersionTitle: "Harness CLI 版本",
  harnessVersionApplicationTitle: "应用版本",
  harnessVersionCurrent: "当前版本",
  harnessVersionLatest: "最新版本",
  harnessVersionChecking: "正在检查版本…",
  harnessVersionAvailable: "有更新",
  harnessVersionUpdate: "更新",
  harnessVersionDownloadUpdate: "下载更新",
  harnessUpdateAll: "全部更新",
  harnessUpdateAllProgress: "更新中",
  harnessUpdateAllDescription: "更新当前 Host 上支持自动更新且有新版本的 Harness。",
  harnessUpdateAllResult: "已更新 {succeeded} 项，{failed} 项失败。",
  harnessUpdateAllSkipped: "已跳过 {skipped} 项。",
  harnessUpdateUnverifiedTitle: "更新到未经验证的版本？",
  harnessUpdateUnverifiedDetail:
    "当前适配器尚未验证 {name} {target}，最新已验证版本为 {verified}。",
  harnessUpdateTargetChangedTitle: "确认新的更新目标",
  harnessUpdateTargetChangedDetail: "更新目标已变更为 {name} {target}。",
  harnessUpdateSkip: "跳过此项",
  harnessUpdateAnyway: "继续更新",
  harnessAutoUpdateSection: "更新设置",
  harnessAutoUpdateTitle: "自动更新",
  harnessAutoUpdateDescription:
    "按所选频率检查这台电脑，并自动安装可以在这里完成的 Harness 更新。有变化时，窗口顶部和系统通知栏会提醒。",
  harnessAutoUpdateInterval: "频率",
  harnessAutoUpdateIntervalDescription: "多久检查一次。",
  harnessAutoUpdateHourly: "每小时",
  harnessAutoUpdateEvery6Hours: "每 6 小时",
  harnessAutoUpdateEvery12Hours: "每 12 小时",
  harnessAutoUpdateDaily: "每天",
  harnessAutoUpdateWeekly: "每周",
  harnessAutoUpdateTime: "时间",
  harnessAutoUpdateTimeDescription: "每天和每周在这个时刻运行。更短的频率从这个时刻起重复。",
  harnessAutoUpdateWeekday: "星期",
  harnessAutoUpdateWeekdayDescription: "每周更新时使用。",
  harnessAutoUpdateWeekdays: ["周日", "周一", "周二", "周三", "周四", "周五", "周六"],
  harnessAutoUpdateFailed: "无法保存更新设置。",
  harnessVersionUpdating: "正在更新…",
  harnessVersionUpToDate: "已是最新",
  harnessVersionUpdated:
    "已确认更新成功。若新会话复用运行中的 Harness 进程，可能要等该进程重启后才能使用新版本。",
  harnessVersionFailed: "操作未完成，请检查网络连接或原生安装。",
  harnessVersionUnsupported: "当前 Host 或插件不支持 CLI 版本管理。",
  harnessVersionManual: "请使用原安装方式更新此 Harness。",
  harnessVersionNote:
    "此操作仅更新所选 Host 上的 Harness CLI。已有会话会继续运行，离开页面后更新也会继续。",
  connectionErrorTitle: "连接检查失败",
  connectionErrorLog: "错误日志",
  connectionOpenIssue: "提交 GitHub Issue",
  connectionIssueDescription: "提交前请复制错误日志，并在 Issue 中说明当前 Host 与复现步骤。",
  connectionReadyDescription: "该组件在当前 Host 上可用。",
  connectionUnavailableDescription: "该组件当前无法在所选 Host 上使用。",
  connectionGroupMoreLabel: "更多",
  connectionGroupMoreHintTitle: "拖到这里可以收起不常用的 Agent",
  connectionGroupMoreHintBody: "它们会折叠进选择器的「更多」分组",
  connectionGroupMoveToMore: "移到更多",
  connectionGroupMoveToMain: "移回常用",
  connectionGroupDragHandle: "拖动排序",
  connectionGroupReset: "恢复默认排列",
  connectionGroupLoading: "正在读取共享 Harness 排序…",
  connectionGroupSaving: "正在保存共享 Harness 排序…",
  connectionGroupSyncFailed:
    "Harness 排序同步失败，当前显示上次确认的顺序。请确认 CodeX++ 正常运行后重试修改。",
  connectionGroupUnavailable: "本地连接不支持修改 Harness 排序，已保留上次确认的顺序。",
  connectionLocalHarnessUnsupported:
    "此本地连接不支持外部 Harness，仍可使用原生 Codex。在 Windows 上，如果 Agent environment 设为 WSL，请在 Codex「设置 → 常规」中切换到 Windows，再通过 CodeX++ 重启 Desktop。若要使用安装在 WSL 内的 Harness，请改用 Remote SSH 连接 WSL。",
  pickerMoreAgentsLabel: "更多 Agent",
  pickerManageLink: "管理",
  pickerHideUnusedAgentsCta: "收起不常用的 Agent",
  enabled: "已开启",
  disabled: "已关闭",
  openSettings: `打开 ${RENDERER_SETTINGS_BRAND_NAME} 设置`,
  settingsButtonTitle: `${RENDERER_SETTINGS_BRAND_NAME} 设置`,
  settingsUnavailableTitle: `${RENDERER_SETTINGS_BRAND_NAME} 设置不可用`,
  updateCurrentVersion: "当前版本",
  updateInstallation: "安装方式",
  updateInstallationNpm: "npm",
  updateInstallationWindowsInstaller: "Windows 安装程序",
  updateInstallationMacOsDmg: "macOS DMG",
  updateInstallationLinuxArchive: "Linux 压缩包（.tar.gz）",
  updateInstallationUnknown: "未知",
  updateLatestVersion: "最新版本",
  updateUpToDate: "当前已是最新版本。",
  updateAvailable: "有新版本可用。",
  updateAndRestart: "更新",
  updateChecking: "正在检查更新...",
  updateDownloading: "正在下载更新...",
  updatePreparing: "正在准备更新...",
  updateWaitingForExit: "正在等待应用退出...",
  updateInstalling: "正在安装更新...",
  updateInstallingNpm: "正在通过 npm 安装...",
  updateRequestTimeout: "更新服务未响应，请通过下方 GitHub Releases 手动下载最新版本。",
  updateServiceUnavailable: "暂时无法自动更新，请通过下方 GitHub Releases 手动下载最新版本。",
  updateReconnecting: "正在等待更新服务重新连接...",
  updateResultUnavailable: "暂时无法确认更新结果，请稍后重新打开更新页面查看。",
  updateRestarting: "正在重启以完成更新...",
  updateSucceeded: "更新安装成功。",
  updateFailed: "更新失败。",
  updateRecoverySucceeded: "已恢复为更新前的版本，可继续使用。",
  updateRecoveryFailed: "更新前的版本也未能重新启动，请按下方说明手动更新。",
  updateWaitingForRegistry: "新版本已发布，你使用的 npm 源还没有同步，同步后即可更新，请稍后再试。",
  updateRetry: "重试",
  updateManualNpmDescription:
    "如需手动更新，请复制更新命令并在终端运行。完成后退出 Codex，再通过 CodeX++ 启动。",
  updateWindowsInstallerDescription: "如需手动更新，请下载并运行适用于当前系统的安装包。",
  updateManualTitle: "手动更新",
  updateManualFallbackDescription:
    "自动更新未能完成。请复制更新命令并在终端运行，完成后退出 Codex，再通过 CodeX++ 启动。",
  updateCopyCommand: "复制命令",
  updateCommandCopied: "已复制",
  updateCopyFailed: "复制失败",
  updateDownloadFromReleases: "前往 GitHub Releases 下载",
  updateDownloadWindowsInstaller: "下载 Windows 安装包",
  updateViewAnnouncement: "查看本版公告",
  releaseAnnouncement: Object.freeze({
    title: "更新公告",
    acknowledge: "我知道了",
    fullNotes: "查看完整更新说明",
  }),
  updateStarCallout: "如果 CodeX++ 帮到了你，请在 GitHub 点个 Star，这对我们意义重大 👉",
  updateStarLink: "GitHub",
  aboutTagline: "在 Codex Desktop 中运行本机 Agent，并让它们协作",
  aboutParagraphs: Object.freeze([
    "CodeX++ 是 CodexHost v0.26.1 上的个人分支。当前在 Windows 上通过启动窗口打开 Codex Desktop，数据放在本机的 .codexplus-lite。",
    "CodexHost 由 BytePioneer-AI 维护。它把 Pi、Claude Code 等 Agent Harness 放进 Codex Desktop，保留官方界面和各家原生能力，用 # 在同一项目里委派独立会话。本分支沿用这套方案，感谢原作者。",
    "这个分支预装该版本已适配的 Harness，并包含任务看板、工作流、自动任务、额度显示，以及在模型菜单里切换 Harness 账号。各 Agent 使用本机程序和各自的登录、模型设置。",
  ]),
  aboutOpenSource: "本分支源码：",
  aboutStarCallout: "⭐ 如果这个项目对你有帮助，请给我们一个 Star！⭐",
  aboutRepository: "CodeX++ 仓库",
  aboutUpstream: "参考项目：",
  aboutUpstreamRepository: "CodexHost",
  aboutConsole:
    "CodeX++ 控制台独立于 Codex Desktop 运行，可以查看启动诊断和日志；即使 Codex 无法启动，也能在控制台更新 CodeX++。",
  aboutConsoleOpen: "打开控制台",
  aboutConsoleOpening: "正在打开…",
  aboutConsoleFailed: "控制台打开失败",
  pageLabels: Object.freeze({
    connections: "外部智能体",
    "host-schedules": "自动任务",
    workflows: "工作流",
    "mobile-web": "手机与浏览器",
    "remote-connections": "其他电脑（SSH）",
    appearance: "通用",
    startup: "启动",
    "desktop-extensions": "插件",
    accounts: "账号",
    delegation: "多 Agent 协作",
    "session-import": "会话导入",
    "usage-statistics": "用量统计",
    updates: "更新",
    about: "关于",
  }),
});

export const DEFAULT_RENDERER_SETTINGS_MESSAGES = ENGLISH_MESSAGES;

function languageFromTag(tag: string): string | undefined {
  try {
    return new Intl.Locale(tag).language.toLowerCase();
  } catch {
    return undefined;
  }
}

export function resolveRendererSettingsLocale(
  languageTags: readonly string[],
): RendererSettingsLocale {
  for (const tag of languageTags) {
    const language = languageFromTag(tag);
    if (language === "zh") return "zh-CN";
    if (language === "en") return "en";
  }
  return "en";
}

export function rendererSettingsMessages(locale: RendererSettingsLocale): RendererSettingsMessages {
  return locale === "zh-CN" ? CHINESE_MESSAGES : ENGLISH_MESSAGES;
}

export function rendererSettingsLanguageSelection(
  localeOverride: string | null | undefined,
): RendererSettingsLanguageSelection {
  if (localeOverride == null) return "automatic";
  const language = languageFromTag(localeOverride);
  if (language === "zh") return "zh-CN";
  if (language === "en") return "en";
  return "other";
}

export function codexLocaleOverrideForSettingsSelection(
  selection: RendererSettingsWritableLanguageSelection,
): "en-US" | "zh-CN" | null {
  if (selection === "automatic") return null;
  return selection === "en" ? "en-US" : "zh-CN";
}
