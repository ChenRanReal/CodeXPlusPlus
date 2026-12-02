# Qwen Code 能力清單

| 項目 | 內容 |
|---|---|
| Harness ID | `qwen-code` |
| 原生介面 | 官方 `@qwen-code/sdk` Query |
| 交付範圍 | 預裝插件、Desktop／Web 思考強度選單 |
| 協議依據 | SDK 0.1.26、CLI 0.29.1，[接入文件](../../../docs/harnesses/qwen/qwen-code-harness-integration.md) |

| # | 功能 | 必做 | 優先級 | 結論 | 實作與證據 |
|---|---|---|---|---|---|
| A1 | Manifest | 必做 | P0 | 支援 | `manifest.json` |
| A2 | 工廠 | 必做 | P0 | 支援 | `src/plugin.ts` |
| A3 | 檢查 | 必做 | P0 | 支援 | SDK `getAvailableModels` 與 `getContextUsage` |
| A4 | 建立 Session | 必做 | P0 | 支援 | `src/sdk-transport.ts` 建立 SDK Query |
| A5 | 執行 Turn | 必做 | P0 | 支援 | SDK 串流輸入與事件，`test/sdk-transport.test.ts` |
| A6 | 取消 | 必做 | P0 | 支援 | SDK `interrupt` |
| A7 | 唯讀快照 | 必做 | P0 | 支援 | `src/qwen-history.ts` 讀取原生紀錄 |
| A8 | 持久身分與恢復 | 必做 | P0 | 支援 | SDK `getSessionId` 和 `resume` |
| A9 | 錯誤與並行 | 必做 | P0 | 支援 | `src/qwen-code-adapter.ts` 檢查執行中狀態 |
| A10 | 關閉 | 必做 | P0 | 支援 | `src/sdk-transport.ts` 關閉 Query |
| B1 | 切換 Model | 原生有則必做 | P1 | 支援 | SDK `setModel` |
| B2 | 切換 Thinking | 原生有則必做 | P1 | 支援 | 讀取 `capabilities.reasoning`，用 SDK `setEffortStatus` 寫入並核對原生回執 |
| B3 | 權限模式 | 原生有則必做 | P1 | 支援 | SDK `setPermissionMode` |
| B4 | 無人值守執行 | 必做（支援或明確拒絕） | P1 | 支援 | 原生 `yolo` |
| B5 | Fork | 原生有則必做 | P1 | 未接入 | 參考接入文件 |
| B6 | 跨目錄 Fork | 原生有則必做 | P2 | 未接入 | 參考接入文件 |
| B7 | 回滾最後一輪 | 原生有則必做 | P1 | 未接入 | 參考接入文件 |
| B8 | 工具、命令與檔案內容 | 原生有則必做 | P0 | 受限 | SDK 工具投影，原生命令目錄與 Edit Diff 未接入 |
| B9 | 核准 | 原生有則必做 | P0 | 支援 | SDK `canUseTool` |
| B10 | 提問 | 原生有則必做 | P0 | 支援 | SDK `ask_user_question` 與原生 `answers` |
| B11 | 原生 Subagent | 原生有則必做 | P2 | 待驗證 | 參考接入文件 |
| B12 | 自主 Turn | 原生有則必做 | P1 | 待驗證 | 參考接入文件 |
| B13 | 會話用量 | 原生有則必做 | P1 | 支援 | 累加 SDK Result Usage |
| B14 | 請求級計量 | 原生有則必做 | P2 | 待驗證 | SDK Result Usage 是整輪結算 |
| B15 | 接收委派 | 必做（驗證項） | P1 | 支援 | 原生會話環境與 `yolo` |
| B16 | 向下委派 | 原生有則必做 | P2 | 待驗證 | 參考接入文件 |
| C1 | 展示中繼資料 | 必做 | P1 | 支援 | Manifest 和圖示 |
| C2 | 手動安裝指引 | 必做 | P1 | 支援 | Manifest |
| C3 | 版本檢查與更新 | 必做 | P1 | 待驗證 | 參考 `src/plugin.ts` |
| C4 | 首次安裝 | 可選 | P2 | 待驗證 | 依原生安裝方式 |
| C5 | 自訂啟動路徑 | 條件必做 | P1 | 支援 | `CODEXHOST_QWEN_COMMAND` |
| C6 | 會話匯入 | 可選 | P2 | 未接入 | 參考接入文件 |
| C7 | 全域用量統計 | 可選 | P2 | 未接入 | 參考接入文件 |
| C8 | 帳號額度 | 可選 | P2 | 未接入 | 參考接入文件 |
| D1 | Workspace／建置 | 預裝時必做 | P1 | 支援 | `package.json` 和 `tsconfig.json` |
| D2 | 預裝清單 | 預裝時必做 | P1 | 支援 | `scripts/release/harness-plugins.json` |
| D3 | 載入測試 | 預裝時必做 | P1 | 支援 | 正式 Plugin Loader 隔離載入 |
| D4 | 文件 | 預裝時必做 | P1 | 支援 | Qwen Code 接入文件 |
| D5 | 其他 | 可選 | P2 | 不適用 | — |

## 受限與已知缺口

- 各模型的檔位與預設值取自原生 CLI 回應。切換後的強度以 SDK 回執為準。

## 插件外改動

- `docs/harnesses/qwen/qwen-code-harness-integration.md` 說明檔位來源與生效方式。

## 驗證紀錄

- 聚焦測試驗證各模型的檔位、初始選擇、會話內切換與不可用選項。
- 隔離的 Windows CLI 0.29.1 經預裝 Loader 啟動。回環測試 API 收到首輪的 `low` 與切換後的 `high`。
