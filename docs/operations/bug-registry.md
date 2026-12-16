# Bug 回饋登記簿

本檔是 CodeX++ 專案所有「使用者回報過的 bug、迴歸與踩坑」的單一入口。目的很單純：同一個坑不要因為換了 Agent（Codex、Trae、Cursor、WorkBuddy、Claude…）或換了視窗就再踩一次。

## 使用規則

1. **每次使用者回報 bug（含「又出現了」「怎麼壞了」「修一下」）都必須留一筆記錄**，即使當下只完成診斷、還沒修好，也要先登記。
2. 排查任何使用者回報的症狀時，**先查本檔的症狀索引與相關條目**，確認是不是已知問題、舊修復是否還在目前 worktree／執行中的 runtime。
3. 舊記錄只增不刪；狀態改為 `fixed` / `mitigated` / `wontfix` / `open`，若再次發生，**新增一筆並引用舊 ID**，說明為何迴歸（Desktop 又更新、build 沒重建、資料根用錯、舊 dist 還在跑…）。
4. 詳細根因與診斷步驟優先寫進對應的功能文件或 `docs/operations/codex-desktop-upgrade-diagnosis-playbook.md`，本檔保留索引、結論與可快速比對的判據。
5. 提交前檢查：若這次改動修了使用者回報的問題，確認本檔已更新，且相關 README／playbook 沒有過期。

## 快速症狀索引

| 看到的現象 | 先查 |
| --- | --- |
| 外部 Harness 對話一直「正在加載聊天…」、整個主面板空白 | `BUG-20261215-01`（26.1212 Block/Closure 作用域）、`BUG-20261209-01`（`model/list` provider 轉發） |
| 外部 Agent 選單置灰、晶片顯示 `Models unavailable`、狀態 `native-steering-policy-unavailable` | `BUG-20261215-01` |
| 換 Harness 後 Model／權限晶片顯示 `External configuration could not be applied to the Composer` | `BUG-20261212-01`、`BUG-26.908-01` |
| 晶片顯示 `External Harness did not report its default Model` | `BUG-20261212-02`、`BUG-20261212-03` |
| 側欄所有對話圖示都變成 Codex、標題變 `codex://threads/…` | `PITFALL-20261212-01` |
| WorkBuddy 模型清單只剩舊的 9 個，找不到新模型 | `BUG-20261214-01` |
| 重啟後 WorkBuddy 對話報 `sessionNotFound` / 一直載入 | `PITFALL-20261215-01` |
| WorkBuddy 常報錯、`Native history parent is missing` | `BUG-20261209-03` |
| 任務看板按「打開對話」看不到內容、「當前界面無法打開新窗口」 | `BUG-20261209-04` |
| 啟動時任務欄多出 ChatGPT 圖標、先彈控制台、圖標消失 | `BUG-20261209-06` |
| 想從外部 PowerShell／Git Bash／Agent shell 重啟 CodeX++ 來驗證修復 | 先讀 `PITFALL-20261215-01` |
| 自動任務幾秒就停，畫面只有 Internal error，Host 日誌是 `trae-cli` `nativeFailure` | `BUG-20261216-01` |
| TRAE CLI 換帳號時 `failed to store the new encrypted TRAE CLI login: This build lacks the age storage key` | `BUG-20261216-04` |

## 總表

