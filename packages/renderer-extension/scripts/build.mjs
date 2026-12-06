import { build } from "esbuild";
import path from "node:path";

import { readProductBuildStamp } from "../../../scripts/product-build-stamp.mjs";
import { tailwindEsbuildPlugin } from "./tailwind-esbuild-plugin.mjs";

const packageRoot = path.resolve(import.meta.dirname, "..");
const repositoryRoot = path.resolve(packageRoot, "../..");
const stamp = readProductBuildStamp(repositoryRoot, { refresh: true });
const define = {
  "process.env.DSH_CLIENT_VERSION": JSON.stringify(stamp.version),
  "process.env.DSH_CLIENT_BUILT_AT": JSON.stringify(stamp.builtAt),
};
const entries = [
  { entry: "src/index.ts", format: "esm", outfile: "dist/index.js" },
  { entry: "src/production-entry.ts", format: "iife", outfile: "dist/production.js" },
  { entry: "src/probe-entry.ts", format: "iife", outfile: "dist/renderer-binding-probe.js" },
  { entry: "src/audit-entry.ts", format: "iife", outfile: "dist/contract-audit.js" },
  { entry: "src/console-entry.ts", format: "iife", outfile: "dist/console.js" },
  {
    entry: "src/web-settings-entry.ts",
    format: "iife",
    outfile: "dist/web-settings.js",
    minify: true,
  },
];

for (const { entry, format, outfile, minify } of entries) {
  await build({
    absWorkingDir: packageRoot,
    entryPoints: [entry],
    bundle: true,
    platform: "browser",
    format,
    target: "es2024",
    minify,
    loader: { ".png": "dataurl", ".svg": "dataurl", ".css": "text" },
    define,
    plugins: [tailwindEsbuildPlugin()],
    outfile,
  });
}
