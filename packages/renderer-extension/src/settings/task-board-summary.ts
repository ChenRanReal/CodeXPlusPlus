export interface TaskBoardCountCard {
  readonly state: "pending" | "running" | "review" | "done" | "cancelled";
  readonly run?: { readonly status?: string | undefined } | undefined;
}

export interface TaskBoardRailSummary {
  readonly pending: number;
  readonly running: number;
  readonly review: number;
  readonly done: number;
  /** 待验收，加上执行中里需要人处理的任务。 */
  readonly attention: number;
  /** 执行中、且当前不需要人处理的任务。 */
  readonly quietRunning: number;
}

const ATTENTION_RUN_STATUS = new Set(["failed", "needsInput", "awaitingApproval"]);

function runningNeedsPerson(card: TaskBoardCountCard): boolean {
  if (card.state !== "running") return false;
  const status = card.run?.status;
  if (!status) return true;
  return ATTENTION_RUN_STATUS.has(status);
}

export function summarizeTaskBoard(cards: readonly TaskBoardCountCard[]): TaskBoardRailSummary {
  let pending = 0;
  let running = 0;
  let review = 0;
  let done = 0;
  let attentionRunning = 0;
  for (const card of cards) {
    if (card.state === "pending") pending += 1;
    else if (card.state === "running") {
      running += 1;
      if (runningNeedsPerson(card)) attentionRunning += 1;
    } else if (card.state === "review") review += 1;
    else if (card.state === "done") done += 1;
  }
  return {
    pending,
    running,
    review,
    done,
    attention: review + attentionRunning,
    quietRunning: running - attentionRunning,
  };
}
