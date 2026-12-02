# Hermes 能力清單

| 項目 | 內容 |
|---|---|
| Harness ID | `hermes` |
| 原生介面 | Hermes Gateway WebSocket、原生模型目錄與 SessionDB |
| 交付範圍 | 預裝插件、Desktop／Web 思考強度選單 |
| 協議依據 | Hermes 0.21.3，另見 [原生能力](../../../docs/harnesses/hermes/hermes-capabilities.md) |

| # | 功能 | 必做 | 優先級 | 結論 | 實作與證據 |
|---|---|---|---|---|---|
| A1 | Manifest | 必做 | P0 | 支援 | `manifest.json` |
| A2 | 工廠 | 必做 | P0 | 支援 | `src/plugin.ts` |
| A3 | 檢查 | 必做 | P0 | 支援 | Gateway 能力檢查與唯讀原生目錄 |
| A4 | 建立 Session | 必做 | P0 | 支援 | `src/gateway-open.ts`，Gateway `session.create` |
| A5 | 執行 Turn | 必做 | P0 | 支援 | `src/gateway-session-transport.ts` |
| A6 | 取消 | 必做 | P0 | 支援 | 等待原生終態，`src/hermes-session.ts` |
| A7 | 唯讀快照 | 必做 | P0 | 支援 | `src/gateway-history.ts`，原生 SessionDB |
| A8 | 持久身分與恢復 | 必做 | P0 | 支援 | `src/gateway-open.ts`，Gateway `session.resume` |
| A9 | 錯誤與並行 | 必做 | P0 | 支援 | 原生提交能力與 `src/hermes-session.ts` |
| A10 | 關閉 | 必做 | P0 | 支援 | `src/gateway-transport.ts` 管理連線和自有程序 |
| B1 | 切換 Model | 原生有則必做 | P1 | 支援 | Gateway `session.mutate` 確認模型和 Provider |
| B2 | 切換 Thinking | 原生有則必做 | P1 | 支援 | 原生目錄讀取可用檔位和目前預設值，已開啟的會話由 Gateway 回讀 |
| B3 | 權限模式 | 原生有則必做 | P1 | 支援 | 原生核准策略與會話 YOLO |
| B4 | 無人值守執行 | 必做（支援或明確拒絕） | P1 | 支援 | 開啟原生會話 YOLO |
| B5 | Fork | 原生有則必做 | P1 | 支援 | `src/gateway-history.ts` 精確複製可驗證的未壓縮歷史 |
| B6 | 跨目錄 Fork | 原生有則必做 | P2 | 不支援 | Gateway 保留原工作目錄 |
| B7 | 回滾最後一輪 | 原生有則必做 | P1 | 支援 | SessionDB 複製至最後一輪之前 |
| B8 | 工具、命令與檔案內容 | 原生有則必做 | P0 | 支援 | Gateway 工具事件與原生命令目錄 |
| B9 | 核准 | 原生有則必做 | P0 | 支援 | Gateway 核准事件和回應 |
| B10 | 提問 | 原生有則必做 | P0 | 支援 | Gateway clarify 回應，`test/gateway-native.test.ts` |
| B11 | 原生 Subagent | 原生有則必做 | P2 | 受限 | 原生 `delegate_task` 可用，子聊天投影待驗證 |
| B12 | 自主 Turn | 原生有則必做 | P1 | 待驗證 | 參考原生能力文件 |
| B13 | 會話用量 | 原生有則必做 | P1 | 支援 | `session.usage` RPC 與事件 |
| B14 | 請求級計量 | 原生有則必做 | P2 | 待驗證 | 現有會話用量以原生累計欄位為主 |
| B15 | 接收委派 | 必做（驗證項） | P1 | 支援 | Gateway 會話環境和會話 YOLO |
| B16 | 向下委派 | 原生有則必做 | P2 | 支援 | Gateway 預載會話專屬 Skill |
| C1 | 展示中繼資料 | 必做 | P1 | 支援 | Manifest 和圖示 |
| C2 | 手動安裝指引 | 必做 | P1 | 支援 | Manifest |
| C3 | 版本檢查與更新 | 必做 | P1 | 待驗證 | 參考 `src/plugin.ts` |
| C4 | 首次安裝 | 可選 | P2 | 待驗證 | 依原生安裝方式 |
| C5 | 自訂啟動路徑 | 條件必做 | P1 | 支援 | `src/command.ts` 的啟動器辨識 |
| C6 | 會話匯入 | 可選 | P2 | 支援 | 唯讀 SessionDB |
| C7 | 全域用量統計 | 可選 | P2 | 支援 | `src/usage-statistics.ts` |
| C8 | 帳號額度 | 可選 | P2 | 待驗證 | 參考原生能力文件 |
| D1 | Workspace／建置 | 預裝時必做 | P1 | 支援 | `package.json` 和 `tsconfig.json` |
| D2 | 預裝清單 | 預裝時必做 | P1 | 支援 | `scripts/release/harness-plugins.json` |
| D3 | 載入測試 | 預裝時必做 | P1 | 支援 | 正式 Plugin Loader 隔離載入 |
| D4 | 文件 | 預裝時必做 | P1 | 支援 | 原生能力文件 |
| D5 | 其他 | 可選 | P2 | 不適用 | — |

## 受限與已知缺口

- Gateway 接受會話層級的強度。實際模型與 Provider 對各檔位的處理遵循 Hermes 原生實作。
- 本機尚未安裝 Hermes。目錄與測試使用原生協議欄位和測試回應驗證。

## 插件外改動

- `docs/harnesses/hermes/hermes-capabilities.md` 說明草稿目錄、原生預設與會話確認方式。

## 驗證紀錄

- `test/hermes-inspection.test.ts` 與 `test/hermes-inventory-runtime.test.ts` 驗證各模型的檔位及原生關閉預設。
- 預裝 Bundle 已通過隔離 Plugin Loader 載入。
