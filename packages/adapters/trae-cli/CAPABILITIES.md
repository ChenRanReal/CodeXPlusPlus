# TRAE CLI 能力清单

## 基本信息

| 项 | 内容 |
|---|---|
| Harness ID | `trae-cli` |
| 原生接口与传输方式 | 会话使用 `traecli acp serve`，个人积分使用 `traecli app-server --listen stdio://` |
| 已验证的原生版本 | 本机 `traecli` 0.218.0 的登录帮助；ACP 录制对照官方 0.217.0 |
| 交付范围 | 仓库内预装插件。个人账号由 CLI 自己登录，不使用 Trae CN 反代 |
| 参考插件 | Kimi 的 ACP elicitation；Devin 的会话打开、配置确认和 Turn 收尾 |
| 最后验证 | Windows，`traecli` 0.218.0 帮助确认 `--personal` 只在 `--enable personal_user_login` 之后出现 |

## 能力

| # | 功能 | 必做 | 优先级 | 结论 | 实现位置 | 证据 | 备注 |
|---|---|---|---|---|---|---|---|
| A1 | Manifest | 必做 | P0 | 支持 | manifest.json | 安装说明包含个人登录命令 | |
| A2 | 工厂 | 必做 | P0 | 支持 | src/plugin.ts | `createHarnessAdapter` | |
| A3 | 检查 | 必做 | P0 | 支持 | src/adapter.ts、src/transport.ts | test/adapter.test.ts | 未登录返回个人登录命令；低于 0.217.0 不可用 |
| A4 | 创建 Session | 必做 | P0 | 支持 | src/adapter.ts、src/transport.ts | test/adapter.test.ts | `session/new`，工作目录只在本次进程标为受信任 |
| A5 | 执行 Turn | 必做 | P0 | 支持 | src/session.ts | test/adapter.test.ts | 文本 prompt |
| A6 | 取消 | 必做 | P0 | 支持 | src/session.ts、src/transport.ts | `session/cancel` | |
| A7 | 只读快照 | 必做 | P0 | 支持 | src/projection.ts、src/session.ts、src/rollout-outcomes.ts | 从 ACP 回放分组，使用本机会话日志的终止事件恢复轮次状态 | 无法验证终止事件时保留未知结果 |
| A8 | 持久身份 + resume | 必做 | P0 | 支持 | src/adapter.ts、src/transport.ts | `session/load`；已知 Turn 对不上则拒绝 | |
| A9 | 错误与并发 | 必做 | P0 | 支持 | src/session.ts | 忙碌时 `sessionBusy`，关闭后 `invalidState` | |
| A10 | 关闭 | 必做 | P0 | 支持 | src/adapter.ts、src/session.ts、src/transport.ts | test/adapter.test.ts | 结束输出并关掉 CLI 进程 |
| B1 | 切换 Model | 原生有则必做 | P1 | 支持 | src/models.ts、src/session.ts | test/adapter.test.ts | 配置项 `model`，未确认则失败 |
| B2 | 切换 Thinking | 原生有则必做 | P1 | 不支持 | src/session.ts | 0.217.0 `configOptions` 没有 Thinking 选择器 | `selectThinkingOption: false` |
| B3 | 权限模式 | 原生有则必做 | P1 | 支持 | src/models.ts、src/session.ts | `default` / `plan` / `auto` / `bypass_permissions` | 配置项 `mode` |
| B4 | 无人值守执行 | 必做（支持或明确拒绝） | P1 | 支持 | src/adapter.ts | test/adapter.test.ts | `unattended-full-access` 确认 `bypass_permissions` |
| B5 | Fork | 原生有则必做 | P1 | 受限 | src/adapter.ts | test/adapter.test.ts | ACP 声明了 `session/fork`，没有已验证的请求记录，打开时返回 `unsupported` |
| B6 | 跨目录 Fork | 原生有则必做 | P2 | 不支持 | src/models.ts | `forkAcrossCwd: false` | |
| B7 | 回滚最后一轮 | 原生有则必做 | P1 | 不支持 | src/adapter.ts | 0.217.0 录制没有 rollback | `rollbackLastTurn: false` |
| B8 | 工具、命令、文件内容 | 原生有则必做 | P0 | 支持 | src/projection.ts | 命令工具投影为 `commandExecution`，diff 投影为 `fileChange` | |
| B9 | 审批 | 原生有则必做 | P0 | 支持 | src/questions.ts、src/session.ts | test/questions.test.ts | `allow_once` / `allow_always` / `reject_once` |
| B10 | 提问 | 原生有则必做 | P0 | 支持 | src/questions.ts、src/session.ts | test/questions.test.ts | `elicitation/create` 表单；不显示 Other |
| B11 | 原生 Subagent | 原生有则必做 | P2 | 不支持 | src/models.ts | 录制没有 subagent 更新 | |
| B12 | 自主 Turn | 原生有则必做 | P1 | 不支持 | src/models.ts | 录制没有后台自主轮次 | `observe: false` |
| B13 | 会话用量 | 原生有则必做 | P1 | 支持 | src/models.ts、src/session.ts | prompt 结果里的 `usage` 和上下文窗口 | |
| B14 | 请求级计量 | 原生有则必做 | P2 | 待验证 | src/session.ts | 只发布会话用量，未发 `usage.request` | |
| B15 | 接收委派 | 必做（验证项） | P1 | 受限 | src/adapter.ts | 可写会话和 `bypass_permissions` 有测试；没有真实模型委派验收 | |
| B16 | 向下委派 | 原生有则必做 | P2 | 待验证 | — | 未验证 TRAE 能否发现 codexhost CLI | |
| C1 | 展示元数据 | 必做 | P1 | 支持 | manifest.json、assets/icon.svg | 名称、图标、文档链接 | |
| C2 | 手动安装指引 | 必做 | P1 | 支持 | manifest.json | 官方 v2 安装脚本和个人登录命令 | |
| C3 | 版本检查与更新 | 必做 | P1 | 支持 | src/installation.ts | `traecli --version`、`traecli update`、官方 latest.json | 发布源解析失败时不可自动更新 |
| C4 | 首次安装 | 可选 | P2 | 支持 | src/plugin.ts | 官方 install_v2 脚本 | |
| C5 | 自定义启动路径 | 条件必做 | P1 | 不适用 | src/command.ts | CLI 安装到 PATH；`CODEXHOST_TRAE_COMMAND` 只作显式覆盖 | |
| C6 | 会话导入 | 可选 | P2 | 不支持 | — | 未提供 `sessionImport` | |
| C7 | 全局用量统计 | 可选 | P2 | 不支持 | — | 未接入本机历史用量 | |
| C8 | 账号额度 / 多账号 | 可选 | P2 | 支持个人余额、到期积分与多账号 | src/accounts.ts、src/account-entitlements.ts、src/account-credits.ts、src/adapter.ts | CN 个人用量接口与 `traecli` 0.218.0 的余额 RPC；test/accounts.test.ts | 各账号使用独立 `TRAE_HOME` |
| D1 | Workspace / 构建 | 预装时必做 | P1 | 支持 | package.json、tsconfig.json、/tsconfig.json | `npx tsc -b packages/adapters/trae-cli` | |
| D2 | 预装清单 | 预装时必做 | P1 | 支持 | /scripts/release/harness-plugins.json | 清单包含 `packages/adapters/trae-cli` | |
| D3 | 加载测试 | 预装时必做 | P1 | 支持 | src/plugin.ts | /packages/host-runtime/test/installed-harness-plugins.test.ts | 已构建并纳入加载测试 |
| D4 | 文档 | 预装时必做 | P1 | 支持 | /docs/harnesses/trae/trae-cli-harness-integration.md | /docs/index.md、capability-boundaries.md | |
| D5 | 其他 | 可选 | P2 | 不适用 | — | 无 Host 专用分支 | |

