import { taskBoardMessages } from "./task-board-messages.js";

/** Desktop settings, inspector and overview copy. User-authored text is kept verbatim. */
export function sessionTodoMessages(locale: string) {
  const board = taskBoardMessages(locale);
  return {
    close: board.close,
    cancel: board.cancelAction,
    done: board.done,
    save: board.saveChanges,
    title: board.titleLabel,
    ...(board.locale === "zh-CN"
      ? {
          overview: "待办总览",
          todos: "待办",
          settings: "会话",
          record: "记录待办",
          description: "让 Agent 记录回复中的后续事项。关闭后隐藏待办，保留已有记录。",
          user: "需要你",
          agent: "Agent 可做",
          note: "备注（可选）",
          item: "待办事项",
          edit: "编辑",
          add: "添加一组",
          addItem: "添加一项",
          remove: "移除",
          deleteGroup: "删除这一组",
          empty: "没有待办。",
          emptyOverview: "没有未完成的待办。",
          loading: "正在读取…",
          error: "无法读取或保存待办，请重试。",
          invalid: "请填写标题和每一项待办。",
          handoff: "交给 Agent",
          quote: "请处理这项待办",
          open: "打开会话",
          assignmentFailed: "无法将待办加入当前输入框。",
        }
      : {
          overview: "Todo overview",
          todos: "Todos",
          settings: "Session",
          record: "Record todos",
          description:
            "Let the Agent record follow-ups from its replies. Turning this off hides todos and retains saved items.",
          user: "Needs you",
          agent: "Agent can do",
          note: "Note (optional)",
          item: "Todo item",
          edit: "Edit",
          add: "Add group",
          addItem: "Add item",
          remove: "Remove",
          deleteGroup: "Delete group",
          empty: "No todos yet.",
          emptyOverview: "No open todos.",
          loading: "Loading…",
          error: "Could not load or save todos. Try again.",
          invalid: "Enter a title and text for every item.",
          handoff: "Hand to Agent",
          quote: "Please handle this todo",
          open: "Open Thread",
          assignmentFailed: "Could not add the todo to the current composer.",
        }),
  };
}
