# 模型来源

设置里的「模型来源」登记本机 Provider，并把已登录账号的模型反代到回环地址。第一项是 Trae CN 个人账号。

## 页面

Desktop 设置、Web 设置和控制台都能打开这一页。未登录时可以开始浏览器登录；登录进行中可以取消。登录完成后页面显示：

- 账号名称
- 反代地址，形如 `http://127.0.0.1:8792`。Claude Code 会自己请求 `{地址}/v1/messages`
- 只在本机有效的 API Key
- 这份账号当前能用的模型 id

明确的企业登录（`scope=saas`、企业账号类型，或带回租户信息）会在回调里被拒绝，不会写入本地状态。个人账号上的 `TenantID` 仍可登录。退出只删除本机保存的 Trae 登录，不调用 Trae 的远程注销。

## 反代

Host 在数据目录的 `model-sources/state.json` 保存 API Key、端口和 Trae 登录。文件权限尽量限制为当前用户。代理只监听 `127.0.0.1`。

可用接口：

- `GET /v1/models`
- `POST /v1/messages`（Anthropic Messages，流式）
- `POST /v1/chat/completions`（OpenAI Chat Completions，流式）

请求必须带页面上的 API Key，放在 `Authorization: Bearer` 或 `x-api-key`。代理把对话转到 Trae CN 的模型接口，并把文本、思考和 `<tool_call>{...}</tool_call>` 形式的工具调用翻回客户端协议。

连接页只在 Host 提供可切换的模型来源时显示下拉选项。登录 Trae CN 后，支持该代理协议的 Agent 可以在官方模型与 Trae CN 之间切换。

切到 Trae CN 时，Host 只改 Claude Code 用户配置 `~/.claude/settings.json`（或 `CLAUDE_CONFIG_DIR` 下的同名文件）里的 `env.ANTHROPIC_BASE_URL`、`env.ANTHROPIC_API_KEY` 和 `env.ANTHROPIC_AUTH_TOKEN`。第一次写入前会记下这三个字段原来的值。改回官方时按那份记录恢复，权限、hooks 和其他字段不动。配置无法解析时不写入。Claude Code 会重新读取这份配置。Codex++ 启动的新对话仍带上同一组环境变量；已经创建的对话保持创建时的来源。
