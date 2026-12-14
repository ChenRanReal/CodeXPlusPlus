import type { HarnessAccountDirectoryListResult } from "@codexplus/shared-contracts";

import {
  readAccountAutoSwitchConfig,
  writeAccountAutoSwitchConfig,
  type AccountAutoSwitchConfig,
  type AccountAutoSwitchRule,
} from "./account-auto-switch.js";
import type { RendererSettingsLocale } from "./localization.js";

export interface AutoSwitchAgentOption {
  readonly id: string;
  readonly name: string;
}

export interface AutoSwitchCardContext {
  readonly agents: readonly AutoSwitchAgentOption[];
  readonly directoryGroups: readonly HarnessAccountDirectoryListResult["groups"][number][];
}

export interface MountedAccountAutoSwitchCard {
  readonly root: HTMLElement;
  update(context: AutoSwitchCardContext): void;
}

interface AutoSwitchCopy {
  readonly title: string;
  readonly description: string;
  readonly sameHarnessFirst: string;
  readonly rulesTitle: string;
  readonly rulesEmpty: string;
  readonly addRule: string;
  readonly whenPrefix: string;
  readonly exhaustedArrow: string;
  readonly autoAccount: string;
  readonly removeRule: string;
}

const CHINESE_COPY: AutoSwitchCopy = Object.freeze({
  title: "额度用完时自动切换",
  description:
    "撞上额度上限时自动切到同智能体的下一个可用账号，或按规则切到指定备用智能体与账号；所有账号都用完时，等待最早的那次重置。",
  sameHarnessFirst: "优先在同智能体内自动切换到下一个有额度的账号",
  rulesTitle: "跨智能体 / 指定账号切换规则",
  rulesEmpty: "暂未配置规则。例如：当 Codex 额度用完时 → 切换到 Antigravity CLI 的指定账号。",
  addRule: "添加切换规则",
  whenPrefix: "当",
  exhaustedArrow: "没额度时 → 切到",
  autoAccount: "自动选择有额度账号",
  removeRule: "删除",
});

const ENGLISH_COPY: AutoSwitchCopy = Object.freeze({
  title: "Auto-switch when quota runs out",
  description:
    "When a session hits its quota limit, switch automatically to another available account in the same Harness or to a fallback Agent and account. If all accounts are exhausted, wait for the earliest reset.",
  sameHarnessFirst: "Prefer rotating to another available account in the same Harness first",
  rulesTitle: "Cross-agent & target account rules",
  rulesEmpty:
    "No custom rules yet. For example: when Codex runs out of quota → switch to a specific Antigravity CLI account.",
  addRule: "Add rule",
  whenPrefix: "When",
  exhaustedArrow: "runs out → switch to",
  autoAccount: "Auto-pick available account",
  removeRule: "Remove",
});

function copyFor(locale: RendererSettingsLocale): AutoSwitchCopy {
  return locale === "zh-CN" ? CHINESE_COPY : ENGLISH_COPY;
}

