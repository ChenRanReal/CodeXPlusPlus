# CodeBuddy 能力清單

| 項目 | 內容 |
|---|---|
| Harness ID | `codebuddy` |
| 原生介面 | CodeBuddy CLI ACP，另用唯讀 stream-json 查詢模型目錄 |
| 交付範圍 | 預裝插件、Desktop／Web 模型與思考強度選擇 |
| 驗證版本 | Windows CodeBuddy CLI 2.188.0 |

| # | 功能 | 必做 | 優先級 | 結論 | 實作與證據 |
|---|---|---|---|---|---|
| A1 | Manifest | 必做 | P0 | 支持 | `manifest.json` |
| A2 | 工廠 | 必做 | P0 | 支持 | `src/plugin.ts` |
| A3 | 檢查 | 必做 | P0 | 支持 | ACP 臨時會話與目錄快取，`test/codebuddy-adapter.test.ts` |
| A4 | 建立 Session | 必做 | P0 | 支持 | `src/codebuddy-adapter.ts`、`src/session.ts` |
| A5 | 執行 Turn | 必做 | P0 | 支持 | ACP Prompt 與事件投影，`test/codebuddy-adapter.test.ts` |
| A6 | 取消 | 必做 | P0 | 支持 | ACP 取消與連線恢復，`test/codebuddy-adapter.test.ts` |
| A7 | 唯讀快照 | 必做 | P0 | 支持 | 原生歷史，`src/history.ts` |
| A8 | 持久身分與恢復 | 必做 | P0 | 支持 | ACP 原生 Session 身分，`test/codebuddy-adapter.test.ts` |
| A9 | 錯誤與並行 | 必做 | P0 | 支持 | ACP Session 錯誤和活動 Turn 約束，`src/session.ts` |
| A10 | 關閉 | 必做 | P0 | 支持 | ACP 子程序生命週期，`src/acp-client.ts` |
| B1 | 切換 Model | 原生有則必做 | P1 | 支持 | ACP 原生 Model 選擇及回讀，`src/configuration.ts` |
| B2 | 切換 Thinking | 原生有則必做 | P1 | 支持 | `src/native-model-metadata.ts` 讀取 CLI 各模型的 `reasoning.supportedEfforts`。目前模型與會話切換由 ACP 確認。 |
| B3 | 權限模式 | 原生有則必做 | P1 | 支持 | ACP 原生模式，`src/configuration.ts` |
| B4 | 無人值守執行 | 必做（支持或明確拒絕） | P1 | 支持 | 原生 `fullAccess`，`test/codebuddy-adapter.test.ts` |
| B5 | Fork | 原生有則必做 | P1 | 支持 | `src/derivation.ts` |
| B6 | 跨目錄 Fork | 原生有則必做 | P2 | 不支持 | CodeBuddy profile 的原生歷史邊界 |
| B7 | 回滾最後一輪 | 原生有則必做 | P1 | 支持 | `src/derivation.ts` |
| B8 | 工具、命令與檔案內容 | 原生有則必做 | P0 | 支持 | `src/projection.ts`、`src/slash-commands.ts` |
| B9 | 審批 | 原生有則必做 | P0 | 支持 | ACP 工具審批，`src/interactions.ts` |
| B10 | 提問 | 原生有則必做 | P0 | 支持 | ACP interruption/question，`src/interactions.ts` |
| B11 | 原生 Subagent | 原生有則必做 | P2 | 支持 | 原生子會話與父鏈，`src/subagent-history.ts` |
| B12 | 自主 Turn | 原生有則必做 | P1 | 待驗證 | 本次範圍為模型設定 |
| B13 | 會話用量 | 原生有則必做 | P1 | 支持 | `src/session.ts`、原生請求用量 |
| B14 | 請求級計量 | 原生有則必做 | P2 | 支持 | `src/usage-statistics.ts`、原生歷史用量 |
| B15 | 接收委派 | 必做（驗證項） | P1 | 支持 | 共享插件路由及原生 `fullAccess` |
| B16 | 向下委派 | 原生有則必做 | P2 | 待驗證 | 本次範圍為模型設定 |
| C1 | 展示中繼資料 | 必做 | P1 | 支持 | Manifest 與圖示 |
| C2 | 手動安裝指引 | 必做 | P1 | 支持 | Manifest |
| C3 | 版本檢查與更新 | 必做 | P1 | 支持 | `src/installation.ts` |
| C4 | 首次安裝 | 可選 | P2 | 支持 | `src/installation.ts` |
| C5 | 自訂啟動路徑 | 條件必做 | P1 | 支持 | 原生 CLI discovery，`src/command.ts` |
| C6 | 會話匯入 | 可選 | P2 | 支持 | `src/session-import.ts` |
| C7 | 全域用量統計 | 可選 | P2 | 支持 | `src/usage-statistics.ts` |
| C8 | 帳號額度 | 可選 | P2 | 不支持 | 原生請求用量不代表帳號餘額 |
| D1 | Workspace／建置 | 預裝時必做 | P1 | 支持 | `package.json`、`tsconfig.json` |
| D2 | 預裝清單 | 預裝時必做 | P1 | 支持 | `scripts/release/harness-plugins.json` |
| D3 | 載入測試 | 預裝時必做 | P1 | 支持 | Host 公共插件 Loader |
| D4 | 文件 | 預裝時必做 | P1 | 支持 | `docs/harnesses/codebuddy/codebuddy-harness-integration.md` |
| D5 | 其他 | 可選 | P2 | 不適用 | 本次範圍為模型設定 |

## 受限與已知缺口

- 檔位由各模型的原生目錄宣告，會話內的選擇由 ACP 確認。
- 自主 Turn 與向下委派保持各自的驗證範圍。

## 插件外改動

- `packages/adapters/workbuddy/src/workbuddy-adapter.ts` 使用共用的目錄解析與快取。
- `docs/harnesses/codebuddy/codebuddy-harness-integration.md` 說明草稿和會話選單的原生來源。

## 驗證紀錄

- 原生 Windows CLI 2.188.0 的隔離 Adapter 回報 17 個模型，其中 12 個提供檔位。ACP 確認 DeepSeek-V4.1-Flash 的 `max` 選擇。
- 正式 Plugin Loader 載入預裝 Bundle。隔離 Renderer 以該目錄選擇模型與 `Max`。
