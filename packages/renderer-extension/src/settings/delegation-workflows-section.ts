import {
  defaultPlanImplementTestAcceptDraft,
  harnessIdSchema,
  type HarnessId,
  type HarnessPluginDescriptor,
  type WorkflowFallbackPolicy,
  type WorkflowGateMode,
  type WorkflowRun,
  type WorkflowRunActionParams,
  type WorkflowRunStage,
  type WorkflowRunStartParams,
  type WorkflowSnapshot,
  type WorkflowStage,
  type WorkflowStageStatus,
  type WorkflowStageTarget,
  type WorkflowTemplate,
  type WorkflowTemplateDraft,
} from "@codexplus/shared-contracts";

import { createRendererAgentIcon, rendererAgentLabel } from "../renderer-agent-icon.js";
import type { RendererSettingsLocale } from "./localization.js";

export interface WorkflowSectionAgent {
  readonly id: string;
  readonly name: string;
  readonly plugin?: HarnessPluginDescriptor | undefined;
}

export interface RendererWorkflowClient {
  listWorkflows?(): Promise<WorkflowSnapshot>;
  saveWorkflowTemplate?(input: WorkflowTemplateDraft): Promise<WorkflowSnapshot>;
  deleteWorkflowTemplate?(id: string): Promise<WorkflowSnapshot>;
  startWorkflowRun?(input: WorkflowRunStartParams): Promise<WorkflowRun>;
  actionWorkflowRun?(input: WorkflowRunActionParams): Promise<WorkflowRun>;
}

export interface WorkflowSectionOptions {
  readonly doc: Document;
  readonly ownerWindow: Window | null;
  readonly locale: RendererSettingsLocale;
  readonly getClient: () => RendererWorkflowClient | null;
  readonly getAgents: () => readonly WorkflowSectionAgent[];
  readonly openThread?: ((threadId: string, signal: AbortSignal) => void | Promise<void>) | null;
  readonly signal: AbortSignal;
  readonly isActive: () => boolean;
}

export interface WorkflowSectionHandle {
  readonly root: HTMLElement;
  refreshAgents(): void;
  dispose(): void;
}

interface EditableStage {
  id: string;
  name: string;
  rolePrompt: string;
  harnessId: string;
  fallbacks: string[];
  fallbackOn: WorkflowFallbackPolicy;
  gate: WorkflowGateMode;
  reworkTargetStageId: string;
  maxReworkRounds: number;
}

interface EditableTemplate {
  id?: string;
  name: string;
  description: string;
  stages: EditableStage[];
}

const KNOWN_HARNESS_OPTIONS = [
  "codex",
  "cursor-cli",
  "workbuddy",
  "antigravity",
  "claude-code",
  "pi",
  "omp",
  "opencode",
  "grok",
  "codebuddy",
  "kimi-code",
  "qwen-code",
  "copilot",
  "hermes",
] as const;

const POLL_INTERVAL_MS = 3_000;

function zh(locale: RendererSettingsLocale): boolean {
  return locale === "zh-CN";
}

function statusText(status: WorkflowRun["status"] | WorkflowStageStatus, isZh: boolean): string {
  switch (status) {
    case "pending":
      return isZh ? "等待前序" : "Pending";
    case "running":
      return isZh ? "运行中" : "Running";
    case "awaitingApproval":
      return isZh ? "等待人工确认" : "Awaiting approval";
    case "needsInput":
      return isZh ? "等待回答" : "Needs input";
    case "completed":
      return isZh ? "已完成" : "Completed";
    case "rejected":
      return isZh ? "未通过" : "Rejected";
    case "failed":
      return isZh ? "已失败" : "Failed";
    case "skipped":
      return isZh ? "已跳过" : "Skipped";
    case "cancelled":
      return isZh ? "已取消" : "Cancelled";
  }
}

function stageGlyph(status: WorkflowStageStatus): string {
  switch (status) {
    case "completed":
      return "✓";
    case "running":
      return "●";
    case "awaitingApproval":
      return "⏸";
    case "needsInput":
      return "?";
    case "failed":
    case "rejected":
      return "✕";
    case "skipped":
      return "↷";
    case "cancelled":
      return "—";
    default:
      return "○";
  }
}

function isRunActive(run: WorkflowRun): boolean {
  return (
    run.status === "running" || run.status === "awaitingApproval" || run.status === "needsInput"
  );
}

function toEditable(template: WorkflowTemplate | WorkflowTemplateDraft): EditableTemplate {
  return {
    ...(template.id ? { id: template.id } : {}),
    name: template.name,
    description: template.description ?? "",
    stages: template.stages.map((stage) => ({
      id: stage.id,
      name: stage.name,
      rolePrompt: stage.rolePrompt ?? "",
      harnessId: stage.target.harnessId,
      fallbacks: stage.fallbacks.map((fb) => fb.harnessId),
      fallbackOn: stage.fallbackOn ?? "quota_or_unavailable",
      gate: stage.gate ?? "auto",
      reworkTargetStageId: stage.reworkTargetStageId ?? "",
      maxReworkRounds: stage.maxReworkRounds ?? 0,
    })),
  };
}

