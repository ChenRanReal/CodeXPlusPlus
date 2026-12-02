import type { ModelSourceLoginResult, ModelSourceStatus } from "@codexhost/shared-contracts";

import type { RendererSettingsPageDefinition, RendererSettingsPageMountContext } from "./core.js";
import { createRendererSettingsIcon } from "./icons.js";
import type { RendererSettingsMessages } from "./localization.js";
import { createPreferenceGroup } from "./preference-ui.js";

export interface RendererModelSourcesClient {
  getModelSources(): Promise<ModelSourceStatus>;
  startModelSourceLogin(): Promise<ModelSourceLoginResult>;
  cancelModelSourceLogin(): Promise<{ ok: true }>;
  logoutModelSource(): Promise<{ ok: true }>;
  refreshModelSources(): Promise<ModelSourceStatus>;
}

export function createModelSourcesSettingsPage(
  messages: RendererSettingsMessages,
  getClient: () => Partial<RendererModelSourcesClient> | null,
): RendererSettingsPageDefinition {
  const zh = messages.locale === "zh-CN";
  const copy = zh
    ? {
        description:
          "把 Trae CN 个人账号的模型反代到本机。下面是反代地址和 API Key。连接页把 Claude Code 切到这个反代时，会改它的配置文件；默认仍是官方模型。",
        unavailable: "当前 Host 还不能管理模型来源。",
        signedOut: "还没有登录。",
        pending: "正在等待浏览器里的 Trae CN 登录。",
        login: "登录 Trae CN",
        cancel: "取消",
        logout: "退出",
        refresh: "刷新模型",
        address: "反代地址",
        key: "API Key",
        models: "可用模型",
        noModels: "还没有读到模型。",
        copy: "复制",
        copied: "已复制",
        enterprise: "只支持个人账号。",
      }
    : {
        description:
          "Expose models from a personal Trae CN account on this computer. The address and API key below are for that local proxy. The Connections page writes that proxy into Claude Code's settings file; official models stay the default.",
        unavailable: "This Host cannot manage model sources yet.",
        signedOut: "Not signed in.",
        pending: "Waiting for Trae CN sign-in in the browser.",
        login: "Sign in to Trae CN",
        cancel: "Cancel",
        logout: "Sign out",
        refresh: "Refresh models",
        address: "Proxy address",
        key: "API key",
        models: "Models",
        noModels: "No models yet.",
        copy: "Copy",
        copied: "Copied",
        enterprise: "Personal accounts only.",
      };
  return Object.freeze({
    id: "model-sources",
    label: messages.pageLabels["model-sources"],
    icon: "gateway",
    mount(context: RendererSettingsPageMountContext) {
      const document = context.content.ownerDocument;
      const heading = document.createElement("div");
      heading.className = "settings-section-label";
      heading.textContent = messages.pageLabels["model-sources"];
      const description = document.createElement("p");
      description.className = "settings-page-description";
      description.textContent = copy.description;
      const note = document.createElement("p");
      note.className = "settings-page-description";
      note.textContent = copy.enterprise;
      const { group, card } = createPreferenceGroup(document, "Trae CN");
      const body = document.createElement("div");
      body.className = "flex flex-col gap-3 px-4 py-4";
      card.append(body);
      context.content.append(heading, description, note, group);
      const client = modelSourcesClient(getClient());
      if (!client) {
        body.textContent = copy.unavailable;
        return;
      }
      let timer: ReturnType<typeof setInterval> | undefined;
      const stop = (): void => {
        if (timer) clearInterval(timer);
        timer = undefined;
      };
      const render = (status: ModelSourceStatus | undefined, failure?: string): void => {
        body.replaceChildren();
        const provider = status?.providers[0];
        const line = document.createElement("p");
        line.className = "m-0 text-[13px] leading-5 text-settings-text";
        line.textContent = failure
          ? failure
          : provider?.error
            ? provider.error
            : provider?.login === "pending"
              ? copy.pending
              : provider?.signedIn
                ? (provider.accountLabel ?? "Trae CN")
                : copy.signedOut;
        body.append(line);
        if (provider?.baseUrl && provider.apiKey) {
          body.append(field(document, copy.address, provider.baseUrl, copy));
          body.append(field(document, copy.key, provider.apiKey, copy));
          const models = document.createElement("div");
          const title = document.createElement("strong");
          title.className = "text-[13px] text-settings-text";
          title.textContent = copy.models;
          const list = document.createElement("ul");
          list.className = "m-0 mt-1 list-disc pl-5 text-[13px] leading-5 text-settings-text";
          if (provider.models.length === 0) {
            const item = document.createElement("li");
            item.textContent = copy.noModels;
            list.append(item);
          } else {
            for (const model of provider.models) {
              const item = document.createElement("li");
              item.textContent = model.name === model.id ? model.id : `${model.name} · ${model.id}`;
              list.append(item);
            }
          }
          models.append(title, list);
          body.append(models);
        }
        const actions = document.createElement("div");
        actions.className = "flex flex-wrap gap-2";
        if (provider?.signedIn) {
          actions.append(
            button(document, copy.refresh, () => {
              void run(() => client.refreshModelSources());
            }),
            button(document, copy.logout, () => {
              void run(async () => {
                await client.logoutModelSource();
                return client.getModelSources();
              });
            }),
          );
        } else if (provider?.login === "pending") {
          actions.append(
            button(document, copy.cancel, () => {
              void run(async () => {
                await client.cancelModelSourceLogin();
                return client.getModelSources();
              });
            }),
          );
        } else {
          actions.append(
            button(document, copy.login, () => {
              void run(async () => {
                await client.startModelSourceLogin();
                return client.getModelSources();
              });
            }),
          );
        }
        body.append(actions);
        if (provider?.login === "pending" && !timer) {
          timer = setInterval(() => {
            void run(() => client.getModelSources());
          }, 1000);
        }
        if (provider?.login !== "pending") stop();
      };
      const run = (operation: () => Promise<ModelSourceStatus>): void => {
        void context.runLatest(operation, {
          success(status) {
            if (!context.signal.aborted) render(status);
          },
          failure(error) {
            if (!context.signal.aborted) {
              render(undefined, error instanceof Error ? error.message : copy.unavailable);
            }
          },
        });
      };
      render(undefined, zh ? "正在读取…" : "Loading…");
      run(() => client.getModelSources());
      return stop;
    },
  });
}

