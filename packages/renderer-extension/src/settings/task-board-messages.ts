export interface TaskBoardMessages {
  readonly locale: "en" | "zh-CN";
  readonly title: string;
  readonly pending: string;
  readonly running: string;
  readonly review: string;
  readonly done: string;
  readonly cancelled: string;
  readonly newTask: string;
  readonly quickAdd: string;
  readonly editTaskTitle: string;
  readonly createTaskSubmit: string;
  readonly saveChanges: string;
  readonly close: string;
  readonly cancelAction: string;
  readonly back: string;
  readonly backToBoard: string;
  readonly filter: string;
  readonly allProjects: string;
  readonly showCancelled: string;
  readonly sortUpdated: string;
  readonly sortCreated: string;
  readonly empty: string;
  readonly emptyFiltered: string;
  readonly emptyCancelled: string;
  readonly titleLabel: string;
  readonly titlePlaceholder: string;
  readonly description: string;
  readonly descriptionPlaceholder: string;
  readonly noDescription: string;
  readonly project: string;
  readonly projectPlaceholder: string;
  readonly projectLockedHint: string;
  readonly recentProjects: string;
  readonly source: string;
  readonly sourceBadge: string;
  readonly start: string;
  readonly configure: string;
  readonly configureTitle: string;
  readonly configureSubtitle: string;
  readonly loadingAgents: string;
  readonly stageLink: string;
  readonly stagesHeading: string;
  readonly summaryLabel: string;
  readonly changesLabel: string;
  readonly approve: string;
  readonly retry: string;
  readonly cancel: string;
  readonly accept: string;
  readonly returnTask: string;
  readonly reworkHeading: string;
  readonly feedback: string;
  readonly submitRework: string;
  readonly agents: string;
  readonly read: string;
  readonly write: string;
  readonly skip: string;
  readonly runTemplate: string;
  readonly automatic: string;
  readonly missing: string;
  readonly lost: string;
  readonly loading: string;
  readonly enabled: string;
  readonly runningStatus: string;
  readonly failedStatus: string;
  readonly needsInput: string;
  readonly awaitingApproval: string;
  readonly noResult: string;
  readonly remember: string;
  readonly revoke: string;
  readonly autoStartActive: string;
  readonly edit: string;
  readonly skipped: string;
  readonly rejected: string;
  readonly waiting: string;
  readonly fallback: string;
  readonly noProject: string;
  readonly noAgentSelected: string;
  readonly updatedAtLabel: string;
  readonly attentionLabel: string;
  readonly openWindow: string;
  readonly windowBlocked: string;
  readonly railLabel: (attention: number, running: number) => string;
  readonly justNow: string;
  readonly minutesAgo: (count: number) => string;
  readonly hoursAgo: (count: number) => string;
  readonly daysAgo: (count: number) => string;
}

const english: TaskBoardMessages = {
  locale: "en",
  title: "Task board",
  pending: "Not started",
  running: "In progress",
  review: "In review",
  done: "Completed",
  cancelled: "Cancelled",
  newTask: "New task",
  quickAdd: "Write a task",
  editTaskTitle: "Edit task",
  createTaskSubmit: "Create task",
  saveChanges: "Save changes",
  close: "Close",
  cancelAction: "Cancel",
  back: "Back",
  backToBoard: "Back to board",
  filter: "Search tasks or projects",
  allProjects: "All projects",
  showCancelled: "Cancelled",
  sortUpdated: "Recently updated",
  sortCreated: "Created time",
  empty: "Empty",
  emptyFiltered: "No matching tasks",
  emptyCancelled: "No cancelled tasks",
  titleLabel: "Title",
  titlePlaceholder: "e.g. Fix CSV export UTF-8 encoding",
  description: "Requirement and acceptance criteria",
  descriptionPlaceholder: "Describe the goal, constraints, and how to verify completion…",
  noDescription: "No additional details provided.",
  project: "Git project path",
  projectPlaceholder: "Absolute path to a local Git repository",
  projectLockedHint: "Project path is locked once execution starts.",
  recentProjects: "Recent projects",
  source: "Open source chat",
  sourceBadge: "From chat",
  start: "Start task",
  configure: "Configure & run",
  configureTitle: "Configure Agents & run",
  configureSubtitle: "Choose the workflow and native permissions each Agent may use.",
  loadingAgents: "Loading ready Agents…",
  stageLink: "Open chat",
  stagesHeading: "Execution pipeline",
  summaryLabel: "Summary",
  changesLabel: "Changes",
  approve: "Approve stage",
  retry: "Retry",
  cancel: "Cancel task",
  accept: "Accept result",
  returnTask: "Return for changes",
  reworkHeading: "Return for rework",
  feedback: "Describe what needs to be fixed or verified…",
  submitRework: "Send back",
  agents: "Agents and native permissions",
  read: "Planning & review",
  write: "Implementation & checks",
  skip: "Do not use",
  runTemplate: "Workflow",
  automatic: "Automatic · Plan → Implement → Test → Review",
  missing: "The Host has not connected.",
  lost: "Run history unavailable",
  loading: "Working…",
  enabled: "Worktree",
  runningStatus: "Running",
  failedStatus: "Failed",
  needsInput: "Awaiting input",
  awaitingApproval: "Awaiting approval",
  noResult: "Not started",
  remember: "Allow future explicit chat requests to start automatically in this project",
  revoke: "Turn off auto-start",
  autoStartActive: "Auto-start enabled for this project",
  edit: "Edit",
  skipped: "Skipped",
  rejected: "Returned",
  waiting: "Pending",
  fallback: "Fallback",
  noProject: "Add an absolute Git project path first before starting.",
  noAgentSelected: "Select at least one Agent permission to run this task.",
  updatedAtLabel: "Updated",
  attentionLabel: "Needs attention",
  openWindow: "Open in a window",
  windowBlocked: "This view cannot open a new window.",
  railLabel: (attention, running) =>
    attention === 1
      ? "Task board, 1 needs attention"
      : attention > 1
        ? `Task board, ${attention} need attention`
        : running > 0
          ? `Task board, ${running} in progress`
          : "Task board",
  justNow: "Just now",
  minutesAgo: (count) => `${count}m ago`,
  hoursAgo: (count) => `${count}h ago`,
  daysAgo: (count) => `${count}d ago`,
};

