# Codex Desktop 更新兼容性诊断手册

本文总结 codexplus 遇到 Codex Desktop 更新后功能异常时的排查方法。目标是尽快回答两个问题：

1. 是 Renderer 注入入口失效，还是注入已经成功但后续业务链路失败？
2. 用户看到的 `Agent` / `Model` 不可用，实际对应哪一个请求、哪一个状态转换或哪一个 Codex 私有 API？

本文基于 Codex Desktop `26.814.41407` 事故整理，后续 Codex 更新时应优先复用这套流程。

相关兼容性债务记录见：

- `docs/operations/bug-registry.md`（使用者回報過的 bug、根因與規避方式總表）
- `docs/archive/codex-desktop-incidents/26.814-compatibility-debt.md`
- `docs/archive/codex-desktop-incidents/26.908-request-manager-wrapper.md`（Fiber hook 把 Request Manager 包进 `{ hostId, manager, status }` 后，连接检查全部失败）

## 一、先建立分层模型

### 打开 External Thread 后侧栏行消失，但详情仍在

先区分存储记录、Desktop 目录条目和行组件订阅。记录未归档、目录仍含 Thread，
并不保证侧栏的 `listState` 订阅有效。Desktop 的只读状态选择器可能保留空缓存，
而重新执行同一选择器、读取当前依赖时已能得到完整状态。

`renderer-sidebar-thread-state.ts` 仅处理经过上述对比确认的 External Thread：
按侧栏语义属性和已提交的 React 树定位行组件，校验 Thread ID、Host ID 与
`modelProvider: codexplus`，为唯一匹配的空订阅建立新的只读选择器缓存。
新订阅继续执行原生查询，真实的空状态、移除和后续更新仍由 Desktop 决定。
组件卸载或 Renderer 注入释放时取消附加订阅并恢复 getter；不写入 Atom、会话记录或列表顺序。
该兼容路径依赖只读 signal 与 `useSyncExternalStore` hook 结构，更新 Desktop 后需复核。

### 历史原生会话不能拖入引用或通过 `@` 搜索会话

Desktop 可根据 `thread-reference-capability:<threadId>` 决定是否注册原生会话引用接收区。
历史会话可能已经保存了 `read_thread` 工具，但本机缺少这一 UI 标记；新草稿与历史会话应分开测试。

codexplus 在已有的 Thread ownership inspection 中按需请求
`includeReferenceCapability: true`。所属 Host 只对原生 Codex Thread 验证：通过官方
`thread/read` 取得 rollout 路径，限定到当前 Codex home 的 sessions/archived_sessions，
最多读取首个 1 MiB 中的第一条 `session_meta`，核对 Thread ID 与 `dynamic_tools` 中的
原生 `codex_app` 命名空间内的 `read_thread`（兼容旧式扁平工具）。官方读取请求最多等待 2 秒，超时仍继续返回归属检查。确认后返回 `supportsThreadReferences: true`，不返回会话正文。

Renderer 仅补回缺失的 UI 标记，保留明确的 false；连接被替换或已有标记时不接受迟到结果。
每个连接内每条 Thread 至多尝试一次能力恢复，旧 Host 不支持该可选参数时回退到原有检查。
此兼容路径不为 External Harness 新增读取工具，也不修改原生拖拽、搜索或消息发送流程。

不要把“注入失败”“Harness 不可用”和“Agent 切换失败”当成同一个问题。至少分为以下几层：

```text
Codex Desktop 启动
    -> Main-process title policy
    -> Renderer bundle 注入
    -> Draft prewarm / Request Bridge 注入
    -> Renderer Adapter ready
    -> Agent 菜单状态
    -> Agent 切换动作
    -> prewarm 清理
    -> Model / Harness inspection
    -> Model 菜单渲染
```

每一层都有不同的成功信号：

| 层 | 成功信号 | 不能证明什么 |
| --- | --- | --- |
| Title policy | 标题服务结构检查和 Renderer readiness 均成功 | 不能证明 Renderer 注入成功 |
| Renderer bundle | `window.__codexplusRendererBindingProbeV1` 存在 | 不能证明 Request Bridge 可用 |
| Draft routing | Adapter 为 `ready / request-bridge` | 不能证明 Agent 点击流程完整可用 |
| Harness availability | inspection 返回 `status: ready` | 不能证明 Agent 切换清理成功 |
| Agent 切换 | probe 的 selection agent 发生变化 | 不能证明 Model catalog 已加载 |
| Model catalog | Model 按钮有真实模型名且未 disabled | 不能证明发送 Turn 时 Model 路由正确 |

**重要：Adapter `ready` 不是最终验收标准。** 本次事故中 Adapter 已经是 `ready`，但 Agent 点击仍被旧的 prewarm 清理 RPC 中断。

## 二、第一步：记录现场版本和启动方式

Remote Control 重连后，原生 Renderer Manager 可能仍是同一个对象，但其 `processHandle` 已失效。若首个请求报 `no active process for process handle`，还应核对原生 app scope 的连接状态与 `revision$`。旧管理器路径在这些信号存在时按连接代次释放桥接，断开期间不发送请求，重连后的请求建立新桥接；不会自动重放已经提交的用户消息。旧版没有连接信号时保留原有管理器身份检查，SSH 路由不受此检查影响。

部分过渡版本同时提供 RPC 和原生 Renderer 管理器，但后者直到 Composer 挂载才可见。启动时没有 Composer 可以先使用 RPC；后续路由访问发现原生管理器时，先释放 RPC 的请求重写与草稿策略，再由原生注册表接管，避免 Remote Control 的扩展请求被发给原生 Codex。只提供 RPC 的 Desktop 保持原有路径，不通过后台轮询等待原生管理器。

