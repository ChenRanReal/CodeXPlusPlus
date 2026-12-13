# 预约发送

把一条**用户写好的消息**挂在已有会话上，等到指定时间或已知额度重置时间后再发出。它不新建会话，也不切换账号。

设计参考了 Apache-2.0 的 `flyhero/antumi` 的预约发送思路，实现为 CodeX++ 自有代码。

## 与相近能力的区别

| 能力 | 做什么 |
| --- | --- |
| 预约发送（本文） | 对**已有** Thread 延迟发送用户消息 |
| [额度续跑](host-schedules.md#额度耗尽的自动续跑) | Turn 因额度失败后，发固定续跑提示词 |
| [Host 自动任务](host-schedules.md) | 到点**新建**外部 Harness 会话并发送任务提示词 |

## 命令

```powershell
# 指定时间
codexhost schedule send --thread <thread> --mode at --at 2026-12-13T09:00:00+08:00 `
  --message "额度回来后继续改这里"

# 额度恢复后（需要你提供已知的重置时间，例如来自额度面板或 quota advice）
codexhost schedule send --thread <thread> --mode quota `
  --resets-at 2026-12-12T18:00:00Z --message-file note.md

codexhost schedule list
codexhost schedule cancel --id <id>
```

`mode=quota` 在重置时间到达后发送；若仍命中额度失败，会按 15 / 30 / 60 分钟退避，最多 3 次后标记 `exhausted`，避免整夜重试。会话正在跑时只推迟检查，不消耗次数。会话消失则取消。

## 路由与存储

| 路由 | 作用 |
| --- | --- |
| `/v1/schedule/list` | `{schedules}`，仅 pending |
| `/v1/schedule/send` | 登记一条预约 |
| `/v1/schedule/cancel` | `{cancelled}` |

文件位于数据目录的 `scheduled-sends.json`（0600）。定时器每 30 秒检查，不阻止 Host 退出；重启后从文件恢复。

## 边界

- 不做自动换号，不烧重置卡。
- 没有 Desktop 输入框时钟按钮；当前入口是 CLI / 控制路由。
- Host 或电脑休眠期间不会到点发送。
