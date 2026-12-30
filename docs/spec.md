# 技術規格（spec）

本文件記錄各模組的技術決策、成立條件、實測數據與已知差異。安裝方式與開銷見根目錄 [`README.md`](../README.md)；實作細節見各原始碼註解；通用開發原則見 [`AGENTS.md`](../AGENTS.md)。

---

## 架構背景：Windows 採用原生 PowerShell

本專案原本針對各 Harness 維護 `env-guard`，處理 Git Bash 在 Windows 上的環境轉換問題。該系列已停止維護，程式碼與歷史規格封存於 [`archive/README.md`](../archive/README.md) 與 [`docs/archive/spec-old.md`](archive/spec-old.md)。

完整評測與計分見 [`docs/bash-vs-pwsh.md`](bash-vs-pwsh.md)。總分結果為 PowerShell −3.0，Bash 在套用 `.bashrc` 三項修復後最高為 −8.0（含修復加分；本機 `.bashrc` 已套用該三項修復，實測 `$TMPDIR` 為 `C:/Users/artin/AppData/Local/Temp`，`cmd`、`taskkill`、`findstr` 均為函式），仍低於 PowerShell。

改用 PowerShell 的主要考量：

- **錯誤可觀測性較佳**：PowerShell 的語法錯誤多在解析階段即回報明確的 `ParserError`；Bash 在 Windows 上較常出現結束碼為 0 但實際產生副作用（如建立非預期檔案）的情況。
- **解析層副作用無法透過 `.bashrc` 攔截**：`> nul` 會建立實體檔案 `nul`、未加引號的反斜線路徑會建立異常檔名、`cmd /c` 內的巢狀引號錯位會產生非預期檔案，這些皆由 Bash 自身的重導向與引號解析造成，`.bashrc` 無法處理。
- **指令前處理的靜態改寫風險高**：在指令送入 Bash 前進行字串改寫需處理多層引號、heredoc 與子殼層呼叫等各種語法變形，漏改或誤改風險不可控，因此不採用。

---

## 1. native-powershell（pi 擴充）

- **原始碼**：[`pi-agent/native-powershell/index.ts`](../pi-agent/native-powershell/index.ts)
- **測試**：[`pi-agent/tests/native-powershell/index.mjs`](../pi-agent/tests/native-powershell/index.mjs)
- **設計目標**：與 pi 內建 `powershell` 工具保持一致，僅移除 `-NoProfile` 與 `-ExecutionPolicy Bypass` 兩個啟動旗標。

### 成因

pi 內建的 `createPowerShellTool` 將啟動參數固定寫於 `dist/utils/shell.js` 的 `POWERSHELL_ARGS`（v1.5.2、v1.6.0、v1.7.0、v1.12.0 均驗證相同；v1.7.0 將執行引擎重構為共用的 `createLocalShellOperations` 並抽離 `waitForChildProcess`，v1.12.0 新增 `POWERSHELL_TELEMETRY_OPTOUT` 預設 `"1"` 與 `cacheShellConfig` 路徑快取，兩項優化均已同步至本擴充；但 `POWERSHELL_ARGS`、UTF-8 前綴、5.1 結束碼後綴、結束寬限與逾時上限皆未變動，亦無設定項可調整）：

```
POWERSHELL_ARGS = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"]
```

其中兩個旗標會影響正常使用：

1. **`-NoProfile`**：不會載入使用者的 PowerShell profile，導致其中的編碼、PATH 補充與虛擬環境設定失效。
2. **`-ExecutionPolicy Bypass`**：繞過系統原本的腳本執行原則。

### 實作方式與限制

pi 開放的擴充介面無法直接修改啟動參數：

- `spawnHook` 僅能修改命令字串、工作目錄與環境變數，無法接觸內部組裝的啟動參數。
- `PowerShellToolOptions` 僅提供 `operations`、`exposeSessionEnvironment` 與 `spawnHook` 三個選項。

因此本擴充透過 `pi.registerTool(createPowerShellTool(process.cwd(), { operations }))` 註冊同名工具覆蓋內建版，由自訂 `operations` 啟動 pwsh 行程。未從套件入口匯出的內部元件（本地 shell 後端、`getShellEnv`、子行程 PID 登記表）需自行複製或略過，相關影響列於下方「已知差異」。

