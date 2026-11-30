# Delegation Evals

轻量级模型行为回归评测集，用于验证 `codexhost-delegation` Skill、CLI Help 与 Antigravity 向下委派提示词改动后，真实模型是否仍能正确调用委派命令且不误触发。

## 设计原则

- **直接从源码导入真实提示词**：`grader.ts` 直接导入 `CODEXHOST_DELEGATION_SKILL`、`DELEGATION_HELP`、`delegationCliHelp` 与 `ANTIGRAVITY_DELEGATION_INSTRUCTIONS`，绝不复制粘贴副本。
- **CI 只跑确定性评分器单测**：`grader.test.ts` 不调用付费模型，毫秒级运行；真机模型评测仅在修改模型可见提示词/帮助文本时按需手动运行。
- **包含负向对照组**：防止为修复某个触发问题而导致普通总结/只读场景过度委派。

## 运行评分器单测（免费，CI 自动运行）

```bash
npx vitest run -c tests/vitest.config.js evals/delegation/grader.test.ts
```

## 运行真机模型评测（按需手动）

使用任意 OpenAI 兼容接口（设置 `EVAL_API_KEY`、`EVAL_MODEL`，可选 `EVAL_API_URL`）：

```powershell
$env:EVAL_API_KEY = "<your-key>"
$env:EVAL_MODEL = "gpt-5.4-mini"
node --experimental-strip-types evals/delegation/run.ts --out evals/delegation/runs/latest --samples 3
```

常用参数：
- `--surface skill|antigravity`：测试通用 Skill 或 Antigravity 注入提示词组合。
- `--case <id1,id2>`：仅运行指定用例。
- `--samples <n>`：每个用例重复采样次数（默认 3，超过半数通过视为该用例通过）。
- `--baseline <earlier/results.jsonl>`：与历史基线对比通过率。