function nextRuleId(): string {
  return `rule-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function mountAccountAutoSwitchCard(
  ownerDocument: Document,
  locale: RendererSettingsLocale,
  storage?: Storage | null,
): MountedAccountAutoSwitchCard {
  const copy = copyFor(locale);
  const ownerWindow = ownerDocument.defaultView ?? undefined;
  const resolvedStorage =
    storage !== undefined
      ? storage
      : (() => {
          try {
            return ownerWindow?.localStorage ?? null;
          } catch {
            return null;
          }
        })();

  let config: AccountAutoSwitchConfig = readAccountAutoSwitchConfig(resolvedStorage);
  let context: AutoSwitchCardContext = {
    agents: [{ id: "codex", name: "Codex" }],
    directoryGroups: [],
  };

  const root = ownerDocument.createElement("section");
  root.className = "settings-auto-switch-card";
  root.setAttribute("aria-label", copy.title);

  const save = (next: AccountAutoSwitchConfig): void => {
    config = next;
    writeAccountAutoSwitchConfig(next, resolvedStorage, ownerWindow);
    render();
  };

  const agentOptions = (): AutoSwitchAgentOption[] => {
    const map = new Map<string, AutoSwitchAgentOption>();
    map.set("codex", { id: "codex", name: "Codex" });
    for (const agent of context.agents) {
      if (!map.has(agent.id)) map.set(agent.id, agent);
    }
    for (const group of context.directoryGroups) {
      if (!map.has(group.harnessId)) {
        map.set(group.harnessId, { id: group.harnessId, name: group.harnessName });
      }
    }
    for (const rule of config.rules) {
      if (!map.has(rule.sourceAgent)) {
        map.set(rule.sourceAgent, { id: rule.sourceAgent, name: rule.sourceAgent });
      }
      if (!map.has(rule.targetAgent)) {
        map.set(rule.targetAgent, { id: rule.targetAgent, name: rule.targetAgent });
      }
    }
    const entries = [...map.values()];
    const codex = entries.find((entry) => entry.id === "codex");
    const rest = entries
      .filter((entry) => entry.id !== "codex")
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
    return codex ? [codex, ...rest] : rest;
  };

  const accountsForAgent = (agentId: string) =>
    context.directoryGroups.find((group) => group.harnessId === agentId)?.accounts ?? [];

  const renderSelect = (
    optionsList: readonly { value: string; label: string }[],
    selectedValue: string,
    ariaLabel: string,
    onChange: (value: string) => void,
  ): HTMLSelectElement => {
    const select = ownerDocument.createElement("select");
    select.className = "settings-auto-switch__select";
    select.setAttribute("aria-label", ariaLabel);
    for (const item of optionsList) {
      const option = ownerDocument.createElement("option");
      option.value = item.value;
      option.textContent = item.label;
      if (item.value === selectedValue) option.selected = true;
      select.append(option);
    }
    select.value = selectedValue;
    select.addEventListener("change", () => onChange(select.value));
    return select;
  };

  const render = (): void => {
    root.replaceChildren();

    const top = ownerDocument.createElement("div");
    top.className = "settings-auto-switch__header";

    const copyBlock = ownerDocument.createElement("div");
    copyBlock.className = "settings-auto-switch__copy";
    const title = ownerDocument.createElement("strong");
    title.className = "settings-auto-switch__title";
    title.textContent = copy.title;
    const desc = ownerDocument.createElement("p");
    desc.className = "settings-auto-switch__description";
    desc.textContent = copy.description;
    copyBlock.append(title, desc);

    const toggle = ownerDocument.createElement("button");
    toggle.type = "button";
    toggle.className = config.enabled
      ? "settings-auto-switch__toggle is-on"
      : "settings-auto-switch__toggle";
    toggle.setAttribute("role", "switch");
    toggle.setAttribute("aria-checked", String(config.enabled));
    toggle.setAttribute("aria-label", copy.title);
    const thumb = ownerDocument.createElement("span");
    thumb.className = "settings-auto-switch__thumb";
    thumb.setAttribute("aria-hidden", "true");
    toggle.append(thumb);
    toggle.addEventListener("click", () => {
      save({ ...config, enabled: !config.enabled });
    });

    top.append(copyBlock, toggle);
    root.append(top);

    if (!config.enabled) return;

    const body = ownerDocument.createElement("div");
    body.className = "settings-auto-switch__body";

    const sameRow = ownerDocument.createElement("label");
    sameRow.className = "settings-auto-switch__checkbox-row";
    const sameInput = ownerDocument.createElement("input");
    sameInput.type = "checkbox";
    sameInput.checked = config.sameHarnessFirst;
    sameInput.addEventListener("change", () => {
      save({ ...config, sameHarnessFirst: sameInput.checked });
    });
    const sameText = ownerDocument.createElement("span");
    sameText.textContent = copy.sameHarnessFirst;
    sameRow.append(sameInput, sameText);
    body.append(sameRow);

    const rulesHeader = ownerDocument.createElement("div");
    rulesHeader.className = "settings-auto-switch__rules-header";
    const rulesTitle = ownerDocument.createElement("span");
    rulesTitle.className = "settings-auto-switch__rules-title";
    rulesTitle.textContent = copy.rulesTitle;

    const agents = agentOptions();
    const addBtn = ownerDocument.createElement("button");
    addBtn.type = "button";
    addBtn.className = "settings-command-button settings-command-button--secondary";
    addBtn.dataset.autoSwitchAction = "add-rule";
    addBtn.textContent = copy.addRule;
    addBtn.addEventListener("click", () => {
      const defaultSource = "codex";
      const preferredTarget =
        agents.find((agent) => agent.id === "antigravity")?.id ??
        agents.find((agent) => agent.id !== defaultSource)?.id ??
        defaultSource;
      const newRule: AccountAutoSwitchRule = {
        id: nextRuleId(),
        sourceAgent: defaultSource,
        targetAgent: preferredTarget,
      };
      save({ ...config, rules: [...config.rules, newRule] });
    });
    rulesHeader.append(rulesTitle, addBtn);
    body.append(rulesHeader);

    if (config.rules.length === 0) {
      const empty = ownerDocument.createElement("p");
      empty.className = "settings-auto-switch__empty";
      empty.textContent = copy.rulesEmpty;
      body.append(empty);
    } else {
      const list = ownerDocument.createElement("div");
      list.className = "settings-auto-switch__rules";
      const agentSelectOptions = agents.map((agent) => ({
        value: agent.id,
        label: agent.name,
      }));

      for (const rule of config.rules) {
        const row = ownerDocument.createElement("div");
        row.className = "settings-auto-switch__rule-row";
        row.dataset.ruleId = rule.id;

        const updateRule = (patch: Partial<AccountAutoSwitchRule>): void => {
          const nextRules = config.rules.map((entry) => {
            if (entry.id !== rule.id) return entry;
            const merged = { ...entry, ...patch };
            const normalizedAccount =
              merged.targetAccountId && merged.targetAccountId !== "auto"
                ? merged.targetAccountId
                : undefined;
            return {
              id: merged.id,
              sourceAgent: merged.sourceAgent,
              targetAgent: merged.targetAgent,
              ...(normalizedAccount ? { targetAccountId: normalizedAccount } : {}),
            };
          });
          save({ ...config, rules: nextRules });
        };

        const whenSpan = ownerDocument.createElement("span");
        whenSpan.className = "settings-auto-switch__rule-label";
        whenSpan.textContent = copy.whenPrefix;

        const sourceSelect = renderSelect(
          agentSelectOptions,
          rule.sourceAgent,
          "Source agent",
          (value) => updateRule({ sourceAgent: value }),
        );

        const arrowSpan = ownerDocument.createElement("span");
        arrowSpan.className = "settings-auto-switch__rule-label";
        arrowSpan.textContent = copy.exhaustedArrow;

        const targetSelect = renderSelect(
          agentSelectOptions,
          rule.targetAgent,
          "Target agent",
          (value) => {
            const nextPatch: Partial<AccountAutoSwitchRule> = { targetAgent: value };
            if (value !== rule.targetAgent) {
              // Reset account override when target agent changes.
              const { targetAccountId: _drop, ...rest } = rule;
              const nextRules = config.rules.map((entry) =>
                entry.id === rule.id ? { ...rest, ...nextPatch } : entry,
              );
              save({ ...config, rules: nextRules });
              return;
            }
            updateRule(nextPatch);
          },
        );

        row.append(whenSpan, sourceSelect, arrowSpan, targetSelect);

        const targetAccounts = accountsForAgent(rule.targetAgent).filter(
          (account) => account.signedIn,
        );
        if (targetAccounts.length > 0) {
          const accountOptions = [
            { value: "auto", label: copy.autoAccount },
            ...targetAccounts.map((account) => ({
              value: account.id,
              label: account.label,
            })),
          ];
          const selectedAccount =
            rule.targetAccountId &&
            targetAccounts.some((account) => account.id === rule.targetAccountId)
              ? rule.targetAccountId
              : "auto";
          const accountSelect = renderSelect(
            accountOptions,
            selectedAccount,
            "Target account",
            (value) =>
              updateRule(
                value === "auto" ? { targetAccountId: "auto" } : { targetAccountId: value },
              ),
          );
          row.append(accountSelect);
        }

        const removeBtn = ownerDocument.createElement("button");
        removeBtn.type = "button";
        removeBtn.className =
          "settings-command-button settings-command-button--secondary settings-agent-accounts__remove";
        removeBtn.textContent = copy.removeRule;
        removeBtn.addEventListener("click", () => {
          save({
            ...config,
            rules: config.rules.filter((entry) => entry.id !== rule.id),
          });
        });

        row.append(removeBtn);
        list.append(row);
      }
      body.append(list);
    }

    root.append(body);
  };

  render();
  return {
    root,
    update(nextContext) {
      context = nextContext;
      render();
    },
  };
}
