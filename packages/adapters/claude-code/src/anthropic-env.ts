/** Blank endpoint fields mean this launch uses Claude Code's official API. */
export function claudeLaunchEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next = { ...env };
  for (const key of ["ANTHROPIC_BASE_URL", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"] as const) {
    if (next[key] === "") delete next[key];
  }
  return next;
}
