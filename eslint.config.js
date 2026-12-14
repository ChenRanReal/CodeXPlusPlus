import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

const typeScriptFiles = ["packages/**/*.ts", "tests/**/*.ts"];
const typeScriptTestFiles = ["packages/**/test/**/*.ts", "tests/**/*.ts"];
const javaScriptFiles = [
  "*.config.js",
  "packages/**/scripts/**/*.mjs",
  "packages/repository-automation/**/*.mjs",
  "scripts/**/*.mjs",
  "tests/**/*.mjs",
  "tools/**/*.mjs",
];

export default [
  {
    ignores: [
      ".codexplus/**",
      ".pi/**",
      ".work/**",
      // Independently installed Next.js site has its own ESLint configuration.
      "apps/wiki/**",
      "build/**",
      "coverage/**",
      "node_modules/**",
      "openspec/**",
      "reference/**",
      "target/**",
      // Desktop shell 的 Tauri 构建产物（含多份历史 target 目录），不属于源码。
      "**/target/**",
      // 测试运行产物（已 gitignore），避免 `npm test` 之后 lint 扫到生成的 plugin 包。
      "test-results/**",
      "**/dist/**",
    ],
  },
  {
    ...js.configs.recommended,
    files: javaScriptFiles,
    languageOptions: {
      globals: globals.node,
    },
  },
  ...tseslint.configs.strict.map((config) => ({
    ...config,
    files: typeScriptFiles,
  })),
  {
    files: typeScriptFiles,
    rules: {
      "@typescript-eslint/consistent-type-imports": "error",
      // 与仓库既有写法一致：以下划线开头的参数/变量表示“接口要求但此处不用”。
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
    },
  },
  {
    files: ["packages/renderer-extension/**/*.ts"],
    languageOptions: {
      globals: globals.browser,
    },
  },
  {
    // 测试里对已断言的 DOM 节点、Fixture 与 Mock 参数直接解引用更贴合用例意图：
    // 用例失败应由断言本身报告，而不是被额外的可选链掩盖。生产代码仍保持 strict 规则。
    files: typeScriptTestFiles,
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
    },
    rules: {
      "@typescript-eslint/no-non-null-assertion": "off",
      "@typescript-eslint/no-dynamic-delete": "off",
      "@typescript-eslint/no-invalid-void-type": "off",
    },
  },
];