本地 Host 的官方后端异常退出或连接异常关闭后，Host 使用与远程部署相同的退避恢复机制：确认旧进程退出，再重建后端并重新初始化已有客户端。恢复期间官方请求仍返回不可用；失败的回合或语音启动请求不会自动重放。后端就绪后，用户可以显式重试，已订阅的持久 Thread 在需要时通过原生 `thread/resume` 恢复。此过程不重启 Desktop，也不关闭外部 Harness。

若语音启动提示 `Official request failed; retry explicitly`，应先检查 Host Runtime 日志是否持续出现 `Codex is unavailable`，以及是否随后记录 `official Codex is unavailable; restarting in ...ms`。该报错本身不能证明麦克风权限、网络或语音服务异常；恢复失败时继续核对真实后端启动和连接故障。

先记录 Codex Desktop 和 Codex Framework 的真实版本，不要只记录项目版本：

```bash
ps -axo pid,ppid,command | rg -i 'ChatGPT.app|--inspect='
```

同时确认启动使用的是当前工作区产物：

```bash
ps -axo pid,ppid,command | rg -i 'codexplus launch|host-runtime|desktop-controller|renderer'
```

重点确认：

- Codex Desktop 版本
- Codex Framework 版本
- Renderer bundle 路径是否指向当前工作区
- Host Runtime 和 Desktop Controller 是否来自当前工作区
- 是否通过 `npm start` 重新构建过

官方认证启动可能替换主 Renderer。CDP WebSocket 关闭后，客户端立即拒绝在途及后续命令；绑定检查终止对旧窗口的等待。Controller 将断连作为安装期瞬态故障，在既有三次安装预算内重新发现主窗口；持续失败仍进入正常退避，不重放用户请求。检查启动日志时，应确认新窗口的 Renderer 安装完成，不能只看 Launcher 的 `ready`。

不要假设 Inspector 固定在某个端口。`npm start` 会为每次启动分配新的临时 Inspector 端口。

可以从运行进程动态提取端口：