直接深層匯入 `dist/core/tools/bash.js` 會觸發 `ERR_PACKAGE_PATH_NOT_EXPORTED`（v1.7.0、v1.12.0 複驗 `package.json` 的 `exports` 仍僅開放 `.` 與 `./rpc-entry`）。入口匯出的 `createLocalPowerShellOperations` 內部直接呼叫 `getPowerShellConfig()` 注入原始旗標，因此無法直接委派。

### 替代方案評估與停用條件（v1.12.0 複驗）

在現有公開介面下，替換 `operations` 為影響範圍最小的做法。v1.7.0／v1.12.0 均確認其餘替代方案仍不可行：

- **上游設定項**：目前不存在。settings 的工具設定僅支援啟用或停用；`shellPath` 僅供 bash 工具使用；`PowerShellToolOptions` 與 `spawnHook` 皆無法修改啟動參數。
- **修改共享常數**：`POWERSHELL_ARGS` 未匯出，`getPowerShellConfig()` 每次皆回傳陣列複本；深層匯入受限於 `exports` 定義。
- **委派 `createLocalPowerShellOperations`**：該函式會直接帶入原始旗標且無參數可覆寫。
- **比照已封存的 `pwsh-profile-loader` 加入命令前綴**：無法移除 `-ExecutionPolicy Bypass`，且會改動原始命令字串。
- **全域 monkey-patch `child_process.spawn`**：會影響整個 pi 程序內所有子行程（含 bash 工具、剪貼簿、套件解壓縮等），影響面過大。

v1.7.0 驗證時檢索上游 issue（`NoProfile`、`ExecutionPolicy`、`POWERSHELL_ARGS`、`powershell profile`）均無相關討論。未來若上游出現以下任一變更，可評估縮小本擴充範圍或停用（測試中的三項上游結構檢查會在條件變動時提醒）：

1. 套件入口匯出 `POWERSHELL_ARGS` 或提供啟動參數修改介面。
2. `PowerShellToolOptions` 新增參數覆寫選項（如自訂 args 或 `commandPrefix`）。
3. `exports` 開放 `./dist` 深層匯入。

### 保留 UTF-8 前綴與 `-NonInteractive`

這兩項參數與原問題無關且有實測依據，因此保留：

- **UTF-8 前綴**：無附掛終端機直接啟動 pwsh（headless spawn）時，輸出字碼頁預設為系統 ANSI 字碼頁。本機（zh-CN 環境）實測 pwsh 7 與 Windows PowerShell 5.1 結果相同：

| 是否加上 UTF-8 前綴 | `[Console]::OutputEncoding` | `Write-Output '漢字AB'` 原始位元組 | 以 UTF-8 解碼結果 |
| --- | --- | --- | --- |
| 無（未載入 profile） | 936／gb2312 | `9d 68 d7 d6 41 42` | `\uFFFDh\uFFFD\uFFFDAB`（亂碼） |
| 有（無論有無 profile） | 65001／utf-8 | `e6 bc a2 e5 ad 97 41 42` | `漢字AB` |

`9d 68 d7 d6` 為 GBK 編碼的「漢字」，而 pi 以 UTF-8 解碼子行程輸出。單獨測試 `pwsh -NoProfile -NonInteractive -Command "[Console]::OutputEncoding.CodePage"` 回傳 `936`，加上前綴後回傳 `65001`，故保留該前綴以確保輸出編碼正確。

- **`-NonInteractive`**：若移除此參數，指令要求輸入憑證時會彈出桌面對話視窗並導致呼叫卡死直至逾時。實測帶此參數約 540 ms 內即回傳錯誤結束，未帶此參數則逾 8 秒仍持續阻塞。

### Windows PowerShell 5.1 結束碼後綴

