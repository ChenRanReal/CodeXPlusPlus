/**
 * Version and compile time injected by `scripts/build.mjs`.
 * Source tests and unstamped bundles leave both empty.
 */
declare const process: {
  readonly env: {
    readonly DSH_CLIENT_VERSION: string | undefined;
    readonly DSH_CLIENT_BUILT_AT: string | undefined;
  };
};

/** `v0.26.1 · 2026-12-06 21:50:07`, or whichever half was stamped. */
export function formatProductBuildStamp(
  version: string | undefined,
  builtAt: string | undefined,
): string {
  const versionText = typeof version === "string" ? version.trim().replace(/^v(?=\d)/u, "") : "";
  const builtAtText = typeof builtAt === "string" ? builtAt.trim() : "";
  return [versionText ? `v${versionText}` : "", builtAtText]
    .filter((part) => part.length > 0)
    .join(" · ");
}

/** Label for the bundle currently executing. Empty before a stamped build. */
export function productBuildStamp(): string {
  return formatProductBuildStamp(process.env.DSH_CLIENT_VERSION, process.env.DSH_CLIENT_BUILT_AT);
}
