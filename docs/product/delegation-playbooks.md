# 多 Agent 高频协作手册（Review / 对抗审查 / 接力 / 并行开发）

本手册汇总基于 `codexplus` 现有委派原语（`delegate start`、`thread read`、`thread wait`、`thread watch`、`thread send`、`--worktree`）沉淀出的四种高频多 Agent 协作模式。Host 保持协议中立，不强行改写提示词或自动合并分支；编排方按场景组合这些原语即可。

---

## 1. 只读代码审查（Read-Only Review）

**适用场景**：在提交或开 PR 前，让另一个模型/Harness（例如 Claude 写代码、Codex 做审查）独立检查当前改动，且明确禁止修改文件。

**推荐做法**：
1. 将审查指令写入 UTF-8 临时文件（Windows 下避免 shell heredoc），明确要求“只读审查，不修改任何文件，基于 `git diff` 按严重程度列出真实缺陷及文件行号”。
2. 发起委派并注册 watch（或有界 wait）：
   ```powershell
   & $env:CODEXPLUS_CLI_PATH delegate start `
     --harness codex `
     --task-name "Read-only review" `
     --task-file .\review-task.txt `
     --watch true `
     --format compact
   ```
3. 收到完成通知后，读取结果并可用 `--changes` 确认工作区确实没有被改动：
   ```powershell
   & $env:CODEXPLUS_CLI_PATH thread read <thread> --changes --format compact
   ```

---

## 2. 对抗性架构审查（Adversarial Review）

**适用场景**：核心协议、并发控制、持久化或安全边界改动，需要另一个模型专门挑战设计假设、竞态条件、失败恢复和更简替代方案。

**推荐任务要点**（写入 `--task-file`）：
- 指定对照基线（如 `git diff main...HEAD`）和重点施压区域（如锁竞争、跨重启恢复、回滚边界、Windows 路径兼容）；
- 要求直接指出“当前方案最容易翻车的 3 个边界场景”与“是否存在更小更直接的替代设计”；
- 保持只读，不直接改代码；审查意见由主控或人类裁决后再决定是否修订。

---

## 3. 跨 Harness 接力（Cross-Harness Handoff）

**适用场景**：当前会话额度见底、模型陷入死胡同，或需要换一个擅长不同环节的 Harness 接着干。

外部 Thread 用 [同会话移交](thread-handoff.md)：Thread 还是原来那条，目录不变，上一个 Harness 的原生会话先收起来。切回那个 Harness 时恢复它的会话，只把离开期间的可见消息补过去。官方 Codex 会话不能在原地换 Harness，仍按下面的做法另开一条 Thread。

**另开 Thread 的做法**：
1. 只读提取源会话最近上下文与当前工作区变更事实：
   ```powershell
   & $env:CODEXPLUS_CLI_PATH thread read <source-thread> --view messages --changes --format text
   ```
2. 把“已完成事项、未完成目标、关键约束、已改动文件列表、下一步验证命令”整理成自包含的 UTF-8 任务文件。
3. 将任务派给目标 Harness（在同一目录接力，或必要时用 `--worktree` 在新分支继续）：
   ```powershell
   & $env:CODEXPLUS_CLI_PATH delegate start `
     --harness claude-code `
     --task-name "Handoff: <简短任务名>" `
     --task-file .\handoff-task.txt `
     --watch true `
     --format compact
   ```
4. 如果后续需要基于上次观察的 Turn 纠偏，带上 `--expected-turn <turnId>`，避免与人工新发的消息撞车。

---

## 4. 多 Worktree 并行扇出与范围核验（Parallel Fan-Out）

**适用场景**：一个大需求可拆成 2–4 个互不重叠的子模块（如后端 API、前端页面、测试套件），同时交给不同 Harness 并行实现。