const chinese: TaskBoardMessages = {
  locale: "zh-CN",
  title: "任务看板",
  pending: "未执行",
  running: "执行中",
  review: "待验收",
  done: "已完成",
  cancelled: "已取消",
  newTask: "新建任务",
  quickAdd: "写下一个任务",
  editTaskTitle: "编辑任务",
  createTaskSubmit: "创建任务",
  saveChanges: "保存修改",
  close: "关闭",
  cancelAction: "取消",
  back: "返回",
  backToBoard: "返回看板",
  filter: "搜索任务、项目或 ID",
  allProjects: "全部项目",
  showCancelled: "已取消",
  sortUpdated: "按更新时间",
  sortCreated: "按创建时间",
  empty: "空",
  emptyFiltered: "无匹配任务",
  emptyCancelled: "暂无已取消任务",
  titleLabel: "任务标题",
  titlePlaceholder: "例如：修复 CSV 导出中文编码问题",
  description: "需求与验收条件",
  descriptionPlaceholder: "补充需求背景、实现范围和验收标准…",
  noDescription: "暂无详细需求说明。",
  project: "Git 项目路径",
  projectPlaceholder: "本地 Git 仓库的绝对路径",
  projectLockedHint: "任务启动后不可更改项目路径。",
  recentProjects: "常用项目",
  source: "打开来源对话",
  sourceBadge: "来自对话",
  start: "启动任务",
  configure: "配置并启动",
  configureTitle: "配置 Agent 与启动",
  configureSubtitle: "选择执行流程，并为参与协作的 Agent 授权原生权限。",
  loadingAgents: "正在读取可用 Agent…",
  stageLink: "打开对话",
  stagesHeading: "执行阶段",
  summaryLabel: "阶段总结",
  changesLabel: "改动摘要",
  approve: "批准此阶段",
  retry: "重试",
  cancel: "取消任务",
  accept: "验收通过",
  returnTask: "退回修改",
  reworkHeading: "退回修改说明",
  feedback: "说明需要补充或修复的问题…",
  submitRework: "确认退回",
  agents: "Agent 与原生权限",
  read: "规划与审查",
  write: "实施与检查",
  skip: "不使用",
  runTemplate: "执行流程",
  automatic: "自动分工 · 规划 → 实施 → 测试 → 审查",
  missing: "尚未连接 Host。",
  lost: "执行记录不可用",
  loading: "处理中…",
  enabled: "工作目录",
  runningStatus: "运行中",
  failedStatus: "执行失败",
  needsInput: "等待回答",
  awaitingApproval: "等待批准",
  noResult: "尚未启动",
  remember: "允许本项目后续明确交办的任务从对话直接启动",
  revoke: "关闭自动启动",
  autoStartActive: "此项目已开启对话自动启动",
  edit: "编辑",
  skipped: "已跳过",
  rejected: "已退回",
  waiting: "待执行",
  fallback: "备用切换",
  noProject: "请先编辑任务并填写 Git 项目的绝对路径。",
  noAgentSelected: "请至少为一个 Agent 选择可用权限。",
  updatedAtLabel: "更新于",
  attentionLabel: "需要处理",
  openWindow: "在新窗口打开",
  windowBlocked: "当前界面无法打开新窗口。",
  railLabel: (attention, running) =>
    attention > 0
      ? `任务看板，${attention} 项需要处理`
      : running > 0
        ? `任务看板，${running} 项执行中`
        : "任务看板",
  justNow: "刚刚",
  minutesAgo: (count) => `${count} 分钟前`,
  hoursAgo: (count) => `${count} 小时前`,
  daysAgo: (count) => `${count} 天前`,
};

export function taskBoardMessages(locale: string): TaskBoardMessages {
  return locale === "zh-CN" ? chinese : english;
}

export function formatTaskRelativeTime(
  iso: string,
  copy: TaskBoardMessages,
  now = Date.now(),
): string {
  const timestamp = Date.parse(iso);
  if (Number.isNaN(timestamp)) return "";
  const deltaSeconds = Math.max(0, Math.floor((now - timestamp) / 1000));
  if (deltaSeconds < 60) return copy.justNow;
  const minutes = Math.floor(deltaSeconds / 60);
  if (minutes < 60) return copy.minutesAgo(minutes);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return copy.hoursAgo(hours);
  const days = Math.floor(hours / 24);
  if (days < 7) return copy.daysAgo(days);
  try {
    return new Intl.DateTimeFormat(copy.locale, { month: "short", day: "numeric" }).format(
      new Date(timestamp),
    );
  } catch {
    return iso.slice(0, 10);
  }
}

export function formatTaskDateTime(iso: string, locale: string): string {
  const timestamp = Date.parse(iso);
  if (Number.isNaN(timestamp)) return iso;
  try {
    return new Intl.DateTimeFormat(locale, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(timestamp));
  } catch {
    return iso;
  }
}

export function projectBasename(cwd: string): string {
  const normalized = cwd.replace(/[\\/]+$/, "");
  const parts = normalized.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) ?? cwd;
}
