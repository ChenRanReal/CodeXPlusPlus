# 任务来源接入与回写

来源接入把外部议题系统的新条目转成一条只读审查会话，并把人工确认后的分析回写到原条目。当前只接入 GitHub Issues，其他 Provider 尚未实现。

配置与拉取都在本机完成：Token 只存在运行 Host 的电脑，不进入任何会话上下文，也不会出现在来源列表的返回值里。设计参考了 Apache-2.0 的 `flyhero/antumi` 的来源接入与回写思路，实现为 CodeX++ 自有代码，没有复制对方源码。

## 命令

所有命令走 `codexhost` 委派 CLI，需要 Host Runtime 正在运行；在会话内由 Host 注入连接信息，会话外自动读取本机 CLI 凭据。

```powershell
# 登记来源（重复同一 id 会替换该来源）
codexhost source add --id gh-main --repo acme/cnc --token <PAT> `
  --labels bug,triage --limit 20 --harness codex `
  --permission-mode read-only --cwd D:\src\cnc --assignee codexhost

codexhost source list                 # 只返回 hasToken，不返回 Token
codexhost source poll [--id gh-main]  # 显式拉取；不带 --id 拉取全部来源
codexhost source inbox                # 已导入条目与对应审查会话
codexhost source sync [--key acme/cnc#12]       # 把新评论注入审查会话
codexhost source reconcile [--key acme/cnc#12]  # 关闭或改派时停跑
codexhost source writeback --key acme/cnc#12 --body-file analysis.md
codexhost source remove --id gh-main
```

`--assignee` 是 GitHub 登录名，供 `reconcile` 判断议题是否已改派给别人；省略时只在议题关闭时停跑。

`--labels` 只保留同时带有全部列出标签的议题；`--limit` 是每次拉取考虑的最新开放议题数，范围 1–50，默认 20。`--harness` 省略时为 `codex`。`--cwd` 决定审查会话读取哪个工作区，不配置时无法审查真实代码。

`--permission-mode` 传给 Harness 的任务权限模式，必须是该 Harness 权限目录中已登记且非危险的 ID：Codex 的 `read-only` 映射到官方只读沙箱；其他 Harness 用 `codexhost harness inspect <harness>` 返回的 ID。省略时仅靠提示词要求只读，**不提供沙箱级保证**。

`--body-file` 读 UTF-8 文件，`-` 读管道 stdin，上限 256 KiB；也可以直接用 `--body <text>`。

## 运行时路由

本地委派控制服务（需要 Bearer Token）提供六个路由，外部客户端监听不暴露它们：

| 路由 | 作用 |
| --- | --- |
| `/v1/source/list` | `{sources}`，Token 被剥离，只给 `hasToken` |
| `/v1/source/add` | 校验并保存来源设置 |
| `/v1/source/remove` | `{removed}`，导入历史与已有会话保留 |
| `/v1/source/inbox` | `{imports}`，含审查会话 ID 与状态 |
| `/v1/source/poll` | `{polled, imported, skipped, failures}` |
| `/v1/source/sync` | `{reviewed, injected, failures}`，把新评论注入审查会话 |
| `/v1/source/reconcile` | `{checked, stopped, failures}`，关闭或失去 assignee 时停跑 |
| `/v1/source/writeback` | 在原议题下发一条评论，返回 `{url}` |

## 闭环与状态

1. `poll` 读取最新开放议题，丢弃 Pull Request 与标签不匹配的条目。
2. 以 `owner/repo#number` 作为稳定键去重；已经导入过的只计 `skipped`。
3. 新条目通过委派控制接口新建一条审查会话，提示词要求只读排查并给出问题、可能原因（含文件行号）、复现步骤、修复计划与无法确定的部分；议题 URL 写入 Thread 引用。
4. 导入记录记为 `reviewing`，回写成功后改为 `reviewed`；委派启动失败记为 `failed`，但会记录该键，避免每次拉取重复建会话。
5. `sync` 读取议题评论，跳过已注入的 `lastCommentId`，把新评论作为不可信输入发进审查会话。
6. `reconcile` 读取议题现状：已关闭，或配置了 `--assignee` 且当前指派人不再包含该登录名时，取消审查 Turn（若可能）并把记录标为 `stopped`，原因写入 `stopReason`。停跑后不会自动续跑；需要你决定是否继续。

回写是显式动作，审查会话本身从不向 GitHub 发帖。`writeback` 只接受已导入的键，且要求该仓库仍有来源配置；成功后返回评论 URL 并把记录标记为已回写。`sync` / `reconcile` 同样是显式动作，可用 Host 自动任务定期调用。

## 存储与边界

- 配置与导入历史位于数据目录的 `sources.json`，以 0600 权限写入，目录 0700。列表接口不返回 Token，失败信息也不含 Token。
- 拉取是**显式**的，闲置 Host 不产生网络请求。需要定期拉取时，用[Host 自动任务](host-schedules.md)建一条任务，提示词里让 Agent 执行 `codexhost source poll`；Host 自动任务在 Host 或 Codex Desktop 关闭期间不运行。
- 没有自动换号、没有额度感知、没有 Desktop 或 Web 设置界面、没有增量更新订阅（拉取每次读最新开放议题，靠导入键去重）。
- 审查会话的只读性取决于 Harness 权限模式与提示词；来源服务不限制会话能调用的工具。给来源配置的 Token 建议使用只读取证范围的细粒度 PAT。