| ID | 日期 | 使用者現象 | 根因 | 修復／規避 | 狀態 |
| --- | --- | --- | --- | --- | --- |
| BUG-20261216-04 | 2026-12-16 | 換 TRAE CLI 帳號時登入失敗：`failed to store the new encrypted TRAE CLI login: This build lacks the age storage key` | 目前在用的公開包是 `traecli` 0.221.0（`channel: public`）。這個版本要把新登入寫成 age 加密檔，但二進位裡沒有 age storage key，寫入直接拒絕。0.220.0 沒有這句錯誤。舊的 `~/.trae/cli/auth.json` 仍是明文，所以原帳號還在；新帳號沒寫進去 | 不要在 0.221.0 上重試同一條登入。要換帳號得用帶 age key 的包，或先改回仍留在 `TraeCLI\releases\0.220.0-x86_64-pc-windows-msvc` 的 CLI 再登入。這一步沒完成，不能用來判斷另一個帳號能不能跑自動任務 | open |
| BUG-20261216-01 | 2026-12-16 | 三個每日自動任務（00:00 掃描、05:00 Nuget、07:00 日誌）都在一兩秒失敗，畫面只寫 Internal error；08:08 手動重試同樣失敗。同一帳號在 TRAE CN 裡仍可正常用 Solo Agent | 錯誤碼 1005 是 TRAE 的 `canNotUseSoloAgent`，不是帳號整體失效。CodeX++ 走 `traecli acp`，回合檔 `originator` 為 `Codex Desktop`，服務端把這次請求判成 Solo Agent 後拒絕。官方 TRAE CN（`productCode=TRAE`）同一帳號在 08:20 用 `solo_agent` + `DeepSeek-V4.1-Flash-1214` 正常跑完。ACP 只把 1005 收成 `Internal error`。CLI 路徑從 12-15 20:45 起失敗；同一模型上一次完整成功是 12-15 19:09。兩邊以及今天 08:48 改回 `traex-acp` 的失敗回合都是 `traecli` 0.221.0，安裝目錄 12-09 後沒有換包 | 排程有跑、對話有建。重試或改模型不能繞過，除非 `traecli` 這條請求不再被判成未授權的 Solo Agent。判據：`host-runtime-*.log` 的 `trae-cli … Internal error`，以及 `~/.trae/cli/sessions` 裡 `task_complete.error.message` 含 `(1005)` | open |
| BUG-20261215-01 | 2026-12-15 | Desktop 26.1212 更新後，外部 Harness 對話全部卡在「正在加載聊天…」；探針 `adapter.reason = native-steering-policy-unavailable`，`__codexplusRpcSteeringV1` 不存在 | 26.1212 的 `collectAppStateSnapshot` 帶解構參數，V8 把 `[[Scopes]]` 拆成內層 `Block (K.serviceUsesPort)`（持有 controller）與外層 `Closure (K.serviceUsesPort)`（持有 app scope）；舊探測只掃 `Closure` 且要求兩者在同一作用域，永遠 `Native RPC Controller is missing or ambiguous`，steering 裝不上，外部對話初始化卡住 | 抽出共用 `findNativeRpcControllerOwners`，沿詞法作用域鏈同時掃 `Block` 與 `Closure`、跨節點配對 controller/scope；缺失、多個 controller、重複 scope 仍 fail-closed；套用到 `renderer-native-rpc-discovery.ts` 與 `renderer-rpc-steering.ts`，補拆分作用域與 fail-closed 測試 | fixed（本次；上游 PR #2299 同修） |
| PITFALL-20261215-01 | 2026-12-15 | 用 Git Bash／Agent shell 重啟後，WorkBuddy 對話載入失敗 `sessionNotFound`，或控制器停在 `installing` | 直接從工具 shell 啟動會繼承 `HOME=/c/...`（POSIX 路徑）或 `WORKBUDDY_CONFIG_DIR=…\.workbuddy`、`CODEBUDDY_*`、`NODE_OPTIONS` 等 WorkBuddy 注入變數，adapter 把設定根解析到錯的 `.workbuddy` 而非 `.workbuddy-ai`；`npm start` 未設 `CODEXPLUS_DATA_DIR` 又會落到 `~/.codexplus` | 用官方 PowerShell 入口（`Start-CodeXPlusPlus` 捷徑鏈→`Invoke-CodeXPlusPlusLaunch.ps1`）重啟；若必須從 shell 重啟，先清掉 `WORKBUDDY_*`／`CODEBUDDY_*`／`NODE_OPTIONS`，設 `HOME`、`USERPROFILE` 為 Windows 路徑，`CODEXPLUS_DATA_DIR=…\.codexplus-lite` | avoided（已實測） |
| BUG-20261214-01 | 2026-12-14 | WorkBuddy harness 模型選單只有 9 個舊模型，沒有 `deepseek-v4.1-flash` 等新模型 | WorkBuddy 5.13.1 把帳號解析後的快照按進程寫到 `~/.workbuddy/cache/acc-product-config-v3-<pid>-<uuid>.json`，不再有穩定檔名；adapter 只在隔離根找穩定檔，落空後回退到 bundled CLI 的舊 `product.json` | 新增 `product-snapshot.ts` 掃 App 快照目錄，依 `agents[cli].models` 寬度取最寬（同寬取最新 mtime），跳過 `conversation-product-spill`；隔離根穩定檔優先，存在但校驗失敗硬停 | fixed |
| BUG-20261212-01 | 2026-12-12 | Desktop 26.1209 升級後，點外部 Agent 顯示 `Models unavailable`／`External configuration could not be applied to the Composer`，Console 出現 `draft Agent switch unavailable { reason: "draft-writer-unverified" }` | 26.1209 移除 `usesAccountPreferences`、`modelSettingsPersistAsDefault`（改草稿 `isManuallyChanged` + `serviceTier`），且 Model 上下文與 draft 身份分到不同 memo 行；舊 finder 用布林欄位＋單行假設，回傳 null | `renderer-scoped-draft-model.ts` 移除布林要求，改以「Model 行含草稿身份 `updateDraftSettings`」關聯；writer 寫 `isManuallyChanged`，restore 以 model===carrier 判斷歸屬 | fixed |
| BUG-20261212-02 | 2026-12-12 | 切到 DeepSeek Harness 成功但晶片顯示 `External Harness did not report its default Model` | DSH 宣告的 default provider（`deepseek-official`）不在實際可路由 provider 內，`parseModernModelCatalog` 只在可路由時輸出 `defaultModel`，整個目錄沒有預設模型 | `modern/catalog.ts` 的 `defaultSelection` 在宣告的 default 不可路由時回退到實際供應的第一個 Model（同 id 優先並帶 `defaultEffort`）；無模型時仍不發明 default | fixed |
| BUG-20261212-03 | 2026-12-12 | 切到 TRAE CLI 後晶片顯示 `External Harness did not report its default Model` | `traeCatalog` 已算出 `current` 但沒寫進 `defaultModel` | `models.ts` 把 `current`（model select 值或 `models.currentModelId`）輸出為 `defaultModel`；補 `test/models.test.ts` | fixed |
| PITFALL-20261212-01 | 2026-12-12 | 所有對話圖示變 Codex、歸屬查詢全 `codex`、標題退化成 `codex://threads/…` | 用錯 `CODEXPLUS_DATA_DIR`：`npm start` 落 `~/.codexplus`（4 筆映射），日常啟動腳本用 `~/.codexplus-lite`（189 筆映射）；不是資料遺失 | 以 `CODEXPLUS_DATA_DIR=…\.codexplus-lite` 啟動即可恢復；排查時先比對 `desktop-launch-v1.json` 與映射目錄數量 | avoided |
| BUG-20261212-04 | 2026-12-12 | 委派場景偶爾自稱 CodexHost、工作流訊息前綴出現 `[CodexHost …]` | 委派技能 `SKILL.md` 的 description 仍寫 CodexHost，工作流前綴字串也未改 | `SKILL_VERSION` 19→20、舊摘要進 `PREVIOUS_MANAGED_DIGESTS`、文字統一改 CodeX++；同步更新可見文案 | fixed |
| BUG-20261212-05 | 2026-12-12 | 只登入 Codex 時，CodeX++ 啟動後左下角沒有官方更新按鈕 | 啟動腳本使用 `--windows-direct` 直啟路徑，未走 AppX／AUMID 激活 | `Invoke-CodeXPlusPlusLaunch.ps1` 移除 `--windows-direct`，`desktop-launch-v1.json` 的 `windowsDirect` 改 false | fixed |
| BUG-20261209-01 | 2026-12-09 | 對話載入不出來、換模型直接報錯、首條訊息被拒 | Desktop 開外部 Thread 時按 `thread.modelProvider` 取目錄，外部 provider 是 `codexhost`（現 `codexplus`）；舊碼把 `model/list {modelProvider:"codexhost"}` 原樣轉給官方 codex，官方回 `-32600 modelProviderNotConfigured`，turn 啟動失敗 → `firstTurn.status = rejected`；殘留空 Thread 無 native session，永遠打不開 | 新增 `host-model-catalog.ts` 為 codexplus provider 生成官方格式目錄，`app-server-host.ts` 對應 provider 的 `model/list` 由 Host 本地回答；修復後殘留空對話需重發或刪除重建 | fixed |
| BUG-20261209-02 | 2026-12-09 | 自動任務（00:00）沒有建立對話，Host 只記 `External Thread create failed` | TRAE 已分配會話編號但 config 呼叫回應不帶新值，舊邏輯把「沒回顯」當「沒確認」立刻殺掉進程，session 檔還來不及寫入；stderr 也被丟棄 | 配置呼叫成功即保留 session；退出時記錄去路徑 stderr；對話未打開的啟動失敗當日最多重試 2 次（約 5 分鐘退避） | fixed |
| BUG-20261209-03 | 2026-12-09 | WorkBuddy 經常／偶爾報錯；查不到 Harness 失敗原因 | WorkBuddy 原生歷史可能出現 parent 記錄缺失（`Native history parent is missing`）；且失敗調用原本沒有日誌 | `26329a8e0` 橋接懸空 parent 到最近存活前驅（rewind 游標仍嚴格 fail-closed）；`4c640a8cb` 為 create/read/resume/fork/rollback/import/turn 增加失敗日誌（寫入 `host-runtime-<pid>.log`） | fixed |
| BUG-20261209-04 | 2026-12-09 | 任務看板「打開對話」看不到具體內容；提示「當前界面無法打開新窗口」 | 任務看板最初以普通 `window.open` 開新視窗，被 Codex Desktop 拒絕；隨後對話找不到來源 | 改用 Desktop 放行的輔助視窗名稱（`codex-renderer-window:presentationAudience:` / `codexplus-task-board`），「打開對話」導回原 Desktop 視窗 | fixed |
| BUG-20261209-05 | 2026-12-09 | 模型切換慢；Antigravity 空閒時切模型很慢 | 每次切換都等 Harness 列目錄；Antigravity 空閒時為了改模型會拉起原生進程 | 草稿先顯示上次成功模型＋思考強度，背景刷新目錄；Host 進程快取成功目錄（顯式刷新／失效才清）；Antigravity 空閒 `model.select` 只記選擇，下次發送才啟動 | mitigated |
| BUG-20261209-06 | 2026-12-09 | 每次啟動多一個 ChatGPT 任務欄圖標、先彈控制台；後來任務欄 CodeX++ 圖標消失 | 工作列／開始功能表捷徑指向 `pwsh.exe`（先開 Windows Terminal），重啟命令超過 259 字元時 Windows 丟掉任務欄身份 | 捷徑改指 GUI `codexhost-start.exe --run-script`；relaunch 命令維持在限制內（`b6b318478`）；同步修正三份捷徑 | fixed |
| BUG-20261205-01 | 2026-12-05 | Desktop 26.1201 後原生 RPC 探測失效 | 26.1201 起 React root ref 只保留 `{chain,node,parent,parentChain,retainedEntry}`，`node` 本身即 scope 節點 | `desktop-control` 同時接受兩種 ref 形狀；`4c143a609` | fixed |
| BUG-20261205-02 | 2026-12-05 | Windows 上找不到帶版本目錄的 WorkBuddy 安裝 | WorkBuddy Windows 安裝目錄改為版本化子目錄，舊 discovery 只查固定路徑 | `891feb5cc` 擴充 Windows 版本化安裝發現 | fixed |
| BUG-20261205-03 | 2026-12-05 | Antigravity 帳號檢查與執行中會話偶發衝突／憑證錯亂 | account inspection 切換 keyring 時與既有 session race | `8682913f0` 序列化並防止 keyring swap 與 sessions 競爭 | fixed |
| BUG-26.930-01 | 2026-10-07 | 經 CodeX++ 啟動的 Dots（Orbit 雲房間）可輸入但按發送無反應、無報錯 | Dots composer 重用 `[data-codex-composer-root]` 但沒有 app-server Thread；codexplus 誤掛載並攔截 submit；`isOrbit` 識別缺失 | `#486`：沿已提交 React 樹找 `isOrbit` owner，Orbit composer 不注入、不攔提交；`#490`：composer 轉移時保留 pending 標記。詳見 `docs/archive/codex-desktop-incidents/26.930-dots-cloud-composer-submission.md` | fixed |
| BUG-26.908-01 | — | 外部 Agent 連線檢查全失敗 `Renderer Model request manager is unavailable`；之後 `Models unavailable` | 26.908 把 Request Manager 包進 `{hostId, manager, status}`；memo 中 draft id 從七槽 atom 改成更長重複元組 | finder 先檢 hook state 本體與 `.manager`；接受七槽 atom 與「同一 `client-new-thread:` 重複出現」的 memo 元組；多個不同 draft id 仍 fail-closed。詳見 `docs/archive/codex-desktop-incidents/26.908-request-manager-wrapper.md` | fixed |
| BUG-26.814-01 | — | Desktop 26.814 更新後 Agent/Model 切換失敗，錯誤 `unknown variant 'clear-prewarmed-threads-for-host'`；Adapter 明明 `ready` 仍不能用 | 舊路徑仍呼叫 Desktop 已刪除的 prewarm 清理 RPC；`Adapter ready` 不代表完整鏈路可用 | 改用當前 prewarm 清理 API，fallback 標刪除條件；以實際點擊 Agent→Model 目錄為驗收。詳見 `docs/archive/codex-desktop-incidents/26.814-compatibility-debt.md` 與 `codex-desktop-upgrade-diagnosis-playbook.md` | fixed |