function toDraft(editable: EditableTemplate): WorkflowTemplateDraft {
  const stages: WorkflowStage[] = editable.stages.map((stage, index) => {
    const cleanId =
      stage.id
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/gu, "-")
        .replace(/^-+|-+$/gu, "") || `stage-${index + 1}`;
    const fallbacks: WorkflowStageTarget[] = stage.fallbacks
      .map((id) => id.trim())
      .filter((id) => id.length > 0 && id !== stage.harnessId)
      .slice(0, 4)
      .map((id) => ({ harnessId: harnessIdSchema.parse(id) }));
    const hasRework = Boolean(stage.reworkTargetStageId);
    return {
      id: cleanId,
      name: stage.name.trim() || `Stage ${index + 1}`,
      rolePrompt: stage.rolePrompt.trim(),
      target: { harnessId: harnessIdSchema.parse(stage.harnessId) },
      fallbacks,
      fallbackOn: stage.fallbackOn,
      gate: stage.gate,
      ...(hasRework ? { reworkTargetStageId: stage.reworkTargetStageId } : {}),
      maxReworkRounds: hasRework ? Math.max(1, Math.min(5, stage.maxReworkRounds || 1)) : 0,
    };
  });
  return {
    ...(editable.id ? { id: editable.id } : {}),
    name: editable.name.trim(),
    description: editable.description.trim(),
    stages,
  };
}

function formatRelativeTime(iso: string, isZh: boolean): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const deltaSec = Math.max(0, Math.round((Date.now() - ms) / 1_000));
  if (deltaSec < 60) return isZh ? `${deltaSec}秒前` : `${deltaSec}s ago`;
  const min = Math.round(deltaSec / 60);
  if (min < 60) return isZh ? `${min}分钟前` : `${min}m ago`;
  const hours = Math.round(min / 60);
  if (hours < 24) return isZh ? `${hours}小时前` : `${hours}h ago`;
  return iso.slice(0, 10);
}