pi 1.5.1 起（對照 1.5.0 tarball 與 1.5.2 實測確認）在解析到的執行檔為 `powershell.exe`（Windows PowerShell 5.1）且命令不以反引號結尾時，會在命令後附加 `WINDOWS_POWERSHELL_EXIT_SUFFIX`。由於 5.1 會將重導向的原生 stderr 視為錯誤記錄並將 `$?` 設為 `false`，導致原生指令結束碼為 0 時（例如 `git push 2>&1 | Select-Object -Last 3`）誤報為離開碼 1（上游 #8842）；PowerShell 7 無此問題。本擴充同步採用相同後綴與套用條件（順序為前綴、命令、後綴）。

本機 Windows PowerShell 5.1 實測：最後陳述式為 `cmd /c 'echo err 1>&2' 2>&1 | Out-String` 時，無後綴回傳離開碼 1，加後綴後回傳離開碼 0；明確的 `exit 2` 會立即終止工作階段，不受後綴影響。pwsh 7 不附加此後綴。

### 動態過濾啟動參數

擴充不寫死完整參數清單，而是每次呼叫時向 `getPowerShellConfig()` 取得參數陣列，僅濾除 `-NoProfile` 與 `-ExecutionPolicy`（含其參數值），其餘參數原樣保留以自動相容上游變動。

### 命令傳遞方式

擴充與內建版相同，將命令作為 `-Command` 的參數傳入，不採用 stdin 傳入。實測透過 stdin 傳入多行命令時可能出現無輸出且結束碼為 0 的靜默異常，因此不採用。

### 與內建版的行為比對

以相同命令分別透過內建版與本擴充執行，比對可觀察輸出結果：

| 比對項目 | 結果 |
| --- | --- |
| `(Get-Process -Id $PID).CommandLine` 中 `-Command` 之後的字串 | 逐字相同 |
| `Write-Output 漢字` 輸出位元組 | 完全相同（`e6 bc a2 e5 ad 97 …`） |
| `[Console]::OutputEncoding.WebName` | 相同（`utf-8`） |
| `exit 7` 離開碼 | 相同（7） |

背景行程結束判定的耗時比較（本機 zh-CN、pwsh 7.6.9、Node 26.13.0，各取 3 次中位數）：

| 命令 | 本擴充 | 內建版 |
| --- | --- | --- |
| `Start-Process -NoNewWindow`（背景持有 15 秒） | 733 ms | 670 ms |
| `cmd /c start /b`（背景持有 12 秒） | 718 ms | 636 ms |

兩者差距（63 ms、82 ms）主要來自載入 profile 的時間：獨立量測 pwsh 啟動時間，不載入 profile 為 236 ms、載入 profile 為 334 ms（差 98 ms）；執行簡單命令 `1` 時，本擴充中位數為 443 ms、內建版為 341 ms（差 102 ms）。實際額外耗時隨各機器的 profile 內容而異。

參數驗證順序與內建版一致：先檢查逾時，再檢查取消狀態，最後檢查工作目錄。保留 `MAX_TIMEOUT_MS = 2_147_483_647` 上限檢查，可避免 `timeout: 3e9` 造成 `setTimeout` 溢位為 1 ms 而誤報逾時。

### 上游同步檢查

因部分內部常數與邏輯未從 pi 套件入口匯出，擴充內含複本，不會隨 pi 升級自動更新。執行 `npm run test:pi` 會對照本機安裝的 pi 版本逐項檢查並輸出比對版本；若找不到 pi 套件則標記為 SKIP（不計為通過）。

| 項目 | 取得方式 | 上游變更時的影響 | 測試偵測方式 |
| --- | --- | --- | --- |
| 啟動參數清單 | 每次呼叫 `getPowerShellConfig()` | 自動跟隨上游增刪 | — |
| 命令接於參數末端的假設 | 依賴預設參數以 `-Command` 結尾 | 若上游改用 stdin 傳入命令，參數格式將不相符 | 檢查 `POWERSHELL_ARGS` 末項是否為 `-Command` |
| 過濾旗標名稱（`-NoProfile`、`-ExecutionPolicy`） | 擴充內常數 | 若上游改名或改變傳值格式，過濾將靜默失效 | 讀取 pi 原始碼的 `POWERSHELL_ARGS` 確認旗標存在，並驗證過濾後不含 `Bypass` |
| UTF-8 前綴字串 | 逐字複製 | 上游修改前綴時複本維持舊版 | 逐字比對兩邊常數，不符時列出差異 |
| 5.1 結束碼後綴（`WINDOWS_POWERSHELL_EXIT_SUFFIX`） | 逐字複製 | 上游修改後綴或條件時，5.1 重導向可能再次誤報離開碼 1 | 逐字比對常數，並於 5.1 實測重導向與明確 `exit` |
| 結束寬限與逾時上限（`EXIT_STDIO_GRACE_MS`、`MAX_TIMEOUT_MS`） | 複製數值 | 上游調整時複本維持舊值 | 比對兩邊數值 |
| `exec` 驗證順序、錯誤訊息與結束判定 | 依內建版重寫 | 主要影響錯誤文字或檢查順序 | 透過單元測試驗證訊息與優先順序 |
| 工具註冊機制（`createPowerShellTool(cwd, { operations })`） | 呼叫內建工廠函式 | 若上游不再採用傳入的 `operations`，覆寫將失效 | 以內建工廠建立工具並執行命令，檢查實際命令列不含那兩個旗標 |