```js
const { execFileSync } = require("node:child_process");
const processes = execFileSync("ps", ["-axo", "command="], { encoding: "utf8" });
const match = processes.match(
  /ChatGPT\.app\/Contents\/MacOS\/ChatGPT --inspect=127\.0\.0\.1:(\d+)/,
);
const inspectorEndpoint = `http://127.0.0.1:${match[1]}`;
```

### Windows：AppX 提前退出或 Host chain 未启动

若启动在约 30 秒后以 exit code 1 结束，日志停在

```text
controller: installing Renderer Session
launcher: waiting for Host chain
codexplus launcher: Codex Desktop did not start the codexplus Host chain before timeout
```

且没有新的 `host-runtime-*.log`，先确认本次 Desktop 根是否仍在运行，以及真实进程是否收到托管环境。`Desktop Controller ready` 只代表 attachment server 就绪；`Host chain ready` 和 `Renderer Session installed` 是不同的成功信号。超时本身不能证明容器被销毁。

按以下三步确认：

1. 记录版本：`(Get-AppxPackage -Name OpenAI.Codex).Version`。已有报告涉及 `26.1023` 起的版本；当前仅实测 `26.1027.6604.0`，`26.1023` 至 `26.1026` 未逐一验证。
2. 看存活的主进程命令行：`Get-CimInstance Win32_Process -Filter "Name='ChatGPT.exe'"`。若命令行里没有 `--remote-debugging-port=`，说明 Desktop Controller 的连接目标并不存在。
3. 查容器生命周期：事件日志 `Microsoft-Windows-AppModel-Runtime/Admin` 的事件 217。若出现“已销毁 …OpenAI.Codex… 的桌面 AppX 容器”，且时间只比激活晚一秒左右，而 Desktop Controller 要 +1 秒才 ready，则注入窗口本来就不存在。

对应 issue：#637、#566、#532、#361。

**显式直接启动。** 已注册的 Store 安装默认使用 AppX 激活，不会自动回退。如果 AppX 启动提前退出（如 #637），或未收到托管环境（如 #361），先完整退出 Codex Desktop（包括托盘实例）和托管 Launcher，再在 Windows 终端运行：

```powershell
codexplus launch --windows-direct
```

此选项仅使用当前用户已注册的 Store 安装，不可与 `--custom-install` 混用，也不使用 `CODEXPLUS_INSTALL_ROOT` 等安装覆盖。它直接启动发现的 exe，跳过 `EnableDebugging` 和 AUMID 激活，保留该安装的官方 CLI、托管环境和 loopback CDP 参数。发现已有 Store 实例时会拒绝启动，不会附加或强制结束外部实例。

`CODEXPLUS_STOCK_CODEX_PATH` 指向官方 CLI，不是启动方式开关，不要将它设为 GUI exe。直启是绕行方式，不是 AppX 生命周期修复；不同 Store 版本的权限、包标识及数据目录行为仍需在 Windows 实机验证。

### Windows：更新后激活报「操作被使用者取消」(0x800704C7)

启动记录停在 `launching Codex Desktop`，界面显示：

```text
cannot activate Codex Desktop AppX package: 操作被使用者取消。(0x800704C7)
```

`0x800704C7` 是 `ERROR_CANCELLED`。在 `26.1212.2500.0` 更新到 `26.1212.4238.0` 的现场，这不是用户关掉了确认框。同一秒的 `Microsoft-Windows-AppModel-Runtime/Admin` 事件 208 与 215 写的是 `0x80070020`（`ERROR_SHARING_VIOLATION`）：新包的桌面 AppX 容器和 `LaunchProcess` 没有建成。`ActivateApplication` 把这次失败报成了取消。

Launcher 在 AppX 激活前会先找映像仍位于其他 `WindowsApps\OpenAI.Codex_*` 目录的进程。若当前 shared Host 是这些进程的祖先，先对日常数据根执行 Host stop，再结束仍然存活的旧包进程，然后才激活。激活若仍返回 `0x800704C7` 或 `0x80070020`，且第二次扫描还有旧包进程，清掉后重试一次。当前包里的进程（包括新版本的 `CodexSandboxService`）不在清理范围内。

若启动器还是旧二进制，或清理后进程仍在，再按下面核对：

1. `~/.codexplus-lite/diagnostics/launcher-startup-v1.json` 里失败记录的 `desktop.version` 已是新版本，阶段停在 `launching Codex Desktop`。
2. `Get-CimInstance Win32_Process` 里是否还有 `codex.exe` 或 `codex-code-mode-host.exe`，命令行仍指向已不存在的 `WindowsApps\OpenAI.Codex_<旧版本>`。
3. 上述事件日志里，新包全名是否伴随 `0x80070020`。

手动恢复仍是对日常数据根执行 `codexplus host stop`（本机是 `~/.codexplus-lite`），等旧包进程退出后再走原来的 AppX 启动。这个症状不要改用 `--windows-direct`。日常启动、启动窗和重启都走 AppX／AUMID，重启不会把上次记录的 `--windows-direct` 再带回去。2026-12-15 实测：host stop 报告 `interrupted 0 running task(s)` 后重新 launch，`26.1212.4238.0` 的 outcome 为 `ready`，Renderer 状态随后为 `installed`。见 `docs/operations/bug-registry.md` 的 `BUG-20261215-03`。

### Windows：Store 更新报包正在使用 (0x80073D02)

用户在 Codex 里点了更新，Desktop 日志有 `windows-offers hasUpdate=true` 和 `windows-updater` handoff，但 Microsoft Store 随后写出 `StoreAgentInstallFailure1` / `Update;ChatGPT-SearchForUpdatesWithPausedAddAsync` / `80073D02`。`0x80073D02` 是包仍被进程占用。共享 Host 会跨窗口存活，并继续运行商店包里的 `codex.exe app-server`；Desktop 退出后如果这个后台还在，Store 就不能替换 `OpenAI.Codex`。

当前行为：最后一个 Desktop 连接断开后，Host 释放 Windows Store 包里的官方后台。下一次 AppX 启动会发现新包，并清掉仍指向旧 `WindowsApps\OpenAI.Codex_*` 的残留进程。关闭 Desktop 窗口不会停止共享 Host；要换启动器或释放被锁住的 `codexplus.exe`，需要对日常数据根执行 `host stop`。不要改走 `--windows-direct`，那条路径本身就不会显示官方更新。见 `docs/operations/bug-registry.md` 的 `BUG-20261222-01`。

### Windows：启动报必须恰好一个 application entry

Codex Desktop `26.1215.9514.0` 的 AppX `GetAppListEntries` 同时返回 `OpenAI.Codex_<family>!App`（开始菜单里的 ChatGPT／Codex Desktop）和 `!Skydive`。启动器若仍要求包内恰好一个 application entry，会在 `launch requested` 后立刻失败：`Codex AppX package must expose exactly one application entry`。

当前行为：发现商店包时收集全部 AppListEntry，只选用 `!App` 作为 Desktop 激活身份。见 `docs/operations/bug-registry.md` 的 `BUG-20261222-02`。

### 启动方式决定数据根：不要用错 `CODEXPLUS_DATA_DIR`

Launcher 的数据目录只有两个来源：绝对路径的 `CODEXPLUS_DATA_DIR`，否则回落到 `~/.codexplus`。本仓库的 CodeX++ 启动脚本（`.work/CodeXPlusPlus/Start-CodeXPlusPlus.ps1`）显式把它设成 `~/.codexplus-lite`，而 `npm start`（`tools/dev-desktop/run.mjs`）不设置，因此落到 `~/.codexplus`。

用错数据根时不会有报错，只会「所有 Thread 都变成原生 Codex」：映射目录看不到外部 Thread，归属查询对每个 Thread 返回 `owner: "codex"`，侧栏图标全部变成 Codex，标题退化成 `codex://threads/…`，Harness 用量与账号展示也一起丢失。排查「Thread 归属丢了」「图标全变 codex」时，先核对 `desktop-launch-v1.json` 与 `mapping-store/threads` 的数量：现场见 `.codexplus` 只有 4 个映射，而 `.codexplus-lite` 有 189 个。以 `CODEXPLUS_DATA_DIR` 指回用户日常使用的数据根重启即可恢复，不需要重建映射。

重启时还要保持进程环境干净：从 WorkBuddy Agent、Git Bash 或其它工具 shell 直接 `npm start`，会继承 `WORKBUDDY_CONFIG_DIR=…\.workbuddy`、`CODEBUDDY_*`、`NODE_OPTIONS`、POSIX 形式的 `HOME=/c/...`，以及指向 Agent 本地代理的 `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY`。前一类会让 WorkBuddy adapter 把配置根解析到 `.workbuddy` 而非 `.workbuddy-ai`，打开 WorkBuddy Thread 时 Host 日志报 `External Harness error (harnessId=workbuddy, …, operation=resume, code=sessionNotFound)`，整个对话卡在加载；有时还会让 Desktop Controller 的扩展停在 `installing`。代理变量则会留在长驻的 Host Runtime 里，之后 Agent 代理端口失效时，Antigravity 等需要联网刷新 token 的 Harness 会在 1–4 秒内回覆 `Authentication required`（`Host Runtime` 日志 `code=authenticationRequired`，`~/.gemini/antigravity-cli/log/acp-server-*.log` 可见 `proxyconnect tcp: dial tcp 127.0.0.1:<port>: connectex: … refused`），即使账号本身正常。优先用官方 PowerShell 启动入口（`scripts/windows/Show-CodeXPlusPlusLaunch.ps1` → `Invoke-CodeXPlusPlusLaunch.ps1`）并在干净环境重启，或先在 shell 清掉上述变量并把 `HOME`/`USERPROFILE` 设为 Windows 路径；若旧 shared Host 仍存活，先停掉它再重开。详见 `docs/operations/bug-registry.md` 的 `PITFALL-20261215-01` 与 `BUG-20261215-02`。

