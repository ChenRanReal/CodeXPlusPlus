import type { HarnessModelSource, HarnessModelSourceId } from "@codexhost/shared-contracts";

import type { RendererSettingsMessages } from "./localization.js";

export interface ConnectionModelSourceClient {
  get(): Promise<HarnessModelSource>;
  set(sourceId: HarnessModelSourceId): Promise<HarnessModelSource>;
  saved(): void;
}

export async function createConnectionModelSource(
  document: Document,
  messages: RendererSettingsMessages,
  client: ConnectionModelSourceClient,
): Promise<HTMLElement | null> {
  const source = await client.get().catch(() => null);
  if (!source || source.options.length < 2) return null;

  const zh = messages.locale === "zh-CN";
  const root = document.createElement("div");
  root.className = "settings-connection-model-source flex flex-col gap-2 px-4 py-3";
  const label = document.createElement("label");
  label.className = "text-[13px] leading-5 font-medium text-settings-text";
  label.textContent = zh ? "模型来源" : "Model source";
  const select = document.createElement("select");
  select.className = "settings-connection-auto-update__control";
  select.disabled = true;
  label.append(select);
  const note = document.createElement("p");
  note.className = "settings-page-description";
  note.textContent = zh
    ? "选择 Trae CN 后会通过本机代理连接。切回官方会恢复之前的连接设置。"
    : "Trae CN connects through the local proxy. Selecting Official restores the previous connection settings.";
  root.append(label, note);

  const labels = new Map<HarnessModelSourceId, string>([
    ["official", zh ? "官方" : "Official"],
    ["trae-cn", "Trae CN"],
  ]);
  const paint = ({ sourceId, options }: HarnessModelSource): void => {
    select.replaceChildren();
    for (const option of options) {
      const item = document.createElement("option");
      item.value = option.id;
      item.textContent = labels.get(option.id) ?? option.id;
      select.append(item);
    }
    select.value = sourceId;
    select.disabled = options.length < 2;
    root.dataset.connectionModelSource = sourceId;
  };

  paint(source);
  select.addEventListener("change", () => {
    const sourceId = select.value === "trae-cn" ? "trae-cn" : "official";
    select.disabled = true;
    void client.set(sourceId).then(
      (result) => {
        if (result.options.length > 1) paint(result);
        else root.remove();
        client.saved();
      },
      (error: unknown) => {
        select.disabled = false;
        note.textContent =
          error instanceof Error
            ? error.message
            : zh
              ? "没有切换模型来源。"
              : "The model source was not changed.";
      },
    );
  });
  return root;
}