測試搜尋本機 pi 套件的順序為：環境變數 `NPS_PI_ROOT`（若 pi 係隨 `@agegr/pi-web` 安裝，可指向 `@agegr\pi-web\node_modules\@earendil-works\pi-coding-agent`）、`npm` 全域前綴（`npm_config_global_prefix` 或 `%APPDATA%\npm`）、Node 執行檔向上四層的 `node_modules` 與 `bin\node_modules`、以及專案本地 `node_modules`，並以根目錄存在 `package.json` 過濾 `@earendil-works` 下的 npm 暫存目錄。比對檢查僅在測試階段執行，不增加執行期開銷；比對失敗代表複本與本機 pi 版本存在差異，不一定表示執行輸出異常。

### 已知差異

- **子行程 PID 登記表**：內建版會透過 `utils/shell.js` 內部的 `trackDetachedChildPid` 登記子行程，供 pi 收到 SIGTERM／SIGHUP 或崩潰時呼叫 `killTrackedDetachedChildren` 一併清理。該登記表未對外匯出，擴充亦不額外攔截程序訊號以免與 pi 本體衝突。若 pi 本體在指令執行中遭訊號終止，擴充啟動的子行程樹不會由 pi 清理；逾時與取消路徑則由擴充自行以 `detached: true` 呼叫 `taskkill` 處理，不受影響。
- **預設環境變數**：內建版在呼叫端未傳入 `env` 時會改用未匯出的 `getShellEnv()`（會在 PATH 前補上 `.pi/agent/bin`）。pi 本體呼叫時皆會提供 `env`（經由 `resolveSpawnContext` 組裝），僅於 pi 本體外直接呼叫擴充時會有此差異。
- **工具建立選項**：擴充僅轉交 `operations`，未轉交 `exposeSessionEnvironment`、`spawnHook`、`commandPrefix`。pi 本體建立工具時預設不傳入這些選項，僅於外部程式自訂選項時會有差異。
- **UTF-8 前綴複本**：因 `UTF8_OUTPUT_PREFIX` 未匯出，擴充維護字串複本，需透過升級後的測試比對同步。
- **逾時錯誤的提前結束附註**：內建版使用未匯出的 `ShellTimeoutError`（含 `shellExit` 欄位），當 shell 已結束但背景行程仍持續輸出時，工具層會附加提前結束說明（上游 #11613）。擴充拋出純文字 `timeout:<seconds>`，工具層仍可正常辨識逾時，僅缺少該段附註。
- **預設工作目錄**：擴充載入時以 `process.cwd()` 建立工具；若在同一 pi 程序內切換 session 工作目錄（如 `/resume`），擴充的預設工作目錄不會自動更新。

---

## 2. trim-context（pi 擴充）

- **原始碼**：[`pi-agent/trim-context/index.ts`](../pi-agent/trim-context/index.ts)
- **測試**：[`pi-agent/tests/trim-context/index.mjs`](../pi-agent/tests/trim-context/index.mjs)

透過 `context_with_system` hook 自結構化 `message.sections` 移除 `model` 與 `cwd` 區塊，並在 UI 模式下透過 `installPreview` 同步覆寫 `state.systemPrompt` getter，使 Pi Web 前端預覽與實際送出內容維持一致（已於 `pi-coding-agent@1.12.0` 複驗有效）。

