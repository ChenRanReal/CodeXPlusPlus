# 账号与额度设置

在 codexplus 的「设置 → 账号」查看当前 Codex 身份与额度，以及其他 Harness 的 `inspectAccount()` 快照。CodexHost 不管理多个原生 Codex 登录：不提供添加/登录/切换/退出/删除/恢复，也不消耗重置卡。官方 Desktop 登录与退出仍由官方后端处理。用户可以显式确认，将兼容的本地授权一次性复制到 Pi 的独立 Provider 配置；这是对原先全页只读边界的有限扩展，不建立 Host 凭据库，也不改变原生登录。

本地 `.codexplus-native-accounts` 文件若仍存在，启动和刷新都不会读取、改写或回收。

## 账号列表

页面使用「账号 / 剩余额度（或已用额度）」表格，两个表头居中，额度区域保留两列并共用不绑定周期的表头；下方是「Pi 中的账号」专区。导入 Pi 的入口放在账号信息下方的次级行（与「重置卡」同一行），不再单独占用「用于 Harness」列。全局刷新在工具栏，原生管理边界以身份的悬停提示保留。窄窗口下每个账号独立排列，两个额度窗口并排，单个额度横跨整个额度区域，最窄布局再纵向堆叠。视觉沿用原设置外壳：无边框搜索、全局额度刷新。所有账号行统一使用各自的产品 Logo。工具栏的「账号」数量包含当前 Codex 账号和实际返回的其他 Harness 账号，不随搜索筛选改变。

- 工具栏「已用/剩余」与刷新之间有眼睛图标按钮，默认显示完整邮箱；点击后整页（账号表、「Pi 中的账号」专区、导入对话框，以及悬停提示和辅助技术名称）把邮箱本地部分的中间替换为固定 4 个 `*`，保留前后各两位与完整域名（如 `zh****ng@163.com`；本地部分 4 位及以下只保留首尾各一位），非邮箱名称不变。这只是显示层处理，不改变搜索（仍按真实邮箱匹配）、导入请求或任何存储数据；状态仅在当前页面保持，重新打开设置页恢复显示。
- 主标题显示完整邮箱或账号名称，单行省略并可悬停查看完整身份；Agent 名称、真实套餐与「Codex 当前」标记作为次级信息，不显示本地 `CODEX_HOME` 路径。
- 搜索按邮箱、账号名称、Agent 或套餐筛选整个列表，仅在两类账号都不匹配时显示一个空状态。Codex 按 Host 返回顺序在前，其他 Harness 通常按稳定的 Harness ID 顺序排列，Antigravity CLI 固定放在这些 Harness 的最后；不按剩余额度或当前状态重排。
- 每条额度进度条独立显示类别与周期。仅排列真实返回的窗口，每行最多两个：Cursor 的 Auto 与 API 月额度并排，Kimi 的周额度与 5 小时额度同样并排，不按通用/模型范围强制拆成两行。只有一个窗口（包括额外行的单项窗口）时横跨两列，不保留空窗口占位。超过两项时继续换行，不挤入账号信息。不为缺少的窗口补成已用 0% 或剩余 100%；不冒充全账号总额度，也不合并或丢弃重复报告。
- 默认按「剩余」展示，也可切换为「已用」，表头同步说明口径。进度条和数字使用相同口径，风险颜色仍按已用比例判断：70% 起警示，90% 起强调。
- 每个窗口在百分比旁显示弱化的倒计时，最多两个单位：超过一天为 `6d17h`，不足一天为 `4h54m`，不足一小时为 `14m`。下方右对齐显示本地时间 `09/15 10:08`；悬停和辅助技术可读取包含年份、时区的完整重置时间。无有效重置时间时不编造日期或倒计时。
- 页面本地每分钟及重新获得焦点时更新倒计时，不重新查询 Host、不重建账号行。到点只显示「待刷新」，不会自动把额度设为 100%；关闭设置后停止计时。
- Codex 当前额度来自官方 `account/rateLimits/read`。加载、读取失败、暂无数据分别展示；失败可重试，未知数据不按 0% 处理。页面关闭后的响应不会更新页面。
- Codex 套餐类型来自官方当前身份。`prolite` 按当前产品对应关系高亮显示为 Pro 5x，`pro` 高亮显示为 Pro 20x；Plus、Team 等保持普通标签，`unknown` 不显示。5x/20x 是展示层映射，不改变协议原值。官方接口不提供订阅续期时间，因此不显示续期日期。

菜单栏 / 任务栏的当前 Codex 额度展示保持现有行为；本次不新增展示面或刷新机制。

## Codex 额度与外部 Harness 发送

ChatGPT 登录的 Codex 订阅额度耗尽时，Desktop 在 Renderer 中用两道账号级布尔门禁用 Composer 提交：账号额度门和 reserve `hardBlocked`。API Key 登录不经过这两道门。它们是界面上的订阅额度预检，不是协议限制；外部 Harness 的 `turn/start` 由 Host 路由，不会发到官方后端。

