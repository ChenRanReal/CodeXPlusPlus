# 额度节奏建议

根据窗口已用比例、剩余时间和窗口长度，给出确定性的节奏建议：**等到恢复**、**放慢**或**多用一点**。只给建议，不换号、不烧重置卡。

算法思路参考了 Apache-2.0 的 `flyhero/antumi` 的 `windowPace` / `agentAdvice`，实现为 CodeX++ 自有纯函数，不依赖对方源码。

## 命令

```powershell
codexhost quota advice --label 5h --used 92 --resets-at 2026-12-12T18:00:00Z --window-minutes 300

# 或多个窗口
codexhost quota advice --windows-file windows.json --locale zh-CN
```

`windows.json` 示例：

```json
[
  { "label": "5h", "usedPercent": 88, "resetsAt": "2026-12-12T18:00:00Z", "windowMinutes": 300 },
  { "label": "weekly", "usedPercent": 40, "resetsAt": "2026-12-18T00:00:00Z", "windowMinutes": 10080 }
]
```

返回的每条建议含 `kind`（`wait-reset` | `slow-down` | `use-more`）与可读 `summary`。

## 路由

`POST /v1/quota/advice`，入参 `{ windows, locale?, now? }`，返回 `{ advice, now }`。

## 边界

- 不读取账号、不调用 Harness；调用方自行提供窗口数字。
- 不输出 `switch-model`、`reset-option` 或任何换号建议。
- 短窗口（≤6 小时）偏紧时优先 `wait-reset`；长窗口按当前速率会提前用尽时给 `slow-down`；临近重置且浪费偏多时给 `use-more`。
