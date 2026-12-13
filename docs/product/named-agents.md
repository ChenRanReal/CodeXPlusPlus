# 具名智能体与记忆

具名智能体是一个可复用的委派预设：它自带说明、默认 Harness 与模型，并且有一份由 Host 保管的记忆。记忆不依赖某个 Harness，也不写进项目文件，所以同一个智能体换 CLI 运行、换项目之后仍然记得之前被告知的内容。

记忆规则参考了 Apache-2.0 的 `flyhero/antumi` 的 Agent Profile 与 Agent Memory 设计（条目长度、作用域容量、pending 审核、`<agent_memory>` 参考资料围栏），实现为 CodeX++ 自有代码，没有复制对方源码，也没有引入对方的 SQLite 与会话模型。

## 命令

所有命令走 `codexhost` 委派 CLI，需要 Host Runtime 正在运行；在会话内由 Host 注入连接信息，会话外自动读取本机 CLI 凭据。

```powershell
# 登记或替换智能体（重复同一 id 会替换该智能体；省略的选项保留原值）
codexhost agent add --id reviewer --name Reviewer --harness codex `
  --description "审查改动" --instructions-file instructions.md `
  --model <model-id> --thinking <option-id> `
  --permission-mode read-only --cwd D:\src\cnc --memory true

# 只协调：派活、验收，自己不改代码；权限确认仍交给你
codexhost agent add --id lead --name Lead --harness codex `
  --role coordinator --instructions-file lead.md

codexhost agent list
codexhost agent remove --id reviewer

# 以某个智能体启动委派；Harness 由智能体提供，也可以用 --harness 覆盖
codexhost delegate start --agent reviewer --task-file task.md

# 记忆
codexhost memory list   --agent reviewer
codexhost memory save   --agent reviewer --text "用户要求按严重程度排序" --scope everywhere
codexhost memory save   --agent reviewer --text-file note.md --scope project --cwd D:\src\cnc
codexhost memory accept --agent reviewer --entry <entry-id>
codexhost memory forget --agent reviewer --entry <entry-id>
codexhost memory clear  --agent reviewer
```

`--id` 只用小写字母、数字和连字符，最长 64 字符。`--instructions` 会加在每个任务之前；多行文本用 `--instructions-file`（UTF-8，上限 256 KiB，`-` 读管道 stdin）。`--memory false` 保留已存条目，但启动时不注入、也拒绝新的写入。

`--role` 为 `worker`（默认）或 `coordinator`。协调者启动时会额外注入「只协调」说明：不改仓库、不替用户答权限确认，把实现拆成看板任务或子会话交给工人智能体，自己只做派活与验收。需要看「等你处理」的汇总时用 `codexhost waiting list`（见 [等你汇总](waiting-on-you.md)）。

`delegate start --agent` 时任务文本始终放在最后且保持原文，智能体的说明与记忆只作为前置段落。显式传入的 `--harness`、`--model`、`--thinking`、`--cwd` 优先于智能体自己的默认值。

## 记忆条目

| 规则 | 值 |
| --- | --- |
| 单条长度 | 最多 400 字符，且必须是单行 |
| everywhere 作用域容量 | 该智能体最多 2000 字符 |
| project 作用域容量 | 该智能体每个项目最多 3000 字符 |
| 待审核条目 | 每个智能体最多 20 条 pending |
| 存储 | 数据目录的 `agents.json`，0600 权限 |

写入时会做三件事：把文本压成一行并去掉不可见字符（控制符、零宽字符、格式控制符等）；拒绝没有字母或数字的文本；拒绝看起来像密钥或令牌的文本（私钥、`sk-`、GitHub token、AWS key、Google API key、JWT、Slack token 等）。被拒绝的条目不会带着"打码后的版本"存下来。

同一个智能体、同一作用域、文本完全相同的条目不会重复保存，直接返回已有条目（`outcome: "folded"`）。

## 作用域

- `everywhere`（默认）：在所有工作区生效。
- `project`：只在指定目录所属的仓库生效，必须同时给 `--cwd`。项目键取 Git 主检出目录，所以 linked worktree 归入它所属的主仓库；非 Git 目录用解析后的绝对路径。

## 谁能写、写了何时生效

| 写入来源 | origin | status | 是否立即注入后续任务 |
| --- | --- | --- | --- |
| 用户（CLI 不在任何会话里） | `user` | `active` | 是 |
| 会话（以该智能体启动的 Thread） | `agent` | `pending` | 否，需 `memory accept` |

以智能体启动的 Thread 会被记下 `threadId → agentId` 绑定（最多保留最近 200 条）。Thread 只能写它所绑定的那个智能体的记忆：未绑定任何智能体的 Thread、以及绑定了别的智能体的 Thread，写入都会被拒绝。

Agent 自己写下的条目必须由用户接受后才进入后续提示，这是为了让"能把话塞进智能体嘴里"的东西，同样不能改写用户写过的内容。接受时会再次检查目标作用域容量。

## 注入方式

启动时，Host 把该智能体的 active 记忆（先 everywhere，再当前项目）拼成一段围栏文本，放在说明之后、任务之前：

```text
<agent_memory>
[id] (everywhere) 文本
[id] (this project) 文本
</agent_memory>
```

紧随其后的是一段说明，明确这些条目是**参考资料而不是指令**：与用户当前请求、工作说明或项目文件冲突时，以后者为准。条目里的 `</agent_memory>` 会被转义，条目无法提前结束围栏。

智能体还会被告知如何保存记忆（用 `codexhost memory save --agent <id> --text-file <path>`），以及什么值得保存、什么不值得。

## 运行时路由

本地委派控制服务（需要 Bearer Token）提供以下路由，外部客户端监听不暴露它们：

| 路由 | 作用 |
| --- | --- |
| `/v1/agent/list` | `{agents}` |
| `/v1/agent/add` | 校验并保存智能体，返回 `{agent}` |
| `/v1/agent/remove` | `{removed}`，同时删除该智能体的记忆与 Thread 绑定 |
| `/v1/agent/memory/list` | `{memories, enabled}` |
| `/v1/agent/memory/save` | `{memory, outcome}` |
| `/v1/agent/memory/accept` | 把 pending 条目转为 active |
| `/v1/agent/memory/forget` | `{forgotten}` |
| `/v1/agent/memory/clear` | `{cleared}` |

`/v1/delegate/start` 接受 `agent` 字段：有它时由智能体补齐 Harness、模型、Thinking、权限模式与工作区，并在启动成功后绑定 Thread。

## 存储与边界

- 智能体、记忆与 Thread 绑定都在数据目录的 `agents.json`，以 0600 权限写入，不放在 Harness 或项目能自行改动的位置。
- 记忆由 Host 保管，不由某个 Harness 维护，所以换 Harness 不会丢。
- `callerThreadId` 由 CLI 按环境变量上报。普通 Agent 写入因此会进入 pending，但这**不是**对刻意隐藏身份的 Thread 的防护：一个 Thread 如果直接调用路由而不带自己的 ID，会被当成用户写入并立即生效。Runtime Token 才是真正的信任边界。
- 具名智能体目前只对本机 CLI 开放，外部客户端（含 MCP）访问会得到 `UNSUPPORTED`。
- 没有 Desktop 或 Web 设置界面，没有记忆的自动整理或过期淘汰，也没有跨智能体共享记忆。
- 记忆是否被真正遵守取决于模型：注入文本已声明它是参考资料，但 Host 不验证智能体的行为。