---

# 測試

測試程式與擴充目錄分開存放，手動複製擴充目錄安裝時不會夾帶測試檔案。

## 現行測試項目

- **`pi-agent/tests/native-powershell/index.mjs`**（53 項檢查）：實際執行 pwsh 驗證啟動與結束行為：
  - 啟動參數：確認保留 `-NonInteractive` 與 UTF-8 前綴，移除 `-NoProfile`、`-ExecutionPolicy`、`Bypass`，命令列與直接啟動 pwsh 一致。
  - 參數過濾單元測試：確認內建五個參數過濾後僅剩 `-NonInteractive -Command`，其餘未知參數原樣保留（不需 pwsh 即可執行）。
  - 離開碼與環境變數：確認離開碼原樣回傳，呼叫端傳入的 `env` 正確傳遞給子行程；確認 `POWERSHELL_TELEMETRY_OPTOUT` 預設為 `"1"` 且呼叫端顯式傳值時原樣保留（同步 `pi-coding-agent@1.12.0`）。
  - 背景子行程處理：涵蓋 `Start-Process -NoNewWindow` 與 `cmd /c start /b`，確認背景行程持有繼承的輸出管道時仍於一秒內返回。
  - 逾時、取消與工作目錄：驗證檢查順序、逾時上限、錯誤訊息與工作目錄不存在時的錯誤回報。
  - 非互動行為：驗證 `$Host.UI.PromptForChoice`、`Get-Credential`、`Read-Host` 均立即回傳錯誤而不阻塞。
  - 套件結構：`pi.extensions` 指向的檔案存在，且 `package.json` 不含外部相依欄位。
  - 編碼輸出：確認字碼頁為 65001 且中文輸出正確（不依賴 profile）。
  - Windows PowerShell 5.1（系統有安裝時執行，否則 SKIP）：驗證重導向原生 stderr 且結束碼為 0 時回傳 0，以及明確 `exit 2` 不受後綴覆蓋。
  - 上游比對與結構檢查：以本機 pi 的 `createPowerShellTool` 建立工具執行真實命令，並比對 `dist` 中的 `POWERSHELL_ARGS`、`UTF8_OUTPUT_PREFIX`、`WINDOWS_POWERSHELL_EXIT_SUFFIX`、`EXIT_STDIO_GRACE_MS`、`MAX_TIMEOUT_MS`；同時檢查三項上游介面條件（入口是否匯出 `POWERSHELL_ARGS`、`PowerShellToolOptions` 欄位集合、exports map 是否開放 `./dist`）。找不到 pi 套件時（可用 `NPS_PI_ROOT` 指定）標記為 SKIP。
  - 無 PowerShell 環境：確認工具仍可註冊，`exec` 回傳與內建版相同的錯誤訊息；找不到 PowerShell 執行檔時，需執行 pwsh 的項目皆標記為 SKIP，輸出分開統計 `passed`、`skipped`、`failed`。
- **`pi-agent/tests/trim-context/index.mjs`**：驗證 `context_with_system` hook 正確移除 `model` 與 `cwd` 區塊並保留其餘內容，且重複執行具冪等性。

執行測試：

```bash
npm run test:pi   # pi 擴充：native-powershell（53 項）＋ trim-context
```

環境需求：Node.js 22.6 以上（利用內建 TypeScript 型別剝離直接執行，不需編譯）。

## 封存測試

封存模組的回歸測試（含已封存的 OpenCode 插件與舊版修復層）與獨立執行方式見 [`archive/README.md`](../archive/README.md)。

---

# 封存模組歷史規格

- OpenCode v2 插件（`chat-trim-context`、`pwsh-profile-loader`）與升級驗證流程留存於 [`docs/archive/opencode-spec.md`](archive/opencode-spec.md)。
- 舊版環境修復層（`pi-agent/env-guard`、`opencode/env-guard`）的歷史設計、判準與根因分析（含 `MSYS_NO_PATHCONV` 閘門、暫存目錄處理、統計分類與未處理項目）留存於 [`docs/archive/spec-old.md`](archive/spec-old.md)。