## 三、第二步：建立最小的真实反馈闭环

排查前先建立一个能复现用户具体症状的闭环。不要只运行单元测试或只读取 Adapter status。

本次事故最有效的闭环是：

```text
启动 npm start
    -> 找到 app://-/index.html 主窗口
    -> 读取 Renderer binding status
    -> 点击一个外部 Agent
    -> 读取 selection
    -> 读取 Model 按钮的 text、aria-label、title、disabled
```

验收至少包含：

- Agent selection 是否改变
- Model 按钮是否仍为 `Models unavailable`
- Model 按钮是否 disabled
- `title` 是否包含真实错误文本
- Adapter 是否在操作前后发生异常状态转换

本次真正的根因直接出现在 Model 按钮的 `title` 中：

```text
Invalid request: unknown variant `clear-prewarmed-threads-for-host`
```

这比只看 `availability: error` 有用得多。

### 推荐的 DOM 现场信息

读取与 Agent 和 Model 相关的按钮：

```js
[...document.querySelectorAll("button")]
  .map((button) => ({
    text: (button.innerText || "").trim(),
    aria: button.getAttribute("aria-label"),
    title: button.getAttribute("title"),
    checked: button.getAttribute("aria-checked"),
    disabled: button.disabled,
  }))
  .filter((item) => /agent|model|pi|claude|deepseek|grok|qwen/i.test(
    [item.text, item.aria, item.title].join(" "),
  ));
```

## 四、第三步：确认是否真的注入成功

### 1. 找主 Renderer，而不是 overlay

Electron 可能同时有多个 `webContents`。`avatar-overlay` 等窗口不一定有 Composer，也不应该作为主 Renderer 验证目标。

在 Node Inspector 中读取：

```js
webContents.getAllWebContents().map((contents) => ({
  id: contents.id,
  type: contents.getType(),
  url: contents.getURL(),
  title: contents.getTitle(),
}));
```

优先选择：

```text
type === "window"
url === "app://-/index.html"
```

### 2. 读取 codexplus binding

```js
window.__codexplusRendererBindingProbeV1?.status?.()
```

重点记录：

```json
{
  "availability": {
    "pi": "ready",
    "claude-code": "ready"
  },
  "selections": [
    {
      "agent": "pi",
      "phase": "draft"
    }
  ],
  "adapter": {
    "state": "ready",
    "reason": "ready",
    "hook": "request-bridge"
  }
}
```

判断规则：

- binding 不存在：先排查 Renderer bundle 执行失败、标题策略阻断或注入时机。
- Adapter 不是 `ready`：先排查 Request Bridge 和 draft routing。
- Adapter 已 `ready`：不要再把问题笼统称为“注入失败”，继续验证 Agent 点击链路。

## 五、第四步：探查当前 Composer Fiber 和 Request Bridge

Codex 更新后，不能默认旧的函数名和闭包变量仍存在。应从当前 Composer 的 React Fiber 读取实际对象。

需要记录以下信息：

- Composer 是否存在
- React Fiber 是否存在
- Fiber 中请求对象的数量和对象身份
- outer manager 与 inner request client 的关系
- `hostId`
- `sendRequest`
- `prewarmThreadStart`
- `enqueueRequest`
- `prewarmedThreadManager`
- 是否存在 codexplus policy

当前 Codex 的实际结构是：

```text
outer manager
  - requestClient -> inner bridge
  - hostId: "local"
  - prewarmedThreadManager
  - sendRequest: 委托函数

inner bridge
  - hostId: "local"
  - sendRequest
  - prewarmThreadStart
  - enqueueRequest: 原型方法
```

从 Codex Desktop `26.908.40834` 起，上述 outer manager 不一定等于 `hook.memoizedState`。现场见到的包装是：

```text
hook.memoizedState = { hostId, manager: outer manager, status }
```

查找必须先按现有 API 形状检查 hook state，再检查 `.manager`。包装对象本身不是 Request Manager；匹配 0 个时不要直接当成 Desktop 删掉了 bridge。

同一版本里，Composer draft 身份也可能从七槽 atom 变成更长 memo 元组里重复的 `client-new-thread:` 字符串。只认旧七槽时会出现 Agent 能选、但模型/权限显示不可用。详见 `docs/archive/codex-desktop-incidents/26.908-request-manager-wrapper.md`。

`26.1209` 再次改动了同一契约：Model 上下文物件不再带 `usesAccountPreferences`，`modelSettingsPersistAsDefault` 由草稿自身的 `isManuallyChanged` 取代，且 Model 上下文与草稿身份已分处不同 memo 行（现场见长度 135/57/355 的模型行，draft id 只出现在长度 13/14 的短行）。症状是 Model 与权限 chip 的 `title` 同为 `External configuration could not be applied to the Composer`，点选外部 Agent 后 Console 出现 `codexplus draft Agent switch unavailable { reason: "draft-writer-unverified" }`，而 binding 仍报 `adapter: ready / request-bridge`，`availability` 全部 `ready`。改识别条件前必须先读主 Renderer 里 memo 行的长度、draft id 数量与对象键，不要按压缩名、行号或「模型行一定含 draft id」推断。

### 26.1209.2770.0 实测矩阵（2026-12-12，Windows AppX）

在该版本上逐项核对过的结论，修复或回归时优先复用：

