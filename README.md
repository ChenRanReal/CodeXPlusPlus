## CodeX++

CodeX++ 是 [CodexHost](https://github.com/BytePioneer-AI/codex-host) `v0.26.1` 上的个人分支，源码在 [ChenRanReal/CodeXPlusPlus](https://github.com/ChenRanReal/CodeXPlusPlus)。当前在 Windows 上使用：用自带启动窗口打开 Codex Desktop，数据目录固定为 `%USERPROFILE%\.codexhost-lite`。

### 参考项目

[CodexHost](https://github.com/BytePioneer-AI/codex-host) 由 [BytePioneer-AI](https://github.com/BytePioneer-AI) 维护，项目站点是 [chost.dev](https://chost.dev)。它把多种 Agent Harness 放进 Codex Desktop，保留官方界面；每个 Harness 走自己的原生接口、本机程序和登录。在输入框选择 Codex 或已经就绪的本机 Agent，输入 `#` 可以把任务委派到同一项目里的独立会话，再从主会话或侧栏打开并续聊。本分支沿用这套方案，基线是上游 `v0.26.1`，感谢原作者。

### 当前用法

预装这一版上游已经适配的 Harness：Pi、Claude Code、DeepSeek Harness、OpenCode、Grok、Oh My Pi、Qwen Code、Antigravity CLI、Kiro CLI、CodeBuddy、WorkBuddy、Cursor CLI、Devin、Hermes、Qoder、Qoder CN、Kimi Code、ZCode、GitHub Copilot、TRAE CLI，以及 Codex 用量。各 Adapter 使用本机已安装的程序，以及各自的登录和模型设置。

- 在 Codex Desktop 输入框选择执行任务的 Agent。外部会话使用该 Agent 自己的模型和权限。
- 在主会话输入 `#` 选择委派对象。委派会建立同项目内的独立会话，可以从主会话链接或项目侧栏打开并续聊。子会话归入父会话所在的项目文件夹。
- 左侧导航有任务看板，位于 CodeX++ 设置上方。任务按未执行、执行中、待验收、已完成推进。看板关闭时，导航按钮仍显示需要人处理的数量；悬停可看各状态数量，并在独立窗口打开看板。
- 设置里可以管理外部 Agent 与账号、多 Agent 协作、工作流、自动任务、用量、插件、手机与浏览器、其他电脑（SSH）、更新和关于。模型菜单里可以切换 Harness 账号。左侧额度图标可以拖拽排序；TRAE 与 WorkBuddy 会显示余额和到期。已适配的 Harness 可以一键安装或卸载。
- 界面沿用 Codex Desktop 的语言和上游翻译。没有对应翻译时使用英文。

### 从源码启动

先安装 Codex Desktop、[Node.js 24 LTS](https://nodejs.org/)、Rust，以及要使用的本机 CLI。DeepSeek Harness 需按本机安装版本的 Node.js 要求启动。在本仓库用 PowerShell 执行下面的命令。数据目录请一直使用同一路径，以便恢复已有的外部会话。启动会重新打开 Codex Desktop，请先等正在执行的任务结束。

```powershell
npm ci
$env:CODEXHOST_DATA_DIR = Join-Path $env:USERPROFILE '.codexhost-lite'
npm start
```

Windows 快捷方式可以用 PowerShell 7 的 `-Sta` 模式打开 [CodeX++ 启动窗口](scripts/windows/Show-CodeXPlusPlusLaunch.ps1)。启动过程会持续显示当前阶段、已等待时间，以及超过 12 秒没有新进展的步骤。Host 接通且桌面扩展加载后才显示就绪。CodeX++ 或 Codex 已经打开时，会先确认是否重新启动，并说明会关闭之前的窗口。启动失败时，窗口留在最前面并给出提醒，可以复制这段状态后重试。用 `-RuntimeDirectory` 指定包含 `node24/node.exe` 的本机运行环境目录。通过 `npm start` 或 `codexhost launch` 启动时，Launcher 会给 Desktop 窗口套上与这个启动窗口相同的 CodeX++ 任务栏图标。
