import type { SidebarBrandMarkOwnerProps } from "@deepseek-ai/dsh-client-ui-sidebar/client";
import css from "./Brand.module.css";
import { OTTER_ACCENT_PATH, OTTER_BODY_PATH } from "./otter-paths";

/**
 * Original option 05 otter rendered as resolution-independent vector paths.
 * Theme changes affect only the surrounding plate and inset, not the character's colors.
 * @param props - Host-supplied mark presentation.
 * @returns the CodexHost mark.
 */
export function CodexHostMark({
  size,
  className,
}: SidebarBrandMarkOwnerProps & { className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 384 384"
      className={className}
      role="img"
      aria-label="CodeX++"
      data-codexhost-mark="otter"
    >
      <circle className={css.darkPlate} cx="192" cy="192" r="190" fill="#f4f5f7" />
      <g className={css.otterArt} fillRule="evenodd">
        <path fill="#082e59" d={OTTER_BODY_PATH} />
        <path fill="var(--dsh-codexhost-mark-accent, #19a785)" d={OTTER_ACCENT_PATH} />
      </g>
    </svg>
  );
}

/** `v0.26.1 · 2026-12-06 21:50:07` from the Web bundle stamp. Empty when unset. */
function clientBuildStamp(): string {
  const versionValue = process.env.DSH_CLIENT_VERSION;
  const builtAtValue = process.env.DSH_CLIENT_BUILT_AT;
  const version =
    typeof versionValue === "string" ? versionValue.trim().replace(/^v(?=\d)/u, "") : "";
  const builtAt = typeof builtAtValue === "string" ? builtAtValue.trim() : "";
  return [version ? `v${version}` : "", builtAt].filter((part) => part.length > 0).join(" · ");
}

/**
 * Returns the product name for the sidebar brand slot, with the compile stamp
 * under it so a running window can be matched to the build that produced it.
 */
export function CodexHostName() {
  const stamp = clientBuildStamp();
  return (
    <span className={css.wordmark}>
      <span className={css.productName}>CodeX++</span>
      {stamp ? (
        <span className={css.buildStamp} title={stamp}>
          {stamp}
        </span>
      ) : null}
    </span>
  );
}