| 契约 | 现场结果 | 说明 |
| --- | --- | --- |
| Request bridge / Adapter | `ready / request-bridge` | 正常 |
| 草稿 Model 身份 | `draft 1 / conversation 1 / missing 0 / ambiguous 0` | `findComposerModelTarget` 正常 |
| 草稿 Harness 绑定 | `visibleDraft 1 / bound 1 / missingCreationMode 0` | `findScopedDraftModelBinding` 已按本版形状适配 |
| Model / 权限 chip | `verifiedModelCandidate 1`、`permission 2/2` | 正常 |
| 设置轨道 | `rail 1 / visible 1 / insertionPoint 1` | 正常 |
| 侧栏 | `rows 42 / titleOwner 42 / resolved 42 / ambiguous 0` | 正常 |
| 草稿内切换 Harness | 成功，chip 出现真实 Model，草稿 carrier 带 model/thinking/permission | 正常 |
| Codex 额度门 | `composerCount 2 / ownerCount 0 / reserve 0 / account 0` | **本版渲染器已无该门**，见下 |
| 主进程标题策略 | `titlePolicyState: absent` | 依赖主进程 Inspector，Windows AppX 启动无法注入 |
| 原生 RPC 发现（可选） | `state: unavailable` | 路由仍走 `main-process-rpc`，只是备用发现未命中 |

额度门在 `26.1209` 已整体搬离 Renderer：submit owner 的 props 从 `onLocalSubmitStart` + `submitDisabled`、`submitDisabledReasons` + `onSubmitLocal` 变成 `sendBlockReasons: string` + `handleSubmit`；在整棵 React 树（9562 个 fiber）中按字段扫描 `hardBlocked` / `rate_limit.allowed` 选择器，`reserve` 与 `account` 均为 0 个。因此不要用改名、放宽谓词或构造替代信号去「修」`renderer-codex-usage-gate.ts`：信号已不存在，正确做法是确认 Desktop 已按主进程/Thread 自行拦截后删除该模块，而不是伪造一道看起来等效的门。Console 的 `codexplus native inference route could not be verified; retaining Codex usage gate` 也源于同一背景（`thread/read` 报 `thread not loaded` 时 fail closed），属噪声。

注意两点：

1. `enqueueRequest` 可能在原型上，不一定出现在 `Object.keys()` 中。
2. policy 替换 `sendRequest` 后，函数源码会改变。不能再用函数源码作为唯一身份判断。

### Desktop 26.1212：原生 RPC 控制器作用域拆成 Block + Closure

在 `26.1212.2500.0`（Windows）上，外部 Harness 对话打开后一直停在「正在加載聊天…」，点选外部线程、甚至切换不同 Harness 的旧线程都一样；同版本原生 Codex Thread 正常。Renderer 探针显示 `adapter.state = ready`、**`adapter.reason = native-steering-policy-unavailable`**，`window.__codexplusRpcSteeringV1` 为 `undefined`，主进程日志中 `thread/read` 已经成功返回，`maybe_resume_started` 之后没有后续历史页或通知。

根因不在 Host 或 Adapter：Desktop 26.1212 的 `collectAppStateSnapshot` 带解构参数，V8 把它的 `[[Scopes]]` 拆成两个词法作用域：

```text
Block (K.serviceUsesPort)    -> 持有原生 RPC 控制器对象 $（forHost / collectAppStateSnapshot / …）
Closure (K.serviceUsesPort)  -> 持有配对的根 app scope 对象 e（node 链指向 React root）
```

旧探测只检查 `Closure` 作用域，并要求 Controller 与 app scope 在**同一个**作用域里，所以 `discoverAndInstall` 每次都以 `Native RPC Controller is missing or ambiguous` 失败；RPC steering 永远装不上，外部 Thread 的 UI 初始化无法完成，表现为整页空白/加载中。

修复（`packages/desktop-control/src/renderer-native-rpc-discovery.ts`）：抽出共用的 `findNativeRpcControllerOwners(client, group)`，沿 `collectAppStateSnapshot` 的 `[[Scopes]]` 同时扫描 `Block` 与 `Closure` 词法作用域（跳过 `Module` / `Global`），允许 Controller 与配对 app scope 分布在同一词法链的不同节点；每个作用域组合内出现 0 个 / 多个 Controller 或重复 app scope 仍 fail-closed。`renderer-rpc-steering.ts` 与 `withNativeRpcComponents` 共用它，并在 steering 侧继续用 `findRendererAppScopeStore(document)` 核对同 Realm 归属。上游同修 PR：`BytePioneer-AI/codex-host#2299`。

验收判据：

- 只读 CDP 实测 `findNativeRpcControllerOwners` 恰好返回 1 组 `{controller, scope}` 且 `rootMatch === true`；
- 重启后探针 `adapter: ready / ready`、`window.__codexplusRpcSteeringV1` 存在；
- 真实点击 WorkBuddy / TRAE 等多个外部 Thread，都能看到历史正文而不再停在加载文案。

### 识别策略

优先使用稳定 API 形状：

```text
hostId === "local"
has sendRequest
has prewarmThreadStart
has enqueueRequest
```

当前实现不再支持旧版 `Function.prototype.toString()` 特征。API 形状不匹配时应 fail closed，不再回退到函数源码或闭包扫描。

### Desktop 26.1027 起：Manager 在主进程

从 `26.1027` 起，所有 AppServerManager 都在 Electron 主进程构造，Renderer 的 Composer Fiber 中找不到上述 outer manager，也没有 `requestClient`、`getConversation`、`storage` 或 `getTurnCoordinator`。主进程关闭了 Node Inspector，codexplus 只能通过 Renderer CDP 工作。

Renderer 中可用的结构：

```text
React 根 useRef -> app scope handle { node, chain, scope, get, set, watch }
  node.parent... -> 根 store { familyBindings: Map }
    某个 signal-family: hostId -> { status: "ready", client: { hostId, rpc } }
```

`26.1201` 起 ref 只保留 `{ chain, node, parent, parentChain, retainedEntry }`，`node` 本身即 scope 节点并持有 `familyBindings`；连接值的 `client` 另外带 `directPortGeneration`，但识别只依赖 `hostId` 与 `rpc`。发现逻辑同时接受这两种 ref 形状。