export function createDelegationWorkflowsSection(
  options: WorkflowSectionOptions,
): WorkflowSectionHandle {
  const { doc, ownerWindow, locale, getClient, getAgents, openThread, signal, isActive } = options;
  const isZh = zh(locale);

  const root = doc.createElement("section");
  root.className = "settings-delegation__workflows";
  root.setAttribute(
    "aria-label",
    isZh ? "串行多 Agent 工作流与运行监控" : "Sequential multi-Agent workflows & live monitor",
  );

  let snapshot: WorkflowSnapshot = { templates: [], runs: [] };
  let loadError: string | null = null;
  let actionFeedback: { text: string; isError: boolean } | null = null;
  let busy = false;
  let editing: EditableTemplate | null = null;
  let quickRunTemplateId: string | null = null;
  let quickRunTask = "";
  let quickRunCwd = "";
  let quickRunFromStage = "1";
  let rejectRunId: string | null = null;
  let rejectFeedback = "";
  let pollTimer: number | null = null;
  let disposed = false;

  const agentById = (): Map<string, WorkflowSectionAgent> =>
    new Map(getAgents().map((agent) => [agent.id, agent]));

  const harnessChoices = (): Array<{ id: string; label: string }> => {
    const map = new Map<string, string>();
    for (const agent of getAgents()) map.set(agent.id, agent.name);
    for (const id of KNOWN_HARNESS_OPTIONS) {
      if (!map.has(id)) map.set(id, rendererAgentLabel(id));
    }
    return [...map.entries()].map(([id, label]) => ({ id, label }));
  };

  const labelForHarness = (harnessId: HarnessId | string): string => {
    const known = agentById().get(harnessId);
    return known?.name ?? rendererAgentLabel(harnessId);
  };

  const canUseWorkflows = (): boolean => Boolean(getClient()?.listWorkflows);

  const refresh = async (silent = false): Promise<void> => {
    const client = getClient();
    if (!client?.listWorkflows) {
      render();
      return;
    }
    try {
      const next = await client.listWorkflows();
      if (disposed || !isActive()) return;
      snapshot = next;
      loadError = null;
      render();
      schedulePoll();
    } catch (error) {
      if (disposed || !isActive()) return;
      if (!silent) {
        loadError =
          error instanceof Error
            ? error.message
            : isZh
              ? "加载工作流失败"
              : "Failed to load workflows";
        render();
      }
    }
  };

  const schedulePoll = (): void => {
    if (disposed || !isActive()) return;
    if (pollTimer !== null) {
      ownerWindow?.clearTimeout?.(pollTimer);
      pollTimer = null;
    }
    const hasActiveRuns = snapshot.runs.some(isRunActive);
    if (!hasActiveRuns || !ownerWindow?.setTimeout) return;
    pollTimer = ownerWindow.setTimeout(() => {
      pollTimer = null;
      if (disposed || !isActive()) return;
      if (doc.visibilityState === "hidden") {
        schedulePoll();
        return;
      }
      void refresh(true);
    }, POLL_INTERVAL_MS);
  };

  const runAction = async (label: string, operation: () => Promise<void>): Promise<void> => {
    if (busy) return;
    busy = true;
    actionFeedback = null;
    render();
    try {
      await operation();
      if (disposed || !isActive()) return;
      actionFeedback = { text: label, isError: false };
    } catch (error) {
      if (disposed || !isActive()) return;
      actionFeedback = {
        text: error instanceof Error ? error.message : String(error),
        isError: true,
      };
    } finally {
      busy = false;
      if (!disposed && isActive()) {
        render();
        schedulePoll();
      }
    }
  };

  const createButton = (
    text: string,
    className: string,
    onClick: () => void,
    disabled = false,
  ): HTMLButtonElement => {
    const button = doc.createElement("button");
    button.type = "button";
    button.className = className;
    button.textContent = text;
    button.disabled = disabled;
    button.addEventListener("click", onClick);
    return button;
  };

  const renderStageNode = (
    run: WorkflowRun,
    stage: WorkflowRunStage,
    index: number,
  ): HTMLElement => {
    const node = doc.createElement("div");
    node.className = `settings-wf__node is-${stage.status}`;
    if (index === run.currentStageIndex && isRunActive(run)) {
      node.classList.add("is-current");
    }
    node.dataset.stageId = stage.id;
    node.dataset.stageStatus = stage.status;

    const top = doc.createElement("div");
    top.className = "settings-wf__node-top";
    const glyph = doc.createElement("span");
    glyph.className = "settings-wf__node-glyph";
    glyph.textContent = stageGlyph(stage.status);
    const title = doc.createElement("span");
    title.className = "settings-wf__node-title";
    title.textContent = `${index + 1}. ${stage.name}`;
    top.append(glyph, title);

    const activeHarness = stage.activeHarnessId ?? stage.target.harnessId;
    const agentRow = doc.createElement("div");
    agentRow.className = "settings-wf__node-agent";
    const known = agentById().get(activeHarness);
    agentRow.append(createRendererAgentIcon(activeHarness, 14, doc, known?.plugin));
    const agentLabel = doc.createElement("span");
    agentLabel.textContent = labelForHarness(activeHarness);
    agentRow.append(agentLabel);

    const metaRow = doc.createElement("div");
    metaRow.className = "settings-wf__node-meta";
    const statusPill = doc.createElement("span");
    statusPill.className = `settings-wf__pill is-${stage.status}`;
    statusPill.textContent = statusText(stage.status, isZh);
    metaRow.append(statusPill);

    if (stage.usedFallback) {
      const fbBadge = doc.createElement("span");
      fbBadge.className = "settings-wf__badge is-fallback";
      fbBadge.textContent = isZh
        ? `↪ 备用（原 ${labelForHarness(stage.target.harnessId)}）`
        : `↪ Fallback (from ${labelForHarness(stage.target.harnessId)})`;
      if (stage.fallbackReason) fbBadge.title = stage.fallbackReason;
      metaRow.append(fbBadge);
    }
    if (stage.gate === "manual") {
      const gateBadge = doc.createElement("span");
      gateBadge.className = "settings-wf__badge";
      gateBadge.textContent = isZh ? "人工把关" : "Manual gate";
      metaRow.append(gateBadge);
    }
    if (stage.reworkTargetStageId && stage.maxReworkRounds > 0) {
      const reworkBadge = doc.createElement("span");
      reworkBadge.className = "settings-wf__badge";
      reworkBadge.textContent = isZh
        ? `打回→${stage.reworkTargetStageId} (${stage.reworkRoundsUsed}/${stage.maxReworkRounds})`
        : `Rework→${stage.reworkTargetStageId} (${stage.reworkRoundsUsed}/${stage.maxReworkRounds})`;
      metaRow.append(reworkBadge);
    }

    node.append(top, agentRow, metaRow);

    if (stage.threadId) {
      const openBtn = createButton(
        isZh ? "查看会话 ↗" : "Open thread ↗",
        "settings-wf__link-btn",
        () => {
          if (openThread && stage.threadId) {
            void openThread(stage.threadId, signal);
          } else if (stage.deepLink && ownerWindow) {
            ownerWindow.location.href = stage.deepLink;
          }
        },
      );
      node.append(openBtn);
    }

    return node;
  };

  const renderRunCard = (run: WorkflowRun): HTMLElement => {
    const card = doc.createElement("article");
    card.className = `settings-wf__run-card is-${run.status}`;
    card.dataset.workflowRunId = run.id;

    const head = doc.createElement("div");
    head.className = "settings-wf__run-head";

    const titleBox = doc.createElement("div");
    titleBox.className = "settings-wf__run-title-box";
    const nameEl = doc.createElement("div");
    nameEl.className = "settings-wf__run-name";
    nameEl.textContent = run.name;
    const statusBadge = doc.createElement("span");
    statusBadge.className = `settings-wf__pill is-${run.status}`;
    statusBadge.textContent = statusText(run.status, isZh);
    nameEl.append(" ", statusBadge);
    if (run.reworkCount > 0) {
      const rw = doc.createElement("span");
      rw.className = "settings-wf__badge is-rework";
      rw.textContent = isZh ? `已返工 ${run.reworkCount} 轮` : `Rework ×${run.reworkCount}`;
      nameEl.append(" ", rw);
    }
    const taskLine = doc.createElement("div");
    taskLine.className = "settings-wf__run-task";
    const timeText = formatRelativeTime(run.updatedAt, isZh);
    taskLine.textContent = `${run.task.slice(0, 120)}${run.task.length > 120 ? "…" : ""}${timeText ? ` · ${timeText}` : ""}`;
    titleBox.append(nameEl, taskLine);

    const actions = doc.createElement("div");
    actions.className = "settings-wf__run-actions";
    const client = getClient();
    const actionWorkflowRun = client?.actionWorkflowRun?.bind(client);
    if (actionWorkflowRun) {
      if (run.status === "awaitingApproval") {
        actions.append(
          createButton(
            isZh ? "核准并进入下一阶段" : "Approve & continue",
            "settings-wf__btn is-primary",
            () => {
              void runAction(
                isZh ? "已核准，正在启动下一阶段" : "Approved; launching next stage",
                async () => {
                  await actionWorkflowRun({ runId: run.id, action: "approve" });
                  await refresh(true);
                },
              );
            },
            busy,
          ),
        );
      }
      if (
        run.status === "awaitingApproval" ||
        run.status === "running" ||
        run.status === "needsInput"
      ) {
        actions.append(
          createButton(
            isZh ? "退回重做" : "Reject & rework",
            "settings-wf__btn",
            () => {
              rejectRunId = rejectRunId === run.id ? null : run.id;
              rejectFeedback = "";
              render();
            },
            busy,
          ),
          createButton(
            isZh ? "取消" : "Cancel",
            "settings-wf__btn is-danger",
            () => {
              void runAction(isZh ? "已取消工作流" : "Workflow cancelled", async () => {
                await actionWorkflowRun({ runId: run.id, action: "cancel" });
                await refresh(true);
              });
            },
            busy,
          ),
        );
      }
      if (run.status === "failed" || run.status === "cancelled") {
        actions.append(
          createButton(
            isZh ? "重试当前阶段" : "Retry stage",
            "settings-wf__btn is-primary",
            () => {
              void runAction(isZh ? "已重新启动当前阶段" : "Retrying stage", async () => {
                await actionWorkflowRun({ runId: run.id, action: "retry" });
                await refresh(true);
              });
            },
            busy,
          ),
        );
      }
    }
    head.append(titleBox, actions);

    // Visual node pipeline
    const pipeline = doc.createElement("div");
    pipeline.className = "settings-wf__pipeline";
    run.stages.forEach((stage, index) => {
      if (index > 0) {
        const connector = doc.createElement("div");
        connector.className = "settings-wf__connector";
        if (run.stages[index - 1]?.status === "completed") connector.classList.add("is-lit");
        connector.textContent = "→";
        pipeline.append(connector);
      }
      pipeline.append(renderStageNode(run, stage, index));
    });

    card.append(head, pipeline);

    const activeStage = run.stages[run.currentStageIndex];
    const detailBits: string[] = [];
    if (run.error) detailBits.push(`${isZh ? "错误" : "Error"}: ${run.error}`);
    else if (activeStage?.fallbackReason)
      detailBits.push(
        `${isZh ? "备用切换原因" : "Fallback reason"}: ${activeStage.fallbackReason}`,
      );
    if (activeStage?.verdictReason)
      detailBits.push(`${isZh ? "判定说明" : "Verdict"}: ${activeStage.verdictReason}`);
    if (activeStage?.changesSummary)
      detailBits.push(`${isZh ? "工作区变更" : "Changes"}: ${activeStage.changesSummary}`);
    if (detailBits.length > 0) {
      const detail = doc.createElement("div");
      detail.className = "settings-wf__run-detail";
      detail.textContent = detailBits.join(" · ");
      card.append(detail);
    }

    if (rejectRunId === run.id && actionWorkflowRun) {
      const rejectBox = doc.createElement("div");
      rejectBox.className = "settings-wf__inline-form";
      const input = doc.createElement("input");
      input.type = "text";
      input.className = "settings-wf__input";
      input.placeholder = isZh
        ? "输入打回原因或修改意见（将自动回传给实施阶段）"
        : "Feedback for rework (passed to target stage)";
      input.value = rejectFeedback;
      input.addEventListener("input", () => {
        rejectFeedback = input.value;
      });
      const confirmBtn = createButton(
        isZh ? "确认退回重做" : "Confirm rework",
        "settings-wf__btn is-primary",
        () => {
          const feedbackText = rejectFeedback.trim();
          rejectRunId = null;
          void runAction(isZh ? "已退回目标阶段重做" : "Sent back for rework", async () => {
            await actionWorkflowRun({
              runId: run.id,
              action: "reject",
              ...(feedbackText ? { feedback: feedbackText } : {}),
            });
            await refresh(true);
          });
        },
        busy,
      );
      rejectBox.append(input, confirmBtn);
      card.append(rejectBox);
    }

    return card;
  };

  const renderTemplateEditor = (draft: EditableTemplate): HTMLElement => {
    const editor = doc.createElement("div");
    editor.className = "settings-wf__editor";

    const editorTitle = doc.createElement("div");
    editorTitle.className = "settings-wf__editor-title";
    editorTitle.textContent = draft.id
      ? isZh
        ? "编辑串行工作流模板"
        : "Edit workflow template"
      : isZh
        ? "新建串行工作流模板"
        : "New workflow template";
    editor.append(editorTitle);

    const basicRow = doc.createElement("div");
    basicRow.className = "settings-wf__field-grid";

    const nameInput = doc.createElement("input");
    nameInput.type = "text";
    nameInput.className = "settings-wf__input";
    nameInput.placeholder = isZh ? "工作流名称（如：规划→实施→测试→验收）" : "Workflow name";
    nameInput.value = draft.name;
    nameInput.addEventListener("input", () => {
      draft.name = nameInput.value;
    });

    const descInput = doc.createElement("input");
    descInput.type = "text";
    descInput.className = "settings-wf__input";
    descInput.placeholder = isZh ? "简短说明（可选）" : "Short description (optional)";
    descInput.value = draft.description;
    descInput.addEventListener("input", () => {
      draft.description = descInput.value;
    });

    basicRow.append(nameInput, descInput);
    editor.append(basicRow);

    const choices = harnessChoices();
    const stagesWrap = doc.createElement("div");
    stagesWrap.className = "settings-wf__stage-list";

    draft.stages.forEach((stage, index) => {
      const box = doc.createElement("div");
      box.className = "settings-wf__stage-editor";

      const stageHead = doc.createElement("div");
      stageHead.className = "settings-wf__stage-editor-head";
      const badge = doc.createElement("span");
      badge.className = "settings-wf__stage-index";
      badge.textContent = isZh ? `阶段 ${index + 1}` : `Stage ${index + 1}`;

      const nameField = doc.createElement("input");
      nameField.type = "text";
      nameField.className = "settings-wf__input settings-wf__input--sm";
      nameField.placeholder = isZh ? "阶段名（如：实施）" : "Stage name";
      nameField.value = stage.name;
      nameField.addEventListener("input", () => {
        stage.name = nameField.value;
      });

      const idField = doc.createElement("input");
      idField.type = "text";
      idField.className = "settings-wf__input settings-wf__input--xs";
      idField.placeholder = "id";
      idField.value = stage.id;
      idField.addEventListener("input", () => {
        stage.id = idField.value;
      });

      const stageControls = doc.createElement("div");
      stageControls.className = "settings-wf__stage-controls";
      if (index > 0) {
        stageControls.append(
          createButton("↑", "settings-wf__btn-xs", () => {
            const prev = draft.stages[index - 1];
            if (!prev) return;
            draft.stages[index - 1] = stage;
            draft.stages[index] = prev;
            render();
          }),
        );
      }
      if (index < draft.stages.length - 1) {
        stageControls.append(
          createButton("↓", "settings-wf__btn-xs", () => {
            const next = draft.stages[index + 1];
            if (!next) return;
            draft.stages[index + 1] = stage;
            draft.stages[index] = next;
            render();
          }),
        );
      }
      if (draft.stages.length > 1) {
        stageControls.append(
          createButton(isZh ? "删" : "×", "settings-wf__btn-xs is-danger", () => {
            draft.stages.splice(index, 1);
            render();
          }),
        );
      }
      stageHead.append(badge, nameField, idField, stageControls);

      // Primary Agent + Backup Agent + Policy
      const agentGrid = doc.createElement("div");
      agentGrid.className = "settings-wf__stage-row";

      const primaryWrap = doc.createElement("label");
      primaryWrap.className = "settings-wf__label";
      primaryWrap.textContent = isZh ? "主 Agent" : "Primary Agent";
      const primarySelect = doc.createElement("select");
      primarySelect.className = "settings-delegation__select";
      for (const opt of choices) {
        const option = doc.createElement("option");
        option.value = opt.id;
        option.textContent = `${opt.label} (${opt.id})`;
        primarySelect.append(option);
      }
      primarySelect.value = stage.harnessId;
      primarySelect.addEventListener("change", () => {
        stage.harnessId = primarySelect.value;
      });
      primaryWrap.append(primarySelect);

      const fallbackWrap = doc.createElement("label");
      fallbackWrap.className = "settings-wf__label";
      fallbackWrap.textContent = isZh
        ? "备用 Agent（额度不足自动切换）"
        : "Fallback Agent (on quota/error)";
      const fallbackSelect = doc.createElement("select");
      fallbackSelect.className = "settings-delegation__select";
      const noneOpt = doc.createElement("option");
      noneOpt.value = "";
      noneOpt.textContent = isZh ? "无备用" : "None";
      fallbackSelect.append(noneOpt);
      for (const opt of choices) {
        const option = doc.createElement("option");
        option.value = opt.id;
        option.textContent = `${opt.label} (${opt.id})`;
        fallbackSelect.append(option);
      }
      fallbackSelect.value = stage.fallbacks[0] ?? "";
      fallbackSelect.addEventListener("change", () => {
        stage.fallbacks = fallbackSelect.value ? [fallbackSelect.value] : [];
      });
      fallbackWrap.append(fallbackSelect);

      const policyWrap = doc.createElement("label");
      policyWrap.className = "settings-wf__label";
      policyWrap.textContent = isZh ? "切换条件" : "Fallback trigger";
      const policySelect = doc.createElement("select");
      policySelect.className = "settings-delegation__select";
      const quotaOpt = doc.createElement("option");
      quotaOpt.value = "quota_or_unavailable";
      quotaOpt.textContent = isZh ? "额度/限流/不可用" : "Quota / unavailable";
      const anyOpt = doc.createElement("option");
      anyOpt.value = "any_error";
      anyOpt.textContent = isZh ? "任意失败" : "Any failure";
      policySelect.append(quotaOpt, anyOpt);
      policySelect.value = stage.fallbackOn;
      policySelect.addEventListener("change", () => {
        stage.fallbackOn = policySelect.value as WorkflowFallbackPolicy;
      });
      policyWrap.append(policySelect);

      agentGrid.append(primaryWrap, fallbackWrap, policyWrap);

      // Gate + Rework row
      const rulesRow = doc.createElement("div");
      rulesRow.className = "settings-wf__stage-row";

      const gateLabel = doc.createElement("label");
      gateLabel.className = "settings-wf__check";
      const gateCheck = doc.createElement("input");
      gateCheck.type = "checkbox";
      gateCheck.checked = stage.gate === "manual";
      gateCheck.addEventListener("change", () => {
        stage.gate = gateCheck.checked ? "manual" : "auto";
      });
      gateLabel.append(
        gateCheck,
        doc.createTextNode(isZh ? " 完成后暂停等我确认再进下一阶段" : " Pause for manual approval"),
      );

      const reworkWrap = doc.createElement("label");
      reworkWrap.className = "settings-wf__label";
      reworkWrap.textContent = isZh ? "不通过时自动打回至" : "On REJECT rework to";
      const reworkSelect = doc.createElement("select");
      reworkSelect.className = "settings-delegation__select";
      const noRework = doc.createElement("option");
      noRework.value = "";
      noRework.textContent = isZh ? "不自动打回" : "No auto-rework";
      reworkSelect.append(noRework);
      for (let prevIdx = 0; prevIdx < index; prevIdx += 1) {
        const prev = draft.stages[prevIdx];
        if (!prev) continue;
        const opt = doc.createElement("option");
        opt.value = prev.id;
        opt.textContent = `${prevIdx + 1}. ${prev.name} (${prev.id})`;
        reworkSelect.append(opt);
      }
      reworkSelect.value = stage.reworkTargetStageId;
      reworkSelect.disabled = index === 0;
      reworkSelect.addEventListener("change", () => {
        stage.reworkTargetStageId = reworkSelect.value;
        if (reworkSelect.value && stage.maxReworkRounds === 0) stage.maxReworkRounds = 2;
        if (!reworkSelect.value) stage.maxReworkRounds = 0;
        render();
      });
      reworkWrap.append(reworkSelect);

      const roundsWrap = doc.createElement("label");
      roundsWrap.className = "settings-wf__label";
      roundsWrap.textContent = isZh ? "最多返工轮数" : "Max rework rounds";
      const roundsSelect = doc.createElement("select");
      roundsSelect.className = "settings-delegation__select";
      for (const n of [0, 1, 2, 3, 4, 5]) {
        const opt = doc.createElement("option");
        opt.value = String(n);
        opt.textContent = String(n);
        roundsSelect.append(opt);
      }
      roundsSelect.value = String(stage.maxReworkRounds);
      roundsSelect.disabled = !stage.reworkTargetStageId;
      roundsSelect.addEventListener("change", () => {
        stage.maxReworkRounds = Number(roundsSelect.value);
      });
      roundsWrap.append(roundsSelect);

      rulesRow.append(gateLabel, reworkWrap, roundsWrap);

      const promptInput = doc.createElement("textarea");
      promptInput.className = "settings-wf__textarea";
      promptInput.rows = 2;
      promptInput.placeholder = isZh
        ? "本阶段角色指令（例如：只读规划不改代码 / 按规划实施 / 编写并运行测试）"
        : "Stage role instructions";
      promptInput.value = stage.rolePrompt;
      promptInput.addEventListener("input", () => {
        stage.rolePrompt = promptInput.value;
      });

      box.append(stageHead, agentGrid, rulesRow, promptInput);
      stagesWrap.append(box);
    });

    const addStageBtn = createButton(
      isZh ? "+ 添加阶段" : "+ Add stage",
      "settings-wf__btn",
      () => {
        const nextNum = draft.stages.length + 1;
        draft.stages.push({
          id: `stage-${nextNum}`,
          name: isZh ? `阶段 ${nextNum}` : `Stage ${nextNum}`,
          rolePrompt: "",
          harnessId: choices[0]?.id ?? "codex",
          fallbacks: [],
          fallbackOn: "quota_or_unavailable",
          gate: "auto",
          reworkTargetStageId: "",
          maxReworkRounds: 0,
        });
        render();
      },
    );

    const footer = doc.createElement("div");
    footer.className = "settings-wf__editor-footer";
    const client = getClient();
    footer.append(
      addStageBtn,
      createButton(
        isZh ? "取消" : "Cancel",
        "settings-wf__btn",
        () => {
          editing = null;
          render();
        },
        busy,
      ),
      createButton(
        isZh ? "保存工作流" : "Save workflow",
        "settings-wf__btn is-primary",
        () => {
          const saveWorkflowTemplate = client?.saveWorkflowTemplate?.bind(client);
          if (!saveWorkflowTemplate) return;
          void runAction(isZh ? "已保存工作流模板" : "Workflow template saved", async () => {
            snapshot = await saveWorkflowTemplate(toDraft(draft));
            editing = null;
          });
        },
        busy,
      ),
    );

    editor.append(stagesWrap, footer);
    return editor;
  };

  const render = (): void => {
    const children: HTMLElement[] = [];

    // 1. Live Workflow Monitor
    const monitorHead = doc.createElement("div");
    monitorHead.className = "settings-delegation__section-head";
    const activeCount = snapshot.runs.filter(isRunActive).length;
    const monitorTitle = doc.createElement("h2");
    monitorTitle.textContent = isZh
      ? `串行工作流运行监控${activeCount > 0 ? `（${activeCount} 个进行中）` : ""}`
      : `Workflow Monitor${activeCount > 0 ? ` (${activeCount} active)` : ""}`;
    const monitorControls = doc.createElement("div");
    monitorControls.className = "settings-wf__head-actions";
    monitorControls.append(
      createButton(isZh ? "刷新" : "Refresh", "settings-wf__btn", () => void refresh(false), busy),
    );
    monitorHead.append(monitorTitle, monitorControls);
    children.push(monitorHead);

    if (!canUseWorkflows()) {
      const notice = doc.createElement("div");
      notice.className = "settings-delegation__notice";
      notice.textContent = isZh
        ? "当前 Host 暂不支持串行工作流。"
        : "Sequential workflows are unavailable on this Host.";
      children.push(notice);
      root.replaceChildren(...children);
      return;
    }

    if (loadError) {
      const err = doc.createElement("div");
      err.className = "settings-delegation__notice is-error";
      err.textContent = loadError;
      children.push(err);
    }

    if (actionFeedback) {
      const fb = doc.createElement("div");
      fb.className = `settings-delegation__notice${actionFeedback.isError ? " is-error" : ""}`;
      fb.textContent = actionFeedback.text;
      children.push(fb);
    }

    if (snapshot.runs.length === 0) {
      const empty = doc.createElement("div");
      empty.className = "settings-wf__empty";
      empty.textContent = isZh
        ? "暂无正在运行或历史工作流。在对话输入框输入 # 选择工作流模板，或在下方点击「立即运行」启动。"
        : "No active or recent workflow runs yet. Type # in any chat composer to launch a template, or click Run below.";
      children.push(empty);
    } else {
      const runsList = doc.createElement("div");
      runsList.className = "settings-wf__runs-list";
      for (const run of snapshot.runs.slice(0, 12)) {
        runsList.append(renderRunCard(run));
      }
      children.push(runsList);
    }

    // 2. Saved Workflow Templates
    const templatesHead = doc.createElement("div");
    templatesHead.className = "settings-delegation__section-head settings-wf__templates-head";
    const templatesTitle = doc.createElement("h2");
    templatesTitle.textContent = isZh ? "串行工作流模板" : "Workflow templates";
    const templateActions = doc.createElement("div");
    templateActions.className = "settings-wf__head-actions";
    const client = getClient();
    const saveWorkflowTemplate = client?.saveWorkflowTemplate?.bind(client);
    if (saveWorkflowTemplate) {
      templateActions.append(
        createButton(
          isZh ? "导入经典模板（规划→实施→测试→验收）" : "Import Plan→Impl→Test→Accept",
          "settings-wf__btn",
          () => {
            const preset = defaultPlanImplementTestAcceptDraft(isZh ? "zh-CN" : "en");
            void runAction(
              isZh ? "已导入经典四阶段工作流模板" : "Imported preset template",
              async () => {
                snapshot = await saveWorkflowTemplate(preset);
              },
            );
          },
          busy,
        ),
        createButton(
          isZh ? "+ 新建模板" : "+ New template",
          "settings-wf__btn is-primary",
          () => {
            editing = toEditable(defaultPlanImplementTestAcceptDraft(isZh ? "zh-CN" : "en"));
            delete editing.id;
            editing.name = isZh ? "自定义串行工作流" : "Custom workflow";
            render();
          },
          busy,
        ),
      );
    }
    templatesHead.append(templatesTitle, templateActions);
    children.push(templatesHead);

    if (editing) {
      children.push(renderTemplateEditor(editing));
    }

    if (snapshot.templates.length === 0 && !editing) {
      const emptyTpl = doc.createElement("div");
      emptyTpl.className = "settings-wf__empty";
      emptyTpl.textContent = isZh
        ? "还没有保存的工作流模板。点击右上角「导入经典模板」即可创建 Codex 规划 → Cursor 实施（备选 WorkBuddy）→ WorkBuddy 测试（失败自动返工）→ Antigravity(Gemini) 验收流水线，并在对话中输入 # 直接调用。"
        : "No workflow templates yet. Click Import Preset above to create the Plan → Implement → Test → Accept pipeline, then invoke it with # in chat.";
      children.push(emptyTpl);
    } else if (snapshot.templates.length > 0) {
      const list = doc.createElement("div");
      list.className = "settings-wf__template-list";
      for (const template of snapshot.templates) {
        const card = doc.createElement("div");
        card.className = "settings-wf__template-card";
        card.dataset.workflowTemplateId = template.id;

        const top = doc.createElement("div");
        top.className = "settings-wf__template-top";
        const info = doc.createElement("div");
        const name = doc.createElement("div");
        name.className = "settings-wf__template-name";
        name.textContent = template.name;
        const slug = doc.createElement("code");
        slug.className = "settings-wf__template-id";
        slug.textContent = `#${template.id}`;
        name.append(" ", slug);
        info.append(name);
        if (template.description) {
          const desc = doc.createElement("div");
          desc.className = "settings-wf__template-desc";
          desc.textContent = template.description;
          info.append(desc);
        }

        const btns = doc.createElement("div");
        btns.className = "settings-wf__run-actions";
        if (client?.startWorkflowRun) {
          btns.append(
            createButton(
              isZh ? "立即运行" : "Run",
              "settings-wf__btn is-primary",
              () => {
                quickRunTemplateId = quickRunTemplateId === template.id ? null : template.id;
                quickRunFromStage = "1";
                render();
              },
              busy,
            ),
          );
        }
        if (client?.saveWorkflowTemplate) {
          btns.append(
            createButton(
              isZh ? "编辑" : "Edit",
              "settings-wf__btn",
              () => {
                editing = toEditable(template);
                render();
              },
              busy,
            ),
          );
        }
        const deleteWorkflowTemplate = client?.deleteWorkflowTemplate?.bind(client);
        if (deleteWorkflowTemplate) {
          btns.append(
            createButton(
              isZh ? "删除" : "Delete",
              "settings-wf__btn is-danger",
              () => {
                void runAction(isZh ? "已删除模板" : "Template deleted", async () => {
                  snapshot = await deleteWorkflowTemplate(template.id);
                });
              },
              busy,
            ),
          );
        }
        top.append(info, btns);

        const chain = doc.createElement("div");
        chain.className = "settings-wf__template-chain";
        template.stages.forEach((stage, idx) => {
          if (idx > 0) {
            const arrow = doc.createElement("span");
            arrow.className = "settings-wf__chain-arrow";
            arrow.textContent = "→";
            chain.append(arrow);
          }
          const chip = doc.createElement("span");
          chip.className = "settings-wf__stage-chip";
          const fbText =
            stage.fallbacks.length > 0
              ? isZh
                ? ` · 备:${stage.fallbacks.map((fb) => labelForHarness(fb.harnessId)).join("/")}`
                : ` · fb:${stage.fallbacks.map((fb) => labelForHarness(fb.harnessId)).join("/")}`
              : "";
          const gateText = stage.gate === "manual" ? (isZh ? " · 确认" : " · gate") : "";
          const rwText =
            stage.reworkTargetStageId && stage.maxReworkRounds > 0
              ? isZh
                ? ` · 打回→${stage.reworkTargetStageId}`
                : ` · rework→${stage.reworkTargetStageId}`
              : "";
          chip.textContent = `${idx + 1}. ${stage.name} (${labelForHarness(stage.target.harnessId)}${fbText}${gateText}${rwText})`;
          chain.append(chip);
        });

        card.append(top, chain);

        const startWorkflowRun = client?.startWorkflowRun?.bind(client);
        if (quickRunTemplateId === template.id && startWorkflowRun) {
          const runForm = doc.createElement("div");
          runForm.className = "settings-wf__quick-run";

          const taskArea = doc.createElement("textarea");
          taskArea.className = "settings-wf__textarea";
          taskArea.rows = 3;
          taskArea.placeholder = isZh
            ? "输入本次需求描述（Host 将按阶段顺序逐棒执行）"
            : "Describe the task for this workflow";
          taskArea.value = quickRunTask;
          taskArea.addEventListener("input", () => {
            quickRunTask = taskArea.value;
          });

          const metaRow = doc.createElement("div");
          metaRow.className = "settings-wf__stage-row";

          const cwdInput = doc.createElement("input");
          cwdInput.type = "text";
          cwdInput.className = "settings-wf__input";
          cwdInput.placeholder = isZh
            ? "项目工作目录（可选，默认 Host 目录）"
            : "Workspace directory (optional)";
          cwdInput.value = quickRunCwd;
          cwdInput.addEventListener("input", () => {
            quickRunCwd = cwdInput.value;
          });

          const fromSelect = doc.createElement("select");
          fromSelect.className = "settings-delegation__select";
          template.stages.forEach((stage, idx) => {
            const opt = doc.createElement("option");
            opt.value = String(idx + 1);
            opt.textContent = isZh
              ? `从阶段 ${idx + 1} 开始：${stage.name}`
              : `Start at stage ${idx + 1}: ${stage.name}`;
            fromSelect.append(opt);
          });
          fromSelect.value = quickRunFromStage;
          fromSelect.addEventListener("change", () => {
            quickRunFromStage = fromSelect.value;
          });

          const startBtn = createButton(
            isZh ? "启动串行工作流" : "Start workflow",
            "settings-wf__btn is-primary",
            () => {
              const trimmedTask = quickRunTask.trim();
              if (!trimmedTask) {
                actionFeedback = {
                  text: isZh ? "请先填写任务描述" : "Task description is required",
                  isError: true,
                };
                render();
                return;
              }
              const cwdVal = quickRunCwd.trim();
              const fromNum = Number(quickRunFromStage) || 1;
              quickRunTemplateId = null;
              quickRunTask = "";
              void runAction(
                isZh ? "串行工作流已启动，正在执行首阶段" : "Workflow started",
                async () => {
                  await startWorkflowRun({
                    templateId: template.id,
                    task: trimmedTask,
                    ...(cwdVal ? { cwd: cwdVal } : {}),
                    ...(fromNum > 1 ? { fromStage: fromNum } : {}),
                  });
                  await refresh(true);
                },
              );
            },
            busy,
          );

          metaRow.append(cwdInput, fromSelect, startBtn);
          runForm.append(taskArea, metaRow);
          card.append(runForm);
        }

        list.append(card);
      }
      children.push(list);
    }

    root.replaceChildren(...children);
  };

  render();
  void refresh(true);

  return {
    root,
    refreshAgents: () => {
      if (!disposed && isActive()) render();
    },
    dispose: () => {
      disposed = true;
      if (pollTimer !== null) {
        ownerWindow?.clearTimeout?.(pollTimer);
        pollTimer = null;
      }
    },
  };
}
