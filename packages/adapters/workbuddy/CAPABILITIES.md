# WorkBuddy 能力清單

| 項目 | 內容 |
|---|---|
| Harness ID | `workbuddy` |
| 原生介面 | WorkBuddy 內建 CLI，ACP 與唯讀 stream-json 模型目錄 |
| 交付範圍 | 預裝插件、Desktop／Web 的模型與思考強度選擇 |
| 原生驗證 | Windows，內建 CLI 2.176.0，已登入，使用臨時會話 |

| # | 功能 | 必做 | 優先級 | 結論 | 實作與證據 |
|---|---|---|---|---|---|
| A1 | Manifest | 必做 | P0 | 支持 | `manifest.json` |
| A2 | 工廠 | 必做 | P0 | 支持 | `src/plugin.ts` |
| A3 | 檢查 | 必做 | P0 | 支持 | `src/workbuddy-adapter.ts`，ACP、原生模型中繼資料與 Windows 產品清單 |
| A4 | 建立 Session | 必做 | P0 | 支持 | `src/workbuddy-adapter.ts`，`test/workbuddy-adapter.test.ts` |
| A5 | 執行 Turn | 必做 | P0 | 支持 | 共用 CodeBuddy ACP Session，`test/workbuddy-adapter.test.ts` |
| A6 | 取消 | 必做 | P0 | 支持 | 共用 CodeBuddy ACP `session/cancel`，整合文件的能力邊界 |
| A7 | 唯讀快照 | 必做 | P0 | 支持 | 共用 CodeBuddy 歷史，`test/workbuddy-adapter.test.ts` |
| A8 | 持久身分與恢復 | 必做 | P0 | 支持 | WorkBuddy 身分、原生歷史隔離與 ACP 恢復，`test/history-path.test.ts` |
| A9 | 錯誤與並行 | 必做 | P0 | 支持 | 共用 ACP Session，`test/native-auth-errors.test.ts` |
| A10 | 關閉 | 必做 | P0 | 支持 | 共用 ACP Session 關閉，`test/workbuddy-adapter.test.ts` |
| B1 | 切換 Model | 原生有則必做 | P1 | 支持 | ACP `session/set_config_option`，`test/workbuddy-adapter.test.ts` |
| B2 | 切換 Thinking | 原生有則必做 | P1 | 支持 | 共享 CodeBuddy CLI 目錄解析，使用 WorkBuddy 的原生啟動器與設定。已由 CLI 2.176.0 ACP 確認 DeepSeek 的 `max`。 |
| B3 | 權限模式 | 原生有則必做 | P1 | 支持 | ACP `mode`，`test/workbuddy-adapter.test.ts` |
| B4 | 無人值守執行 | 必做（支持或明確拒絕） | P1 | 支持 | 原生 `fullAccess` 與顯式衝突拒絕，`src/workbuddy-adapter.ts` |
| B5 | Fork | 原生有則必做 | P1 | 支持 | 原生派生，`test/history-derivation.test.ts` |
| B6 | 跨目錄 Fork | 原生有則必做 | P2 | 支持 | 原生派生，`test/history-derivation.test.ts` |
| B7 | 回滾最後一輪 | 原生有則必做 | P1 | 支持 | 原生派生，`test/history-derivation.test.ts` |
| B8 | 工具、命令與檔案內容 | 原生有則必做 | P0 | 支持 | ACP 工具事件與 WorkBuddy 命令目錄，`src/common.ts` |
| B9 | 審批 | 原生有則必做 | P0 | 支持 | 共用 CodeBuddy ACP 審批，整合文件的能力邊界 |
| B10 | 提問 | 原生有則必做 | P0 | 支持 | 原生 interruption/question，整合文件的能力邊界 |
| B11 | 原生 Subagent | 原生有則必做 | P2 | 支持 | 原生子會話快照，`test/subagent-configuration.test.ts` |
| B12 | 自主 Turn | 原生有則必做 | P1 | 待驗證 | 本次範圍為模型設定 |
| B13 | 會話用量 | 原生有則必做 | P1 | 支持 | 原生模型請求與 ACP 用量，`test/workbuddy-adapter.test.ts` |
| B14 | 請求級計量 | 原生有則必做 | P2 | 支持 | 原生歷史中的模型用量，整合文件的能力邊界 |
| B15 | 接收委派 | 必做（驗證項） | P1 | 支持 | `test/plugin-delegation.test.ts` |
| B16 | 向下委派 | 原生有則必做 | P2 | 受限 | 已接線，已登入 WorkBuddy 的遞迴驗收待完成 |
| C1 | 展示中繼資料 | 必做 | P1 | 支持 | `manifest.json`、`assets/icon.svg` |
| C2 | 手動安裝指引 | 必做 | P1 | 支持 | `manifest.json` |
| C3 | 版本檢查與更新 | 必做 | P1 | 支持 | `src/installation.ts`、`test/installation.test.ts` |
| C4 | 首次安裝 | 可選 | P2 | 支持 | `src/installation.ts`、`test/installation.test.ts` |
| C5 | 自訂啟動路徑 | 條件必做 | P1 | 支持 | `src/command.ts`、`test/command.test.ts` |
| C6 | 會話匯入 | 可選 | P2 | 支持 | 共用 CodeBuddy 匯入與 WorkBuddy 歷史路徑 |
| C7 | 全域用量統計 | 可選 | P2 | 支持 | 共用 CodeBuddy 用量統計與 WorkBuddy 原生資料根目錄 |
| C8 | 帳號額度 | 可選 | P2 | 支援國內個人餘額與到期積分 | `src/accounts.ts`、`src/account-credits.ts`、`test/accounts.test.ts`。從資源包取得本期精確餘額與到期時間 |
| C9 | 每日簽到 | 可選 | P2 | 支援國內個人帳號授權後由 Host 自動簽到 | `src/accounts.ts`、`src/account-checkin.ts`、`test/accounts.test.ts`。使用原生簽到活動及同一登入確認結果 |
| D1 | Workspace／建置 | 預裝時必做 | P1 | 支持 | `package.json`、`tsconfig.json` |
| D2 | 預裝清單 | 預裝時必做 | P1 | 支持 | `scripts/release/harness-plugins.json` |
| D3 | 載入測試 | 預裝時必做 | P1 | 支持 | Host 公共插件 Loader |
| D4 | 文件 | 預裝時必做 | P1 | 支持 | `docs/harnesses/workbuddy/workbuddy-harness-integration.md` |
| D5 | 其他 | 可選 | P2 | 不適用 | 本次範圍為模型設定 |