打开本机 Thread 使用宿主消息总线的 `dispatchHostMessage({ type: "navigate-to-route", path })`。监听表可以是已包含 `navigate-to-route` 的 `Map`，或把该消息注册为非空 `Set` 的普通对象（`26.1201` 使用 `Object.create(null)`）。没有这条监听的空单例不选用。

任务看板的独立窗口也走 `window.open("about:blank", name)`。`26.1201` 的主窗口对任意窗口名返回 deny，只放行 `codex-renderer-window:presentationAudience:` 后接非空 session 的辅助窗口名。看板固定使用 session `codexplus-task-board`。窗口创建后主进程会拦截该窗口后续导航；记住的位置用 `moveTo` / `resizeTo` 写回。若悬停提示「当前界面无法打开新窗口」，先核对这个窗口名是否仍被放行。

`rpc` 是主进程 Host 服务的 capnweb stub：`rpc.sendRequest("codexplus/...")` 经主进程到达 Host；主进程把每条 app-server 通知以 `{ type: "mcp-notification", hostId, method, params }` 广播到窗口。Renderer 对主进程的调用（`startConversation`、`prewarmConversation`、`compactThread` 等）以 `["push", ["pipeline", id, [method], args]]` 经 `MessagePort.postMessage` 发出。

识别与路由：

- `main-process-rpc` 路由（`packages/desktop-control/src/renderer-host-rpc-routing.ts`）逐 Host 保留 RPC fallback；Composer 或 Host 集合协调发现原生 owner 后，对相应 Host 优先使用 native manager，连接值形状不唯一时 fail closed。普通按 Host 读取不额外扫描文档；定向 Composer 读取复用自身的发现结果，不再另做一次全局 native 发现。排查输入、切换卡顿时，应分别检查 Composer 协调与按 Host 请求的调用栈，避免把发现工作放进每次路由读取。
- 读取 signal 会挂载它，原生原子可能在挂载时发请求（例如子代理发现会发 `thread/list`）。因此只读取键形如 Host ID 的成员，找到连接 family 后一直复用，直到 Desktop 把它从 store 移除。排查 Host CPU 偏高时，先看 `thread/list` 的频率。
- Desktop 的 Model hook 只接受 `model/list` 目录中的 Model，草稿设置里的 codexplus carrier 会被丢弃。外部 Agent 的 carrier 因此在出站的 `startConversation`（按 `clientThreadId`）和 `prewarmConversation` 上改写；预热 carrier 带 `prewarm: true`，因为主进程的 `thread/start` 不再透传 `codexplusPrewarm` 参数。
- 主进程的服务端队列对所有非 ephemeral Thread 启用，外部 Thread 的跟进消息由 Host 原生实现的 `thread/queue/*` 承接，见 `docs/architecture/external-thread-queue.md`。
- 依赖旧 manager 内部成员的 Renderer 补丁在该路由下不安装；排查时先确认对应能力是否已迁到 Host 协议或出站 capnweb 层，不要恢复旧补丁。

## 六、第五步：沿用户点击路径逐步验证

点击外部 Agent 后，不要只看最终 UI。按以下顺序检查：

```text
1. Agent 菜单项是否存在且没有 disabled
2. click 后 selection agent 是否改变
3. draft prewarm policy.clear() 是否成功
4. policy.select(model) 是否成功
5. Harness inspection RPC 是否发送
6. inspection 是否返回 ready
7. Model catalog 是否写入 DOM
```

### 优先检查清理动作

Agent 切换通常先清理旧的 prewarm Thread。当前版本应检查：

```text
prewarmedThreadManager.discardAllPrewarmedThreads()
```

如果看到以下错误，说明仍然走了旧版路径：

```text
unknown variant `clear-prewarmed-threads-for-host`
```

不要先增加 availability 重试。先修复切换流程中失败的请求。

### 检查真实 Harness inspection

如果 UI 显示 `Models unavailable`，需要区分两种情况：

#### 情况 A：Harness 本身不可用

直接通过真实 Renderer 的 Request Bridge 发送：

```text
codexplus/harness/inspect
```

分别测试：

```text
pi
claude-code
deepseek-harness
grok
qwen-code
```

如果 RPC 返回 `status: ready`，说明 Harness、账号和网络不是根因。

#### 情况 B：Request Bridge 查找失败

如果直接调用真实 bridge 可以成功，但 Renderer Model client 失败，重点检查：

- `findActivePrewarmTargets()` 是否返回 0 个对象
- policy 包装后函数源码是否改变了查找结果
- Model client 是否每次调用重新查找 target
- 注入的对象是否仍是当前 Fiber 中的同一个对象

#### 情况 C：草稿 setter 绑定失败（`draft-writer-unverified`）

Console 出现 `codexplus draft Agent switch unavailable { reason: "draft-writer-unverified" }` 时，问题在 `findScopedDraftModelBinding()`，不在 Harness。按当前 Desktop 实测重做识别条件：

1. 读 draft 身份所在 memo 行：重复的 `client-new-thread:`、`updateDraftSettings` 是否在行内出现两次、`draftSettings` 是否在行内。
2. 读 Model 上下文所在 memo 行：`setModelAndReasoningEffort` 是否在行内重复出现，该对象是否带 `modelSettings`。
3. 只要求「Model 行包含草稿身份对象的 setter」，不要假设 Model 行含 draft id 或 `usesAccountPreferences`（`26.1209` 两者都不再成立）。
4. 多个 setter 指向同一草稿对象仍可接受；指向不同草稿时必须 fail closed。

#### 情况 D：Thread 已存 Model 被 Harness 目录移除

Model 按钮 `title` 为 `Existing Thread Model is absent from the current Catalog` 时，先对比 Thread 的持久化 Model 与当前 `harness inspect` 的目录。Harness 目录会随产品更新收缩（例如 WorkBuddy 5.13.1 移除了 `deepseek-v4.1-flash`），而 Thread 仍保存旧 Model。

