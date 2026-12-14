export { readRuntimeMetadata } from "./runtime-metadata.js";
export type {
  ArtifactDownloadProgress,
  ArtifactDownloader,
  ArtifactDownloadResult,
  ArtifactSource,
} from "./artifact.js";
export {
  UPDATE_RUNTIME_ENV,
  defaultUpdateStateDirectory,
  parseDistributionMetadata,
  resolveInstalledUpdateContext,
  type DistributionMetadata,
  type InstalledUpdateContext,
} from "./distribution.js";
export {
  CODEXPLUS_LATEST_RELEASE_URL,
  compareSemanticVersions,
  expectedInstallerAssetName,
  fetchGitHubReleaseAnnouncement,
  fetchLatestGitHubRelease,
  parseLatestGitHubRelease,
  selectInstallerReleaseArtifact,
  type CodexplusLatestRelease,
  type CodexplusReleaseAsset,
  type GitHubReleaseFetchOptions,
  type ReleaseTarget,
  type SelectedReleaseArtifact,
} from "./github-release.js";
export { parseReleaseAnnouncementMarkdown } from "./release-announcement.js";
export {
  createNpmReleaseAvailability,
  prefetchNpmRelease,
  type NpmCommandRunner,
  type NpmReleaseAvailability,
  type NpmReleaseTarget,
} from "./npm-registry.js";
export {
  fetchLatestGitHubReleaseWithGitHubCli,
  type GitHubCliReleaseFetchOptions,
  type GitHubCliRunner,
} from "./github-cli-release.js";
export {
  acquireUpdateOperationLock,
  cleanupTerminalUpdateState,
  discoverActiveUpdateStatus,
  discoverLatestUpdateStatus,
  discoverRecentCompletedUpdateStatus,
  isUpdateOperationActive,
  recoverUpdateOperationLock,
  type DiscoveredUpdateStatus,
  type UpdateOperationLock,
} from "./operation-state.js";
export type {
  BackgroundUpdateInstallation,
  BackgroundUpdatePhase,
  BackgroundUpdateStatus,
} from "./status.js";
export {
  createBackgroundUpdateManager,
  type BackgroundUpdateManager,
  type BackgroundUpdateManagerDependencies,
  type CommonUpdateOptions,
  type LinuxArchiveUpdateOptions,
  type MacOsDmgUpdateOptions,
  type NpmUpdateOptions,
  type PreparedBackgroundUpdate,
  type PreparedUpdateInfo,
  type StartedBackgroundUpdate,
  type WindowsInstallerUpdateOptions,
} from "./update-manager.js";

export const packageMetadata = {
  name: "@codexplus/update-manager",
} as const;