## 高頻鐵律（踩坑總結）

1. **Desktop 每次更新都會動私有契約**：26.814 → 26.908 → 26.930 → 26.1201 → 26.1209 → 26.1212 幾乎每次都改一處 Renderer/主進程契約。升級後先跑真機探針（`__codexplusRendererBindingProbeV1`、`__codexplusRpcSteeringV1`、實際點外部 Agent、開外部 Thread），不要只看單測或 `Adapter ready`。
2. **同一症狀可能有多個根因**：例如「對話加載不出來」在 12-09 是 `model/list` provider 轉發錯誤（`modelProviderNotConfigured`），在 12-15 是 `collectAppStateSnapshot` 作用域被拆成 Block＋Closure 導致 steering 裝不上（`native-steering-policy-unavailable`）。先讀探針 `adapter.reason` 與主進程日誌 `AppData\Local\Codex\Logs\<date>\codex-desktop-*.log` 的 `maybe_resume_started` / `response_routed`，再判斷屬於哪一類。
3. **執行中的 runtime 不會自動吃新 dist**：Host Runtime、Desktop Controller、shared Host 是三個進程；改完 `packages/*/dist` 必須用官方入口完整重啟（shared Host 會跨視窗存活，只關視窗不夠）。
4. **重啟環境要乾淨、資料根要正確**：見 `PITFALL-20261215-01`、`PITFALL-20261212-01`。日常資料在 `~/.codexplus-lite`；不要被 WorkBuddy／Git Bash 注入的 `WORKBUDDY_CONFIG_DIR`、`HOME=/c/...` 影響。
5. **Harness 失敗先看 Host Runtime 日誌**：`<資料目錄>/logs/host-runtime-<pid>.log` 有 `External Harness error (harnessId=…, threadId=…, operation=…, code=…)`；若完全沒有日誌，才往協議層／Desktop 請求路徑查。
6. **語義驗證才算完成**：要真實打開外部 Thread、切 Harness、載入歷史、通過 `adapter: ready / ready` 與 `__codexplusRpcSteeringV1` 存在檢查，不能以編譯成功、單測通過或 `Adapter ready` 單項宣稱修好。