- inspection 能力 `selectUnlistedModel: true`（WorkBuddy Windows）：Renderer 保留该 Model 并允许继续发送，不需要改 Thread。
- 能力为 false：按钮打开目录后由用户显式选择新 Model；不要自动替换 Thread 的 Model，也不要把默认 Model 写回历史 Thread。

### 检查原生语言设置

`codex-locale-adapter.ts` 分别读取语言 override 和 IDE/system locale。`appInfo.getLocaleInfo()` 成功不代表 override 已知；override 读取失败时必须保持 `fallback / unavailable`，不能推断为自动模式。

语言 Adapter 仅使用 Desktop `26.1023.50603` 的原生 `settings.read("localeOverride")`、`settings.write("localeOverride", value)` 与 `appInfo.getLocaleInfo()`，不支持旧 `get-setting`、`set-setting` 或 `locale-info` fetch RPC。读取使用 `effective`，而不是 `configured`：`effective: null` 表示自动模式，`configured: undefined` 可以表示用户没有显式配置。写入限定为 `en-US`、`zh-CN`、`null`，直接等待原生调用完成。

服务发现要求 registry 自有对应服务属性，并验证 callable stub 的方法；transport root 能合成任意属性路径，不是服务 registry。扫描所有允许的 modulepreload，跨模块按对象身份去重后才接受唯一 registry，多个不同候选必须 fail-closed。打包版 Desktop（如 26.1029.61003）的入口 namespace 只导出 `__webpack_require__`，服务发现同时读取其 `.c` 中已实例化模块的编译器导出；不调用该 runtime，也不触碰 `.m` 工厂，CommonJS 对象与未知访问器不在搜索域内。服务缺失、歧义或失败时，读取保留 navigator/default 用户语言降级，写入拒绝，不重试旧 RPC。相关测试统一在 `codex-locale-adapter.test.ts`。

发现与原生调用共用单次请求的超时预算；取消或超时后不得发起迟到调用，迟到结果不生效。settings 和 appInfo 的 disposable RPC request 在完成、失败、取消或超时时释放。只读 smoke test 核对 Adapter 的 `status/mode/source`；设置写入需要单独获得授权，不能用读成功替代写入验证。

### 检查 Codex 额度门

ChatGPT 登录的 Codex 额度耗尽时，外部 Agent 的发送按钮仍为 disabled，且 Agent 控件悬停提示「无法将此 Harness 与 Codex 额度限制分离」，说明 `renderer-codex-usage-gate.ts` 没有绑定成功。API Key 登录不会触发这道门，不能用来复现。

在主 Renderer 中只读检查（不修改 getSnapshot，不订阅 store）：

```text
1. 从编辑器向上找到唯一带 onLocalSubmitStart 和布尔 submitDisabled 的组件
2. 在其 hook 链中找「subscriber memo → useSyncExternalStore inst → 订阅 effect」三连：
   - memo 依赖为 [store, atom]，或 26.928 的 [readonly signal adapter, undefined]
   - adapter 提供 atom/store/get/subscribe；atom 不得可写；effect 依赖 subscriber.subscribe
   - inst.getSnapshot 可以是 subscriber.getSnapshot，也可以是 lazy createRender wrapper；
     wrapper 的布尔快照必须与 subscriber 和原生 atom 相同，且不能产生追踪型 render
3. 对每个布尔候选，用追踪代理重放 atom.read；26.928 的 signal 会间接读取 readonly
   布尔 selector，需有界递归重放，拒绝循环、结果不一致和混合门：
   - 读取 hardBlocked 但不读取 active、账号门字段：reserve 门，必须恰好 1 个
   - 读取 authMethod 且读取 rate_limit.allowed，不读取 reserve 字段：账号门，
     额度耗尽时必须恰好 1 个
```

任一步骤数量不对，按 Desktop 新结构修改识别条件；不要改为按 hook 序号、压缩名或写入账号数据放行。若 Desktop 改为按 Thread、Model 或 host 豁免外部 Harness，或不再在 Renderer 中拦截，删除该模块。

### 输入卡顿与所有权查找的性能边界

`Codex (Renderer)` 的 CPU 同时包含官方界面和 codexplus 注入逻辑；Host Runtime 进程占用低不能排除扩展开销。排查输入卡顿时，抓取主页面的 CPU profile 和包含实际输入的 Timeline，关注 `scan`、`discoverRendererHosts`、`committedReactAncestors` 以及输入事件内的同步耗时。注入脚本可能没有 URL，需结合函数、脚本 ID 和构建产物定位，不能仅按 URL 统计。

当前输入路径遵守以下边界：

- 编辑器内部的文字、输入法组合及富文本子节点变化不触发 binding 的全局扫描；Transcript 的纯文字、工具输出，以及原生侧栏滚动区/分区/行内的分页、图标和不含 Composer 的折叠变化也不会触发。编辑器/Composer 本身的替换、身份标记增删、inline Composer 插入/移除及包含它的祖先可见性变化仍会触发协调。输入提交校验不依赖该扫描，仍走原有输入/提交事件处理。
- 侧边栏 DOM 观察把新增、变化和移除的行合并到待处理集合，只检查这些行；异步归属回复与重试通过 Host/Thread 行索引更新对应的当前行，不重新遍历整张列表。行复用时移除旧身份索引，移除的行清理索引和图标，同一 Thread 的多个挂载行均更新。初始化与显式刷新仍枚举全部行。
- Composer 的 Host 与订阅连接均未变化时，协调过程不刷新侧栏；Host 切换、连接断开/替换/重连及插件目录变化仍触发必要的全量刷新。两类 DOM 扫描按 `requestAnimationFrame` 合并；同步的输入/提交校验不改为等待下一帧。
- 侧栏图标在单轮同步扫描中按 Host 读取一次插件展示信息，而非每行重新发现原生连接；包括不可用结果在内，本轮读取结果均不跨扫描保留。本地与远程插件样式兼容逻辑不变。
- 用量消息先检查 source、type、Host 和 method，仅相关通知才验证当前路由；实际请求发送和相关通知的连接有效性校验仍保留。
- 恢复原生控件的 `hidden` / `aria-hidden` 时仅写入变化的值，避免属性观察器收到无意义的重复通知。
- 查询当前 Host 时复用本次已验证路由的 Host ID；本地路由也复用同一个客户端做本地设置同步。断开时仍单独读取已知 Host 身份，不能把远程 Host 错认成本地。
- React `return` 链只作为候选路径，从 `root.current` 沿实际 `child`/`sibling` 边逐层验证（允许对应 alternate），验证成功才返回；遇到 bailout/reparenting 等路径不符的情况，回退到有界全树查找。不能为了性能直接信任旧 `return` 链。
- 不跨调用缓存 Fiber 路径或 Request Manager。即使根对象未改变，也必须看到原生连接替换、断开和原地树变化。