function modelSourcesClient(
  client: Partial<RendererModelSourcesClient> | null,
): RendererModelSourcesClient | null {
  if (
    !client?.getModelSources ||
    !client.startModelSourceLogin ||
    !client.cancelModelSourceLogin ||
    !client.logoutModelSource ||
    !client.refreshModelSources
  ) {
    return null;
  }
  return {
    getModelSources: () => client.getModelSources!(),
    startModelSourceLogin: () => client.startModelSourceLogin!(),
    cancelModelSourceLogin: () => client.cancelModelSourceLogin!(),
    logoutModelSource: () => client.logoutModelSource!(),
    refreshModelSources: () => client.refreshModelSources!(),
  };
}

function field(
  document: Document,
  label: string,
  value: string,
  copy: { copy: string; copied: string },
): HTMLElement {
  const row = document.createElement("div");
  row.className = "flex flex-col gap-1";
  const title = document.createElement("span");
  title.className = "text-[12px] text-settings-muted";
  title.textContent = label;
  const line = document.createElement("div");
  line.className = "flex items-center gap-2";
  const text = document.createElement("code");
  text.className = "min-w-0 flex-1 truncate text-[12px] text-settings-text";
  text.textContent = value;
  const action = button(document, copy.copy, () => {
    const clipboard = document.defaultView?.navigator.clipboard;
    if (!clipboard) return;
    void clipboard.writeText(value).then(() => {
      action.textContent = copy.copied;
      setTimeout(() => {
        action.textContent = copy.copy;
      }, 1200);
    });
  });
  line.append(text, action);
  row.append(title, line);
  return row;
}

function button(document: Document, label: string, onClick: () => void): HTMLButtonElement {
  const control = document.createElement("button");
  control.type = "button";
  control.className = "settings-command-button";
  control.append(createRendererSettingsIcon("refresh", 14), label);
  control.addEventListener("click", onClick);
  return control;
}