## 限制與待驗證

- 目前模型的檔位以 ACP 為準。其他模型由 CLI 目錄提供檔位。缺少原生中繼資料時沿用 ACP 模型目錄。
- 自主 Turn 與已登入 WorkBuddy 的遞迴委派沿用整合文件的驗收範圍。
- 帳號餘額使用國內個人帳號的共享積分池。企業帳號、API Key 和遠端 Broker 目前沒有此餘額快照。

## 插件外改動

- `docs/harnesses/workbuddy/workbuddy-harness-integration.md` 說明模型目錄與思考強度的來源。

## 驗證紀錄

| 層次 | 結果 |
|---|---|
| Adapter 與產品模型 | WorkBuddy Adapter 和產品目錄共 31 個聚焦測試通過。新增案例在修正前可重現草稿缺少檔位。 |
| 插件載入 | 隔離目錄中的正式 Loader 成功載入測試 Bundle。回傳 25 個模型，16 個附有檔位。 |
| 原生 ACP | Windows CLI 2.176.0 使用不留存的 DeepSeek 會話，原生回傳四個檔位並確認 `max`。 |
| 個人積分 | Windows 使用預裝插件讀取本機已登入的國內個人帳號，Host 接受對應帳號的數字餘額。 |
| Desktop 選單 | 在隔離瀏覽器載入實際 Renderer 元件，完成選模型與選擇 `Max`。 |