**推荐做法**：
1. 在任务描述里为每个子任务明确**负责路径**与**验收命令**，并为每个会改代码的子任务分配独立 `--worktree <branch>`，避免并发互踩。
2. 一次性拉起该批次子任务（建议每批不超过 4 个），随后二选一：
   - **被动异步**：发起时都带 `--watch true`，然后结束当前 Turn，等待 Host 在子任务停下或提问时唤醒；
   - **批量聚合等待**：使用多 Thread `thread wait` 一次盯住整批任务：
     ```powershell
     & $env:CODEXPLUS_CLI_PATH thread wait <t1> <t2> <t3> --when all --timeout-ms 60000 --format compact
     ```
     （若希望哪个先出结果或先提问就立刻处理，用 `--when any`。）
3. 验收每个子任务时，用 `thread read <id> --changes --format compact` 核对子任务实际改动的文件清单（`staged` / `modified` / `untracked`），确认没有越界修改公共文件，再人工或由主控决定如何合入。
4. 若 watch 报告 `timedOut` 或 `unreadable`，必须先 `thread read` 或 `thread cancel` 确认原任务状态，禁止在原任务可能仍在运行时盲目重派重复任务。

---

## 5. 串行多 Agent 流水线（Sequential Workflow / Pipeline）

**适用场景**：多阶段存在严格先后依赖，例如 **Codex 规划（人工确认） → Cursor 实施（备选 WorkBuddy） → WorkBuddy 测试（失败自动返工实施） → Antigravity (Gemini) 验收**。由 Host Runtime 决定性控管阶段推进，避免下游 Agent 在前序未完成时抢跑。

### 配置与可视化监控
1. 打开 **设置 → 委派（多 Agent 协作）**，点击「导入经典模板（规划→实施→测试→验收）」或新建自定义模板：
   - **主 Agent 与备用 Agent（Fallback）**：为任意阶段设置备用 Agent（例如 `cursor-cli` 配 `workbuddy`），当主 Agent 遇到额度不足 / 限流 / 不可用 / 无人值守被策略降级时自动切换并记录切换原因。
   - **人工把关（Manual Gate）**：勾选后该阶段完成即暂停并通知主会话，待人工核准后才启动下一阶段。
   - **失败自动返工（Rework Loop）**：在测试或验收阶段指定回退目标阶段（如 `implement`）与最大返工轮数；子阶段输出 `WORKFLOW_VERDICT: REJECT: <原因>` 时，Host 自动将缺陷回传给实施阶段返工并重跑验证，超出轮数后失败停止，绝不误触发验收。
2. 同一页面顶部的 **串行工作流运行监控** 会以横向节点链路实时展示所有运行中与历史工作流的当前节点、备用切换状态、返工轮次，并支持直接点开各阶段子会话，或一键核准、退回重做、重试与取消。

### 对话与 CLI 调用方式
- **输入框 `#` 唤起**：在任意会话输入框输入 `#`，选择「串行工作流」中的模板（如 `#规划 → 实施 → 测试 → 验收`）并附上需求描述。主会话将单次调用 `workflow run --template <id> --task-file <file>` 并结束本轮，由 Host 接管后续全部阶段。
- **从中间阶段接力**：若已在当前会话完成规划，可在提示中要求从第 2 阶段起跑（`--from-stage 2`），直接把定案上下文送入实施 → 测试 → 验收。
- **CLI / 人工控制命令**：
  ```powershell
  & $env:CODEXPLUS_CLI_PATH workflow list --format compact
  & $env:CODEXPLUS_CLI_PATH workflow run --template plan-implement-test-accept --task-file .\task.txt --format compact
  & $env:CODEXPLUS_CLI_PATH workflow status <runId> --format compact
  & $env:CODEXPLUS_CLI_PATH workflow approve <runId> --format compact
  & $env:CODEXPLUS_CLI_PATH workflow reject <runId> --feedback "补充空列表边界测试" --format compact
  & $env:CODEXPLUS_CLI_PATH workflow retry <runId> --format compact
  & $env:CODEXPLUS_CLI_PATH workflow cancel <runId> --format compact
  ```