## 受限与已知缺口

- Fork 在 initialize 的 `sessionCapabilities.fork` 里出现，但没有已验证的 `session/fork` 请求。打开 fork 返回 `unsupported`。
- initialize 声明支持 steering。当前没有对应请求记录，`turn.steer` 返回 `unsupported`，由 Host 取消后作为下一轮发送。
- 历史快照使用 ACP 回放内容，并以当前 TRAE 账号的会话日志确认轮次结束状态。`turn_aborted` 恢复为已中断。缺少可验证的终止事件时保留未知结果，Desktop 以未完成状态显示，并沿用既有状态翻译。
- 接收委派只确认了无人值守会选择 `bypass_permissions`，没有对真实模型做过委派。
- 请求级计量和向下委派尚未接入。
- TRAE CN 个人用量接口提供积分包到期日。各包余额与账户余额对账后显示到期明细，CLI 余额 RPC 提供回退。

## 插件外改动

- `tsconfig.json`：加入适配器工程引用。
- `scripts/release/harness-plugins.json`：预装清单。
- `packages/host-runtime/test/installed-harness-plugins.test.ts`：加载名单和 `CODEXHOST_TRAE_COMMAND`。
- `docs/index.md`、`docs/harnesses/capability-boundaries.md`、`docs/harnesses/trae/trae-cli-harness-integration.md`。
- `shared-contracts` 与账号设置页支持仅剩余积分的快照和官方到期明细链接。账号目录使用快照的账号 ID 关联查询结果。

没有 Host、Renderer 或公共契约的 Harness 专用分支。设置里的 Trae CN 反代保持原样，TRAE CLI 会话不使用它。

## 验证记录

| 层次 | 命令或方式 | 结果 |
|---|---|---|
| Adapter 公共行为 | `npx vitest run --config tests/vitest.config.js packages/adapters/trae-cli/test` | 3 个文件、10 项通过 |
| 类型检查 | `npx tsc -b packages/adapters/trae-cli` | 通过 |
| 原生边界 | `traecli` 0.218.0 `login --help` 与 `--enable personal_user_login login --help` | 只有打开开关后才出现 `--personal`；`acp serve` 存在 |
| 插件加载 | 未执行 `installed-harness-plugins` | 需要先构建插件包 |
| Host 集成 | 未做 | |
| 真实原生验收 | 未对已登录 CLI 发送 prompt | 避免创建真实会话 |
| 个人积分原生验收 | Windows，`traecli` 0.218.0，隔离数据目录调用预装插件的 `inspectAccount()` | 已登录 CN 个人账号返回数字余额与多组到期明细；CLI RPC 可回退为仅余额 |
| Desktop / 委派 | 未做 | |