回归至少覆盖连续输入、多个挂载 Composer、编辑器替换、Host 切换/重连、旧 DOM Fiber 指向 alternate，以及 bailout 子节点保留旧父指针。性能比较应在同一棵真实树上核对新旧查找结果一致，再比较耗时；局部算法加速不等于已经证明整机 CPU 或完整交互同等改善。

## 七、常见误判

### 误判 1：Adapter ready 就代表全部修复

错误。Adapter ready 只代表 routing policy 已安装。Agent 切换中的 prewarm 清理、Model inspection 和 DOM 渲染仍可能失败。

### 误判 2：availability error 就一定是 Harness 命令或账号问题

错误。availability 状态可能吞掉了真实异常。必须读取真实 RPC 错误或 Model 按钮的 `title`。

### 误判 3：四个 Harness 同时 error 就一定是网络问题

如果所有 Harness 同时失败，优先怀疑共享链路：

- Request Bridge 无法发现
- Host Runtime RPC 不通
- Adapter 正在切换
- Renderer model client 使用了过时的对象识别逻辑

不要一开始分别排查四个 CLI。

### 误判 4：固定 Inspector 端口

`npm start` 使用临时端口。每次重启都应重新发现端口。

### 误判 5：只依赖单元测试

旧的 mock 可能仍然接受已被 Codex 删除的 RPC。必须补充真实版本的 Renderer smoke test，至少验证一次完整 Agent 点击路径。

### 误判 6：看到新字符串就直接加入白名单

标题服务 identity 变化时，应先确认：

- 服务结构仍然符合预期
- 所有权判断仍然正确
- 标题隔离仍然只作用于 codexplus 自己的 Renderer

确认结构后才加入审查列表。

## 八、修复原则

### 1. 稳定 API 形状优先于函数源码

函数名、压缩变量名、函数源码和闭包变量都属于高风险私有实现。当前 request bridge 只按已审查的 API 形状识别；形状不匹配时 fail closed。

### 2. 每个 fallback 都要标记删除条件

旧代码不应该无期限存在。每个 fallback 至少要记录：

- 服务哪个 Codex 版本
- 当前版本是否还会进入
- 删除需要满足的最低支持版本
- 对应测试文件

### 3. 共享链路优先做单点验证

多个 Agent 同时失败时，先测试共享的 Request Bridge 和 Host RPC，再排查具体 Harness。

### 4. 以用户操作为主线做验证

最终回归应该模拟用户真正的操作，而不是只检查内部状态：

```text
点击 Agent
-> 等待切换
-> 读取 selection
-> 打开 Model 菜单
-> 读取 Model catalog
```

## 九、推荐的修复后验收清单

每次 Codex 更新后的兼容性修复至少完成以下检查：

- [ ] 记录 Codex Desktop 和 Framework 版本
- [ ] 动态发现当前 Inspector 端口
- [ ] 选择正确的 `app://-/index.html` 主 Renderer
- [ ] 标题策略无未解释的 warning
- [ ] binding probe 存在
- [ ] Adapter 为 `ready / request-bridge`
- [ ] Fiber 中 active request target 数量为 1
- [ ] policy 包装后仍能找到 active request target
- [ ] 当前版本的 prewarm 清理 API 可用
- [ ] 点击 Pi 后 Model catalog 可加载
- [ ] 点击 Claude Code 后 Model catalog 可加载
- [ ] 点击 DeepSeek Harness 后 Model catalog 可加载
- [ ] 点击 Grok 后 Model catalog 可加载
- [ ] 点击 Qwen Code 后 Model catalog 可加载
- [ ] 切回 Codex 后原生 Composer 仍可用
- [ ] ChatGPT 账号 Codex 额度耗尽时，新 Thread 和已有外部 Thread 均可发送；切回 Codex 后发送按钮恢复 disabled
- [ ] 新 Thread 和未锁定 Thread 都完成切换验证
- [ ] 已锁定 Thread 仍按设计保持 locked
- [ ] 真实错误不会只被转换为笼统的 `Models unavailable`
- [ ] 聚焦测试、TypeScript、Prettier 和 `git diff --check` 通过

## 十、本次事故的最短定位路径

这次问题如果重新发生，建议直接执行：

```text
1. npm start
2. 读取动态 Inspector 端口
3. 读取 app://-/index.html 的 binding status
4. 点击一个外部 Agent
5. 读取 Model 按钮 title
6. 若出现 unknown variant，检查 prewarm 清理 API
7. 若没有具体错误，检查 findActivePrewarmTargets 数量
8. 直接调用 codexplus/harness/inspect 区分 Harness 问题和共享 Bridge 问题
9. 修复后重新点击 Agent 并验证真实 Model 文本
```

本次事故的关键错误不是：

```text
Harness 不可用
```

而是：

```text
Agent 切换前仍调用了当前 Codex 已删除的旧版 prewarm 清理 RPC
```
