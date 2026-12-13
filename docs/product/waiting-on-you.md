# 等你汇总

一条命令汇总当前需要你处理的事项：未答提问、待审核的智能体记忆、因议题关闭/改派而停下的来源审查、以及排队中的预约发送。

```powershell
codexhost waiting list
```

返回：

```json
{
  "questions": [{ "threadId": "...", "title": "...", "questions": [...] }],
  "memories": [{ "agentId": "...", "entryId": "...", "text": "..." }],
  "sources": [{ "key": "acme/cnc#12", "stopReason": "...", "threadId": "..." }],
  "schedules": [{ "id": "...", "threadId": "...", "mode": "at", "sendAt": 0 }]
}
```

路由：`POST /v1/waiting/list`。

提问来自最近更新的会话（默认最多 40 条）里仍带 `pendingQuestions` 的条目；记忆来自具名智能体的 pending 条目；来源来自 `status=stopped` 的导入；预约来自 pending 的 `schedule list`。

没有 Desktop 角标自动推送；需要时显式调用本命令或路由。
