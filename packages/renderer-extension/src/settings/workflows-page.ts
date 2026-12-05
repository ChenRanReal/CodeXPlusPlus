import {
  getSharedAgentGroupPreferenceStore,
  type AgentGroupPreferenceStore,
} from "../agent-group-preference.js";
import { rendererAgentLabel } from "../renderer-agent-icon.js";
import type {
  RendererConnectionDiagnostics,
  RendererConnectionSnapshot,
} from "./connections-page.js";
import type { RendererSettingsPageDefinition, RendererSettingsPageMountContext } from "./core.js";
import {
  createDelegationWorkflowsSection,
  type RendererWorkflowClient,
  type WorkflowSectionAgent,
} from "./delegation-workflows-section.js";
import type { RendererSettingsMessages } from "./localization.js";

function resolveReadyWorkflowAgents(
  snapshot: RendererConnectionSnapshot | null,
  groupPreference: AgentGroupPreferenceStore,
): WorkflowSectionAgent[] {
  const localHost =
    snapshot?.hosts.find((host) => host.hostId === "local") ?? snapshot?.hosts[0] ?? null;
  const readyExternal = (localHost?.agents ?? []).filter(
    (agent) => agent.availability === "ready" || agent.error?.code === "credentialAccessRequired",
  );
  const externalById = new Map(readyExternal.map((agent) => [agent.agent, agent]));
  const catalog = readyExternal.map((agent) => ({
    id: agent.agent,
    name: rendererAgentLabel(agent.agent, agent.plugin),
  }));

  const orderedExternal: WorkflowSectionAgent[] = [];
  const seen = new Set<string>();
  for (const entry of groupPreference.list(undefined, catalog)) {
    const snap = externalById.get(entry.agent);
    if (!snap || seen.has(snap.agent)) continue;
    seen.add(snap.agent);
    orderedExternal.push({
      id: snap.agent,
      name: rendererAgentLabel(snap.agent, snap.plugin),
      plugin: snap.plugin,
    });
  }
  for (const snap of readyExternal) {
    if (seen.has(snap.agent)) continue;
    seen.add(snap.agent);
    orderedExternal.push({
      id: snap.agent,
      name: rendererAgentLabel(snap.agent, snap.plugin),
      plugin: snap.plugin,
    });
  }

  return [{ id: "codex", name: rendererAgentLabel("codex") }, ...orderedExternal];
}

export function createWorkflowsSettingsPage(
  messages: RendererSettingsMessages,
  getDiagnostics: () => RendererConnectionDiagnostics | null = () => null,
  getClient: () => RendererWorkflowClient | null = () => null,
  openThread: ((threadId: string, signal: AbortSignal) => void | Promise<void>) | null = null,
  groupPreference: AgentGroupPreferenceStore = getSharedAgentGroupPreferenceStore(),
): RendererSettingsPageDefinition {
  const isZh = messages.locale === "zh-CN";

  return Object.freeze({
    id: "workflows",
    label: messages.pageLabels.workflows,
    icon: "routes",
    mount(context: RendererSettingsPageMountContext) {
      const doc = context.content.ownerDocument;
      const ownerWindow = doc.defaultView;

      const root = doc.createElement("div");
      root.className = "settings-delegation";

      const header = doc.createElement("header");
      header.className = "settings-delegation__head";
      const heading = doc.createElement("div");
      heading.className = "settings-section-label";
      heading.textContent = isZh ? "串行工作流" : "Sequential Workflows";
      const description = doc.createElement("p");
      description.className = "settings-page-description";
      description.textContent = isZh
        ? "按阶段顺序编排多个 Agent（如规划 → 实施 → 测试 → 验收），支持阶段人工把关、额度不足自动切换备用 Agent、不通过自动退回返工，并实时查看每个节点的运行状态；在对话输入框输入 # 即可直接调用已保存的工作流模板。"
        : "Orchestrate multiple Agents strictly in sequence (e.g. Plan → Implement → Test → Accept) with manual approval gates, automatic fallback Agents on quota exhaustion, rework loops, and live node-by-node monitoring. Type # in chat to launch saved templates.";
      header.append(heading, description);

      const diagnostics = getDiagnostics();
      let readyAgents = resolveReadyWorkflowAgents(
        diagnostics?.snapshot() ?? null,
        groupPreference,
      );
      let disposed = false;
      const isActive = (): boolean => !disposed && !context.signal.aborted;

      const section = createDelegationWorkflowsSection({
        doc,
        ownerWindow,
        locale: messages.locale,
        getClient,
        getAgents: () => readyAgents,
        openThread,
        signal: context.signal,
        isActive,
      });

      root.append(header, section.root);
      context.content.append(root);

      const refreshAgents = (): void => {
        if (!isActive()) return;
        readyAgents = resolveReadyWorkflowAgents(diagnostics?.snapshot() ?? null, groupPreference);
        section.refreshAgents();
      };

      const unsubscribeDiagnostics = diagnostics?.subscribe(refreshAgents) ?? null;
      const unsubscribeGroups = groupPreference.subscribe(refreshAgents);

      return () => {
        disposed = true;
        section.dispose();
        unsubscribeDiagnostics?.();
        unsubscribeGroups();
      };
    },
  });
}
