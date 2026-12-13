# Diff 行级批注与 CI 回灌

把多条行级审查意见或一次 CI 失败，合成**一轮**消息发回已有会话。Host 不拥有 Diff 查看器或 CI 轮询；入口是 CLI / 控制路由。

批注批处理与「先问再改」的 CI 回灌参考了 Orca bots 的用法，实现为 CodeX++ 自有提示词合成。

## 行级批注

```powershell
codexhost review notes --thread <thread> `
  --note src/a.ts:12:缺少空值检查 `
  --note src/b.ts:4:优先早返回

# 或 JSON 数组
codexhost review notes --thread <thread> --notes-file notes.json
```

`notes.json`：`[{ "path": "src/a.ts", "line": 12, "note": "..." }]`，单批最多 40 条。

Agent 被要求在一轮回复里逐条回应，不做无关重构。

## CI 失败回灌（先方案后改）

```powershell
codexhost review ci --thread <thread> --check unit `
  --summary "Expected 1, got 0" --url https://ci.example/1
```

提示词明确要求：先判断是否为本改动引入的回归、给出修复计划、指出可能的 flaky，然后**停下等待确认**，再改文件或推送。

## 路由

| 路由 | 作用 |
| --- | --- |
| `/v1/review/notes` | `{threadId, notes}` → 发送批注 Turn |
| `/v1/review/ci` | `{threadId, checks, context?}` → 发送 CI 回灌 Turn |

## 边界

- 不自动拉 PR Diff、不订阅 GitHub Checks。
- 不自动应用修复；确认后由用户或后续消息继续。