因此在单个 Composer 选中外部 Agent、Adapter 就绪且没有 codexplus 自身的提交阻塞时，`renderer-codex-usage-gate.ts` 只把该 Composer 对这两道门的订阅快照投影为 `false`，继续走原生提交链路。不写账号、atom 或额度查询缓存；旁路生效期间只隐藏该 Composer 内的 Codex 额度横幅，恢复原生状态时还原其显示样式。外部新草稿的创建入口还按该草稿身份保留 Harness transport Model，避免原生备用额度模式将它降级成 `gpt-reserve`；不修改账号的 reserve 状态或官方 Codex 的降级行为。其他 Composer、Codex 路径和空输入、附件、运行中等其他原生限制不受影响。外部 Harness 的真实额度与错误由其自身处理。切回 Codex、Composer 移除或扩展卸载时恢复实时原生结果。

门按其 selector 实际读取的字段识别，不依赖压缩名或 hook 序号。兼容直接 `[store, atom]` 订阅及 Desktop 26.928 的 readonly signal adapter / lazy snapshot wrapper：以成对的订阅 effect 和原生快照一致性验证 wrapper，限量重放 readonly 布尔 selector 的依赖以识别间接 reserve 门；拒绝循环依赖、追踪型 render、混合门和快照不匹配。Desktop 26.1002 的 Account 门可读取 reserve `active` 作为豁免，并同时由 submit owner 和编辑器到 owner 之间的子组件订阅；这些订阅按组件分别投影。每次重试从 React 当前已提交树重新发现作用域，包括 alternate 切换后才挂载的子组件；无法确认当前作用域时恢复原生限制。释放时分别恢复 subscriber 与 React instance 原来的 getter，不把 wrapper 替换成另一个函数。无法唯一识别时保留原生限制，并在 Agent 控件悬停提示中说明。升级后的诊断步骤见 [Desktop 更新兼容性诊断手册](../operations/codex-desktop-upgrade-diagnosis-playbook.md#检查-codex-额度门)。

### 原生 Codex 的独立 Provider

原生 Codex 也可以使用与官方订阅额度无关的 custom Provider。Renderer 通过同一 Host 的 `config/read` 核验有效配置，要求非官方 HTTP(S) endpoint，以及显式独立 bearer、环境 Key 或 `requires_openai_auth=false`。`openai`、`cc-switch-official`、Host 的外部投影 Provider、官方 endpoint 和未知配置保留原生额度门。不根据 `gpt-*` 模型名或 ChatGPT 登录状态猜测 Billing Source，也不重置或伪造官方额度。

已有 Thread 先通过同一 Host 的 `thread/read` 核验真实 `modelProvider` 与工作目录 `cwd`，并按该目录读取 `config/read`，避免把新 Thread 的默认 custom 配置用于历史官方 Thread；历史 Thread 不会因默认 Provider 改变而迁移，缺少可核验 `cwd` 时保守保留原生额度门。新草稿的额度豁免绑定当前 Composer 的草稿身份与已确认工作区，工作区缺失、切换、过期或同 Host 多草稿无法唯一关联时保守保留原生额度门，不退回全局配置证明独立推理。判定缓存绑定 Host 客户端、Thread 或草稿身份与工作区。就绪的原生 Composer 每 5 秒自动复核；同一目标的已确认结果在最多 5 秒的复核期间保持，避免周期性撤销额度隔离而闪烁。返回官方配置、读取失败或复核超时立即撤销；Host/Thread/草稿切换、ownership 加载/错误及切换中不复用旧结果。Composer 移除和扩展卸载清除定时器，过期响应不能恢复旧投影。Renderer 状态只保留布尔判定，不保存凭据。空输入、附件等其他提交限制不变。独立 Provider 自身的额度或认证失败仍由真实后端处理。

额度隔离成功的 Composer 同时隐藏其原生「Codex 和工作使用额度已用完」横幅。`renderer-native-provider-usage-banner.ts` 只识别该 Composer 内 `aside[role="status"]` 的已提交 React 祖先中明确的 `banner.banner_type`（`rate_limit_reached` 及套餐前缀），不按翻译文案、模型名或 CSS 压缩类名隐藏。局部 MutationObserver 在绘制前处理原生节点替换及样式重写，不等待下一 animation frame。其他警告与未知横幅保持原样；隔离撤销、Composer 移除或扩展卸载时恢复原来的可见性与样式。账号设置与额度入口继续展示真实官方余额。

使用独立代理凭据时可保留 `requires_openai_auth=true` 和官方账号展示，官方已用额度不会因此变成可用。此判定复用已有组件局部额度门适配，无法识别门控形态时保留原生限制，不能仅凭独立 Provider 判定绕过。

## 额度用完时自动切换

「设置 → 账号」提供「额度用完时自动切换」开关卡片，配置保存在浏览器 `localStorage`（`codexplus.accountAutoSwitch.v1`）：

- **同 Harness 自动轮换**：开启「优先在同智能体内自动切换到下一个有额度的账号」后，当支持多账号的外部 Harness 当前账号额度耗尽（排除已过重置时间的窗口与 `0 / 0` 空上限占位），自动选择同 Harness 下剩余额度最高的已登录账号，并刷新当前账号与左侧栏圆环。
- **跨智能体 / 指定账号切换规则**：支持按顺序配置多条规则（如「当 Codex 没额度时 → 切到 Antigravity CLI · 指定账号」或「当 Cursor CLI 没额度时 → 切到 TRAE CLI」）。草稿会话直接切换当前 Composer 的智能体并同步切换目标账号；已有会话保持当前对话不被打断，同时更新新会话默认智能体与目标账号并弹出提示。
- **冷却与全耗尽兜底**：同一目标附带 60 秒冷却防抖，避免在多个已耗尽目标间循环跳动；若所有候选账号均无剩余额度，提示等待最早的额度重置时间。
- **选模型时选账号**：某个 Harness 至少有两个已登录账号时，模型菜单在模型项前面多一层账号。点选另一个账号会把它设为当前，并丢掉草稿里按旧账号预热的会话，下一次发送使用新账号。已经打开的对话仍使用启动时的账号；在该对话里改选账号会开始一个新对话。设置页「设为当前」同样更新当前账号，并让尚未发送的草稿丢掉旧预热。

## 左侧导航栏外部 Harness 剩余额度

Codex Desktop 左侧导航会为每一个已上报实时额度或余额的外部 Harness（如 Antigravity CLI、Cursor CLI、DeepSeek Harness、Qoder CN、Grok 等）分别渲染独立的环形进度图标（圆环内为各产品图标，多账号 Harness 在右下角标注账号数；不重复展示 Codex 原生额度）。窄图标栏还在时，圆环排在栏底、原生 Codex 额度圆环上方；图标栏取消后，圆环改排在侧栏导航列表末尾，位于任务看板和 CodeX++ 设置之下。悬停某个额度图标会展开该 Harness 的专属浮层；鼠标移开后浮层关闭，移到另一个额度图标则切换过去。点击某个额度图标会固定该浮层，鼠标再移动也不会切换或关闭，直到点击浮层和图标以外的空白处；再次点击同一个已固定图标也会关闭。浮层列出该智能体下所有账号的剩余额度条、重置倒计时或预付费余额（自动过滤有实际额度时的 `0 / 0` 空上限占位），并提供一键刷新与跳转「设置 → 账号」入口，无需在对话中切换模型即可随时查看。账号目录里还有未返回额度的账号时，浮层先列出这些账号；目录显示名和额度快照身份不一致时，仍按目录账号 ID、当前账号或剩余名额把它们认成同一账号，不重复列出。一次检查若只带回当前账号，其他账号保留上一次的剩余额度，并在后台继续补查。共享 Host 桥接并发转发所有 `codexplus/harness/accounts/*` 查询，避免慢查询阻塞其他智能体图标的加载。

- **圆环跟随默认账号**：默认按 Harness 自己的「当前」账号计算圆环，而不是盲目使用本次查询返回的第一行；账号目录变化（在设置页「设为当前」）会立即同步到圆环，当前账号的额度查询失败时也不会被轮换到子账号的结果替代。多账号时圆环提示同时显示所跟随的账号身份。
- **按 Harness 固定监控目标**：浮层顶部的「默认监控」下拉可选择该 Harness 圆环跟随的账号与额度窗口（例如「主账号 · Gemini 模型 · 周额度」），选择会随额度快照一起持久化到 `localStorage`，重启后仍生效；「自动」保持跟随当前账号及其最紧张窗口。所选窗口在浮层额度条上标注「监控中」，账号不存在或窗口消失时按当前账号 / 最紧张窗口兜底，不清除已保存的选择。

## 外部智能体的多个账号与统一视图

桌面端设置将「外部智能体」（原「连接」）与「账号」明确拆分为两个页面，置于侧栏「智能体」分组下。「账号」页将 Codex、支持多账号的已安装外部智能体，以及上报原生额度/余额的其他 Harness（如 Cursor、Qoder 等）**合并在同一张按 Agent 分组的统一列表中**，不再分成上下两张表、不重复列出同一个 Agent：

- 同一 Agent 若同时支持多账号管理与实时额度（例如 Antigravity CLI、Claude Code），实时额度条直接内嵌显示在对应账号行内，切换或移除账号时同步刷新该 Agent 的实时额度，工具栏总数按去重后的真实账号数统计。
- 支持多账号的外部智能体在分组标题栏提供「添加账号」入口，行内提供「设为当前」「移除」；只读原生登录（如 Codex、Cursor、Qoder 等）以相同分组卡片呈现账号身份、套餐、重置卡（若有）与实时额度/余额。
- 底部保留可折叠的「账号切换如何影响会话？」说明；新建会话使用标为当前的账号，已有或运行中的会话保持启动时的账号和配置目录。

- **Antigravity CLI（agy）**：自动收编系统凭据库中的当前 `gemini:antigravity` 登录；添加新账号前将当前凭据备份到系统凭据库独立槽位，启动原生 `agy` 登录流程并识别新登录邮箱；切换账号时通过系统凭据库切换激活项，取消待登录时自动恢复原账号，明文令牌不落盘到 `accounts.json`。账号页通过 `inspectAccounts()` 按序串行查询所有已保存账号的实时剩余额度：每个账号把该账号自己的保存凭据写到独立临时目录的 `antigravity-oauth-token`，并用 `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` 启动 `agy usage`。查询只认日志里实际登录的邮箱，失败的账号不套用其他账号的额度。这条路径不读写 `gemini:antigravity` 或 `gemini:antigravity-unified`，也不切换当前登录。非当前账号的成功结果缓存 120 秒。
- **Grok Build**：收编本机 `~/.grok`（读取 `auth.json` 中的真实登录邮箱），支持通过独立 `GROK_HOME` 目录运行原生 `grok login` 添加与切换多个账号。
- **Qoder / Qoder CN**：自动收编 `~/.qoder` / `~/.qoder-cn`（额度快照可用时自动补全真实邮箱展示），支持通过 `QODER_CONFIG_DIR` + `QODER_CLI_HOME`（CN 为 `QODERCN_CONFIG_DIR` + `QODERCN_CLI_HOME`）隔离配置目录运行原生 `--config-dir <dir> login` 添加与切换多个账号。
- **Cursor CLI**：保留本机原生 Cursor 登录（额度快照可用时自动展示登录邮箱），支持添加多个独立 `CURSOR_API_KEY` 账号并按当前激活项注入会话环境。
- **DeepSeek Harness（DSH）**：收编 `~/.dsh` 本机配置，支持添加多个独立 `DSH_HOME` + 官方 `DEEPSEEK_API_KEY` 账号并在可用时查询对应官方余额。
- **TRAE CLI**：每个账号对应一份独立的 `TRAE_HOME`，已登录的 `~/.trae` 自动收编为当前账号且移除时不删除原目录；新增账号通过 `traecli --enable personal_user_login login --personal` 登录，直接运行 `traecli acp serve`。
- **Claude Code**：每个账号对应一份独立的 `CLAUDE_CONFIG_DIR`，收编 `~/.claude` 为本机账号；新增账号通过 `claude auth login` 在隔离目录登录。
- **CodeBuddy**：保留 `~/.codebuddy` 本机账号（不可移除，自动读取本地已登录的昵称/手机号和域名），支持通过原生 `CODEBUDDY_AUTH_FILE_PATH` + `CODEBUDDY_CONFIG_DIR` 隔离添加多个 OAuth 登录账号（同时兼容已保存的 `CODEBUDDY_API_KEY` 账号），互不覆盖本机登录。
- **WorkBuddy**：保留本机 WorkBuddy 桌面登录账号（不可移除，通过 `workbuddy-desktop.info` 识别登录状态，并在同 UID 命中本机 CodeBuddy 认证信息时展示昵称与脱敏手机号，不解密加密字段），支持添加多个独立 `CODEBUDDY_API_KEY` 账号（附带隔离 `WORKBUDDY_CONFIG_DIR`），密钥仅保存在本地 Host 数据目录，不返回给 Renderer。

## 其他 Harness 的只读账号额度

统一列表中展示 Grok Build、agy（Antigravity）、Claude Code、Cursor、Kimi Code、Qoder、DeepSeek Harness（DSH）和 Pi 当前原生认证可读取的真实额度或预付费余额。导入 Pi 的入口位于账号信息下方，不单独占列；原生管理边界保留在账号信息的说明中。这不是多账号管理：不提供添加、删除、切换、设为默认或重置卡操作，也不修改 Codex 当前账号。搜索和已用/剩余切换作用于所有行，刷新按钮重新查询两类额度。各 Harness 独立并行查询，任一有效结果返回后立即显示，不等待其他 Harness；全局刷新期间同样逐项恢复。

- 仅在返回有效额度窗口或预付费余额时显示账号。API Key 或第三方 Provider 不自动代表存在套餐额度；未登录、无可用数据或查询失败时不显示占位行。Host 按 Harness 缓存完成的账号检查结果 15 秒，关闭后立即重开设置页可复用该短期结果；工具栏「刷新额度」显式绕过缓存，刷新后不复用上一份账号额度，避免退出或改变认证后展示旧账号。
- 左侧展示各 Harness/供应商的产品 Logo；主标题优先显示邮箱或可识别名称，Harness 名称和套餐作为次级信息。没有账号身份时以 Harness 名称为主标题，不重复名称或显示「当前登录账号」，不会猜测邮箱。邮箱按列宽省略，悬停可查看完整身份。不记录或展示账号快照更新时间；原型中的示例套餐不作为真实数据来源。预付费余额没有套餐上限或重置时间，因此只显示 Provider 返回的金额和币种，不编造百分比。
- Pi 在配置了 DeepSeek API Key 时显示该 Provider 报告的预付费余额。`models.json` 中带 API Key 和 base URL 的自定义 Provider 会向该站点自己的 `GET /v1/usage` 查询 sub2api 钱包或 Key 额度；只有响应明确给出币种和非负可用金额时才显示。Key 只发送给用户配置的站点且不跟随重定向。一个 Pi 可报告多个 Billing Source，Host 最多投影八个独立账号行。
- DeepSeek Harness（DSH）优先读取官方 `DEEPSEEK_API_KEY`（顺序：`$DSH_HOME/.credentials.yaml` 的 `refs.DEEPSEEK_API_KEY`、进程环境变量、`DSH_HOME/.env`，不含项目目录 `.env`）并向 `GET https://api.deepseek.com/user/balance` 查询预付费余额；若未配置 `DEEPSEEK_API_KEY`（或存在 Web profile patch），会继续检查 `$DSH_HOME/.credentials.yaml` 中的官方平台登录记录 `records.deepseek-account-platform/default`（严格校验 `issuer` 为 `https://platform.deepseek.com`），向官方 `/api/v0/users/get_user_summary` 与 `/auth-api/v0/users/current` 查询账号身份及普通/赠金钱包余额（均不跟随重定向，不启动 dsh 进程或模型 Turn）。每个有余额的币种各一行，全部为 0 时保留第一项显示 0。同一余额也通过 `balance()` 缓存显示在 DSH 会话的对话框额度胶囊中，缓存最多 30 秒刷新一次。
- Cursor 使用原生 OAuth 凭据读取 DashboardService 的 Auto 与 API 月度比例和账期结束时间；API Key 与内存凭据模式不读取无关的已保存 OAuth。Kimi Code 读取 coding usages，原生 Token 过期或接口返回 401 时通过原 refresh token 刷新并更新原生凭据文件。Qoder 通过 SDK `getUsageInfo()` 与 `accountInfo()` 读取套餐 Credits、身份以及共享资源包；不会把 Session 累计消耗冒充账号额度。
- Grok Build 复用原生 xAI OAuth 认证和 billing 查询，展示周期、重置时间及产品用量；设置页查询时并行读取原生 CLI 使用的 `/v1/settings`，以其中的 `subscription_tier_display`（如 X Premium）作为套餐名，最多等待 2 秒，失败、超时或字段无效时只省略套餐，不影响身份和额度；对话框额度轮询不发起该请求。不将其他 issuer 的 Token 发到 xAI。套餐使用比例优先读取 `creditUsagePercent`；省略时按原生规则使用旧版套餐额度 `monthlyLimit` / `used`，没有正数套餐上限但有可识别的周/月周期及有效重置时间时，按原生零用量语义展示已用 0% / 剩余 100%，保留账号行。请求失败、空配置或异常用量字段不补成 0%；不使用 `onDemandCap` / `onDemandUsed` 的按需消费金额替代套餐比例。显式配置 `XAI_API_KEY`、`GROK_API_KEY` 或 `GROK_TOKEN` 时保守地不展示保存的 OAuth 账号。此页展示 Harness 账号额度，不判定某个 Thread 的逐模型凭据或实际 Billing Source。
- agy 用 `usage --output-format json` 读取额度，由 CLI 自己解析认证，展示实际模型组与窗口。1.5.22 之前的 CLI 没有该子命令时，回退到 `--print=/usage --output-format stream-json`。`usage` 在令牌刷新失败时直接失败，不打开浏览器；若因此退出并提示先登录，同样不再继续查。print 回退若因此要打开登录页，或额度进程在超时前没有返回用量，都视为令牌端点不可达：约 60 秒内不再启动 `agy`，已显示的额度保留；之后先探测 `oauth2.googleapis.com`，连通恢复才再查。当前该输出不提供账号邮箱或套餐，以 Harness 名称为主标题。agy Thread 的输入框额度以当前模型所属的模型组为主额度（模型 ID 首段如 `claude`、`gpt`、`gemini` 出现在组名中即归属该组），其他组作为附属窗口保留；切换模型后立即更新，无匹配组时回退到账号级排序。
- Claude Code 使用 Agent SDK 0.3.220 的 `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET()` 主动查询，并通过 `accountInfo()` 读取身份。仅投影 `rate_limits_available` 为真且有效的套餐窗口，包括原生返回的模型独立窗口；不将 session Token、会话花费或额外用量金额混为额度百分比。当前不展示 `extra_usage` 金额。旧 SDK/CLI 不支持该实验性操作时不展示。
- 查询不需要已有 Thread，不发起 Model Turn；Claude SDK 检查使用空输入流、无工具且不持久化 Session，并在成功、失败、超时后关闭检查进程。Broker 路径转发同一个只读能力。

公共数据链路是 `HarnessAdapter.inspectAccount()` / `inspectAccounts()` → `codexplus/harness/accounts/sources` / `codexplus/harness/accounts/inspect` → 设置页；旧 Host 仍可回退到聚合的 `codexplus/harness/accounts/list`。`inspectAccounts()` 只用于一个 Harness 同时报告多个 Billing Source，兼容字段 `account` 始终保留第一项。渐进式与聚合路由共享同一份按 Harness 的 15 秒缓存和在途请求。账号快照只有可展示身份、套餐、额度或余额，无凭据、原生路径或原始 SDK 对象；Host 不直接依赖具体 Adapter。仅查询当前 Host 已加载插件，单插件失败或超时不会阻断其他账号的返回与展示。

## 手动导入到 Pi

- 入口有两处。① 仅 Codex 与 Grok 行在账号信息下方的次级行（与「重置卡」同一行）显示 Pi 小标签，其他账号（如 Claude Code）不渲染任何入口：未复制时为虚线「导入到 Pi」按钮，已复制时为实线标签，显示 Pi 中的入口名 `name/…` 和对勾，悬停显示入口名与状态；点击已复制的标签会展开下方专区并定位到对应记录。② 「Pi 中的账号」专区标题右侧的「导入账号」按钮，打开同一个对话框，并以单选列表列出全部可导入的当前登录，默认选中尚未复制的账号；已复制过的账号标注「已导入为 `name/…`，可再新增一个入口」。对话框里查看来源、模型入口名称、新增范围与风险；未确认不写入，成功后在同一对话框提示一次“新开的 Pi 会话即可选用，无需重启；已打开的会话没看到时重新打开即可”。切换来源时，若用户未手动改过入口名，则按新来源重新生成默认名。默认入口名让人能看出账号：某个 Provider 的第一个账号用 `codex` / `grok`，之后的账号用 `codex-<邮箱前缀>`（如 `codex-alice/…`），仍冲突或没有邮箱时用 `codex2`、`codex3`…；Pi 里同一 Provider 可以并存任意多个账号，各占一个入口。名称须为 1–48 位小写字母、数字或连字符，以字母开头。
- 只支持经过字段/客户端校验的 Codex 文件型 ChatGPT OAuth 和 Grok xAI OAuth。API Key、钥匙串型 Codex 登录及 Claude Code 等来源暂不导入；不兼容或目标不可用时不显示入口。来源账号改变后提交旧来源标识会被拒绝，必须重新刷新并确认。
- Pi Adapter 在所配置 Pi 的用户目录（支持 `PI_CODING_AGENT_DIR`）写入独立 `auth.json` 条目和 `extensions/codexplus-account-<name>/` 扩展、非敏感导入记录。通过安装的 Pi 原生认证存储锁协调写入，复用该安装的 OAuth 刷新和模型传输实现。不覆盖内置名称、已有凭证、模型配置或本功能创建的同名入口；名称冲突应换名；导入前通过 Pi 离线模型目录检查已启用扩展注册的可用入口。外部扩展未来也可能注册名称，用户应选择未占用的新名称。
- 当前要求 npm 安装且暴露原生 Provider/AuthStorage 模块的 Pi。生成的扩展引用检测到的安装路径；迁移或删除该 Pi 安装后需修复/重新导入。不安装依赖、不登录、不刷新 token，也不进行收费模型探测。
- 下方「Pi 中的账号」专区仅在 Pi 可作为目标时出现，与账号表使用同一种卡片：每条记录展示来源账号（沿用来源标记）、来源 Agent、Pi 中的入口 `name/…`、“已复制”和复制时间（不显示“已验证/未验证”，因为目前没有任何来源可判定调用是否成功），行内提供「重新导入」「移除」。来源账号不是当前原生登录（换了账号、退出或改用 API）时，记录照常保留，不显示任何警告或提示，只是不再提供「重新导入」，仍可「移除」。没有记录时显示引导文案。不重复展示额度，已有 Pi 配置不自动认领；用户在 Pi 中改写或删除某条导入凭据后，该记录不再属于本功能：它直接从列表中消失，不显示任何状态文案；凭据若仍在则按普通 Pi 登录展示。本功能不会自动删除遗留的扩展目录，也不在界面上提示，交由 Pi 原生管理。元数据读取失败的条目同样跳过，不影响其余记录。
- Pi 不可用时整个专区不出现，上方账号行也不显示 Pi 标签：未安装、非 npm 安装、缺少订阅导入所需的原生模块，或从未运行过（没有 Pi 用户目录）都算不可用，不显示占位或错误提示。
- 专区标题是「Pi 中的账号」，标题旁有一句用途说明；点击标题可收起或展开整张列表（默认展开，仅在当前页面保持），收起时仍保留「导入账号」按钮。一张列表列出 Pi 的 `auth.json` 里的全部登录：codexplus 导入的记录排在前面（有「重新导入」「移除」）；Pi 原有的登录收在下方的「Pi 自有配置 N」折叠条里，**默认收起**，展开后只读显示，无任何按钮。OAuth 条目按其访问令牌自身的签发方与 client id 识别供应商（与 Codex/Grok 导出校验的是同一对常量），识别出的条目显示与上方账号表一致的供应商 Logo，与用户给 Pi 入口起的名字无关；同一签发方的其他应用、API Key 及无法识别的条目保留中性 Pi 标记，不猜测供应商。折叠状态只存在于当前页面，重新打开设置页恢复收起。没有 Pi 原有登录时不显示折叠条。Pi 原有登录显示账号标签和「Provider · 类型（OAuth / API Key / 其他）」；账号标签只在能从 OAuth 访问令牌里本地解出邮箱时才有，否则以 Provider 名作标题。另外读取 `models.json`：其中自带 `apiKey` 的自定义 Provider 也一并列出（类型记为 API Key，`name` 与 Provider 名不同时作为标签），仅在 `models.json` 配置而凭证仍在 `auth.json` 的按 Provider 名合并，不重复成两行。不显示凭证值或过期时间，不联网、不查额度。环境变量和扩展自行管理的登录不在其中。Pi 中完全没有登录时才显示引导文案。
- 从 Pi 移除前再次确认，仅移除本功能拥有的 Provider 扩展、凭证条目和记录，保留其他配置及用户追加的文件，不退出来源账号、不撤销服务端授权。新建 Pi 会话会启动新的 Pi 进程并读取最新配置，无需重启 codexplus；已打开的会话持有自己的进程，可能仍保留旧配置。
- 复制不是持续同步，也不增加额度。两端自行刷新同一 refresh token 可能互相影响登录；实际 Billing Source 遵循 Provider 规则。“已复制”不表示凭证或模型仍然可调用。“重新导入凭证”也需确认，仅允许同一来源账号更新本功能仍然拥有的入口；来源不是当前登录时不提供。换账号无需移除旧入口，直接为新账号新增一个入口即可，旧账号的入口继续保留。
- 浏览器契约仅包含来源标识、标签、Provider 类型、导入状态，以及其他登录的 Provider 名称、类型、可选的账号标签与识别出的供应商。源 Adapter 的 `credentialExport` 与目标 Adapter 的 `credentialImports` 只在后端交换授权；Codex 原生来源由 Host 的 Codex 模块提供。`codexplus/harness/credential-imports` 不接收 token 或路径，异常不转发 SDK 原始信息。没有跨 Host/SSH 的凭证搬运。

## 重置卡

有重置卡快照时，在 Codex 行的账号信息下显示「重置卡 N 张」入口，点击可展开最近到期时间以及接口提供的逐张到期清单。不单独占用表格列；没有重置卡数据时不显示入口，也不推断为零张。CodexHost 不提供「使用重置」，也不调用官方消耗接口。额度重置时间与重置卡到期时间是两类独立信息。

## 官方认证

Desktop `account/login/*` 和 `account/logout` 原样交给官方后端。Host 不建立凭据收藏库；仅用户确认的导入写入目标 Harness 自己的存储。不替换 loginId，不重建原生结果。官方认证完成后，设置页可更新当前身份与额度展示。

SSH 维持远端原生单账号，不传输本地凭据。

## 左侧导航栏外部 Harness 剩余额度

左侧导航为每个已安装且支持额度/余额查询的外部 Harness 渲染独立的环形图标。窄图标栏还在时，圆环在栏底、原生 Codex 圆环上方，不重复展示当前 Codex 账号。图标栏取消后，圆环横向排在侧栏导航列表末尾，最左侧是当前 Codex 账号的额度环。悬停或点击弹出额度详情；「刷新额度」刷新这一项，「管理账号」打开「设置 → 账号」。

Codex 详情卡展示 5 小时与本周窗口的剩余比例、重置倒计时，以及可用重置卡的张数和每张到期时间。浮层顶部的「默认监控」可固定圆环跟随 5 小时或本周额度，选择写入本地并在重启后保留；「自动」跟随两者中更紧张的窗口，被跟随的额度条标注「监控中」。这里只显示官方账号快照，不提供「使用重置」，也不调用官方消耗接口，也不估算全员重置概率。

积分余额浮窗在余额下方显示最近一批尚未到期的积分数量和时间。账号页可展开查看其余到期批次。

- **按插件版本持久化支持清单**：首次发现或检测到已安装插件集合/版本（`plugin.version`）发生变化时，以 `listHarnessAccountSources` 与已安装 `listHarnessAccountDirectory` 的交集计算支持额度查询的外部 Harness 清单，连同插件版本映射、用户自定义排序和最近一次有效额度快照持久化到浏览器 `localStorage`（仅包含展示用遥测，不含任何凭据或路径）。后续打开界面或切换进入「设置」时直接渲染固定图标，不重新逐个探测能力，也不因设置页刷新而隐藏或闪烁。
- **拖拽与键盘自定义顺序**：存在多个外部 Harness 额度图标时，竖栏按住图标上下拖动（或 `Alt + ↑ / ↓`），横排按住左右拖动（或 `Alt + ← / →`，上下方向同样可用）调整顺序并本地持久化；按 `Esc` 可取消拖拽。Codex 额度环固定在横排最左侧，不参与这组排序。新发现的 Harness 默认追加在自定义顺序之后。
- **错峰异步定时刷新与局部刷新**：挂载后与每 5 分钟（仅在窗口可见且距上次成功刷新超过 60 秒时）在后台按 120ms 错峰逐个异步刷新各固定 Harness 的额度（耗时较长的 Adapter 排在队列末尾），避免阻塞或卡顿；「设置 → 账号」与输入框额度查询到的新快照也会实时同步到左侧栏。横排上的 Codex 额度使用同一节奏刷新。弹窗里的「刷新额度」只刷新当前这一项，并保留其他图标与旧快照。动作挂在弹层上，额度重绘不会把这次点击丢掉。

## 用量浮窗

用量浮窗不重复展示 5 小时和 7 天额度；额度继续由专属额度入口展示。

用量浮窗只展示会话用量指标，不显示账号身份；没有可展示的用量数据时隐藏入口。当前 Codex 账号身份可在 Agent 选择入口的悬停提示和设置 → 账号中查看。

## 实现与验证

- `docs/product/codex-native-account-switching-design.md`：多账号能力已删除后的只读额度边界。
- `openspec/changes/remove-codex-multi-account/`：删除 Host 多账号管理的产品契约。
- `packages/host-runtime/src/account/codex-account-control.ts`：当前官方身份的只读投影。
- `packages/host-runtime/src/native-account-host.ts`：本地当前身份读取。
- `packages/host-runtime/src/native-account-observer.ts`：原生认证后更新显示身份，不收藏凭据。
- `packages/renderer-extension/src/settings/accounts-page.ts`：身份、额度与导入入口挂载。
- `packages/renderer-extension/src/settings/credential-imports.ts`：Pi 导入标签、来源选择对话框与「Pi 中的账号」专区。
- `packages/adapters/pi/src/pi-credential-imports.ts`：Pi 原生存储和导入配置所有权管理。
- `packages/host-runtime/src/credential-imports.ts`：通过公共 Adapter 契约路由后端凭证转移。
- `packages/renderer-extension/src/settings/accounts-list.ts`：统一账号行与重置卡数量展开。
- `packages/renderer-extension/src/settings/account-privacy.ts`：邮箱中间位遮挡。
- `packages/renderer-extension/src/settings/accounts-usage.ts`：额度窗口分列、额外具名额度和重置卡详情。
- `packages/renderer-extension/src/settings/accounts-reset-time.ts`：紧凑重置时间与页面本地倒计时。
- `packages/renderer-extension/src/settings/harness-accounts.ts`：其他 Harness 只读账号查询状态与跨视图快照发布/订阅。
- `packages/renderer-extension/src/settings/rail-quota-store.ts`：左侧导航栏额度支持清单、自定义顺序、每 Harness 监控目标与快照的版本化本地持久化。
- `packages/renderer-extension/src/settings/rail-quota-drag.ts`：额度图标拖拽排序。竖栏沿纵向，横排沿横向。
- `packages/renderer-extension/src/settings/rail-quota.ts`：导航栏分 Harness 环形图标、详情浮窗与错峰异步后台刷新。
- `packages/renderer-extension/src/settings/rail-codex-quota.ts`：横排上的当前 Codex 额度、重置倒计时和重置卡到期信息。
- `packages/host-runtime/src/harness-accounts.ts`：公共只读账号聚合与校验。
- `packages/shared-contracts/src/harness-accounts.ts`：浏览器安全的只读快照与请求契约。
- `packages/renderer-extension/src/settings/accounts.css`：明暗主题及窄窗口布局。
- `packages/renderer-extension/test/settings/`：设置页及额度单元测试。
