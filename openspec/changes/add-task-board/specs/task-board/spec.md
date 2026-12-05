## Purpose

为明确交办的需求提供可持续追踪的任务卡，让用户从独立看板启动跨 Agent 工作、查看执行证据，并在最终确认后关闭任务。

## ADDED Requirements

### Requirement: Task board navigation and ownership

Desktop SHALL 在 CodeX++ 设置上方提供任务看板入口。共享 Host SHALL 持久化任务及其来源、执行记录与验收状态。

#### Scenario: Reopen the board

- **WHEN** 用户从看板手动建卡后关闭再打开 Desktop
- **THEN** 卡片按未执行、执行中、待验收或已完成显示，已绑定的对话仍可打开

### Requirement: Explicit conversation capture

Agent SHALL 能将用户明确交办的事项记录为任务卡，并能修改同一来源所建立的卡片。重复提交相同请求 MUST NOT 产生重复任务。

#### Scenario: Follow up in the source thread

- **WHEN** 发起任务的 Thread 补充验收条件并指定既有卡片
- **THEN** Host 更新该卡，保留任务和来源标识

### Requirement: Task execution and review

Host SHALL 通过已选工作流串行执行任务阶段，保留阶段 Thread 和执行结果。启动 MUST 由使用者批准工作目录和阶段权限。执行结束 SHALL 进入待验收，使用者接受后进入已完成。

#### Scenario: Test stage rejects the result

- **WHEN** 测试结论不通过且仍可返工
- **THEN** Host 交回实施阶段，再执行后续验证，并呈现返工记录
