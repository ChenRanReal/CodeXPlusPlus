export const NPM_PACKAGE_NAME = "@codexplus/cli";
export const NPM_PLATFORM_PACKAGE_NAMES = Object.freeze({
  "macos-arm64": "@codexplus/cli-darwin-arm64",
  "macos-x64": "@codexplus/cli-darwin-x64",
  "windows-x64": "@codexplus/cli-win32-x64",
  "windows-arm64": "@codexplus/cli-win32-arm64",
  "linux-x64": "@codexplus/cli-linux-x64",
  "linux-arm64": "@codexplus/cli-linux-arm64",
});

export function npmPlatformPackageName(target) {
  const packageName = NPM_PLATFORM_PACKAGE_NAMES[target.id];
  if (!packageName) throw new Error(`unsupported npm package target: ${target.id}`);
  return packageName;
}

export function npmTarballFileName({ version, target }) {
  return `codexplus-cli-${version}-${target.id}.tgz`;
}

export function npmMetaTarballFileName(version) {
  return `codexplus-cli-${version}.tgz`;
}
