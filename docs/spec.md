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

pi 內建的 `createPowerShellTool` 將啟動參數固定寫於 `dist/utils/shell.js` 的 `POWERSHELL_ARGS`（v1.5.2、v1.6.0、v1.7.0 均驗證相同；v1.7.0 雖將執行引擎重構為共用的 `createLocalShellOperations` 並抽離 `waitForChildProcess`，但常數內容、UTF-8 前綴、5.1 結束碼後綴、結束寬限與逾時上限皆未變動，亦無設定項可調整）：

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

直接深層匯入 `dist/core/tools/bash.js` 會觸發 `ERR_PACKAGE_PATH_NOT_EXPORTED`（v1.7.0 複驗 `package.json` 的 `exports` 仍僅開放 `.` 與 `./rpc-entry`）。入口匯出的 `createLocalPowerShellOperations` 內部直接呼叫 `getPowerShellConfig()` 注入原始旗標，因此無法直接委派。

### 替代方案評估與停用條件（v1.7.0 驗證）

在現有公開介面下，替換 `operations` 為影響範圍最小的做法。v1.7.0 曾評估其餘替代方案：

- **上游設定項**：目前不存在。settings 的工具設定僅支援啟用或停用；`shellPath` 僅供 bash 工具使用；`PowerShellToolOptions` 與 `spawnHook` 皆無法修改啟動參數。
- **修改共享常數**：`POWERSHELL_ARGS` 未匯出，`getPowerShellConfig()` 每次皆回傳陣列複本；深層匯入受限於 `exports` 定義。
- **委派 `createLocalPowerShellOperations`**：該函式會直接帶入原始旗標且無參數可覆寫。
- **比照 `pwsh-profile-loader` 加入命令前綴**：無法移除 `-ExecutionPolicy Bypass`，且會改動原始命令字串。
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

測試搜尋本機 pi 套件的順序為：環境變數 `NPS_PI_ROOT`、`npm` 全域前綴（`npm_config_global_prefix` 或 `%APPDATA%\npm`）、Node 執行檔向上四層的 `node_modules` 與 `bin\node_modules`、以及專案本地 `node_modules`，並以根目錄存在 `package.json` 過濾 `@earendil-works` 下的 npm 暫存目錄。比對檢查僅在測試階段執行，不增加執行期開銷；比對失敗代表複本與本機 pi 版本存在差異，不一定表示執行輸出異常。

### 已知差異

- **子行程 PID 登記表**：內建版會透過 `utils/shell.js` 內部的 `trackDetachedChildPid` 登記子行程，供 pi 收到 SIGTERM／SIGHUP 或崩潰時呼叫 `killTrackedDetachedChildren` 一併清理。該登記表未對外匯出，擴充亦不額外攔截程序訊號以免與 pi 本體衝突。若 pi 本體在指令執行中遭訊號終止，擴充啟動的子行程樹不會由 pi 清理；逾時與取消路徑則由擴充自行以 `detached: true` 呼叫 `taskkill` 處理，不受影響。
- **預設環境變數**：內建版在呼叫端未傳入 `env` 時會改用未匯出的 `getShellEnv()`（會在 PATH 前補上 `.pi/agent/bin`）。pi 本體呼叫時皆會提供 `env`（經由 `resolveSpawnContext` 組裝），僅於 pi 本體外直接呼叫擴充時會有此差異。
- **工具建立選項**：擴充僅轉交 `operations`，未轉交 `exposeSessionEnvironment`、`spawnHook`、`commandPrefix`。pi 本體建立工具時預設不傳入這些選項，僅於外部程式自訂選項時會有差異。
- **UTF-8 前綴複本**：因 `UTF8_OUTPUT_PREFIX` 未匯出，擴充維護字串複本，需透過升級後的測試比對同步。
- **逾時錯誤的提前結束附註**：內建版使用未匯出的 `ShellTimeoutError`（含 `shellExit` 欄位），當 shell 已結束但背景行程仍持續輸出時，工具層會附加提前結束說明（上游 #11613）。擴充拋出純文字 `timeout:<seconds>`，工具層仍可正常辨識逾時，僅缺少該段附註。
- **預設工作目錄**：擴充載入時以 `process.cwd()` 建立工具；若在同一 pi 程序內切換 session 工作目錄（如 `/resume`），擴充的預設工作目錄不會自動更新。

---

## 2. chat-trim-context（OpenCode 插件，已暫時封存）

- **封存原始碼**：[`archive/opencode/chat-trim-context/index.ts`](../archive/opencode/chat-trim-context/index.ts)
- **封存測試**：[`archive/opencode/tests/chat-trim-context/index.mjs`](../archive/opencode/tests/chat-trim-context/index.mjs)
- **封存說明**：見 [`archive/README.md`](../archive/README.md) §5。

### 成因

OpenCode 在 `chat` 模式下，每次發送給模型的系統提示都會附帶一段環境描述，佔用額外上下文空間。

### 處理範圍與條件

插件於啟動時註冊 `context`、`compaction`、`generate` 三個 hook，僅針對 `chat` agent 生效：

- 讀取 `event.system` 中（`index > 0`）文字區塊附帶的結構化中繼資料 `part.metadata.experimental.instructions`，依穩定鍵名過濾掉 OpenCode 無原生開關可關閉的三項內建指令：`core/date`、`core/environment`、`core/temp-dir`，並將剩餘項目以 `\n\n` 重新拼接；若過濾後為空則整塊移除。
- 具備原生開關或條件觸發的項目不在此插件內攔截：`Model Identity`（`-opencode.prompt.identity`）與 `MCP guidance`（`core/mcp-guidance`，僅於該會話實際開放 MCP 工具時注入）交由 OpenCode 原生機制管理。
- 第一個文字區塊（OpenCode 用於放置 agent 系統提示）、非文字區塊與不含結構化 `instructions` 中繼資料的區塊一律保留不處理。
- 若 OpenCode 未提供 `ctx.session.hook`，插件直接略過註冊，不報錯也不執行任何動作。

### v2.7.0 狀態與暫時停用建議（2026-12-30）

升級至 OpenCode v2.7.0 後核對 `packages/core/src/session/model-request.ts`、`packages/core/src/instructions/builtins.ts` 與 `packages/core/src/session/context-usage.ts`：

- **後端真實請求仍正常生效**：`SessionModelRequest.prepare` 仍會依序觸發 `context`、`compaction`、`generate` 三個 hook 並以改寫後的 `shaped.system` 發送給模型；`InstructionBuiltIns` 的三項內建指令鍵名（`core/date`、`core/environment`、`core/temp-dir`）均直接出現在 `part.metadata.experimental.instructions` 中。
- **前端「上下文詳情」面板與真實請求不同步（暫不建議啟用）**：OpenCode 2.7.0 桌面／網頁版的上下文詳情面板讀取 `/context/usage`（`context-usage.ts`），該端點直接讀取資料庫指令快照並硬編碼塞入 `IdentityPlugin.identity(...)`，**完全不執行 `session.hook("context")` 也不檢查 `-opencode.prompt.identity`**。因此啟用本插件時，前端面板仍會持續顯示已被移除的 `core/date`、`core/environment`、`core/temp-dir`（與 `-opencode.prompt.identity` 相同）。由於 `/context/usage` 沒有開放外部插件介面，在 OpenCode 上游修正此問題前，**若重視前端顯示與實際 Payload 一致，建議暫時不要啟用本插件**。

### v2.4.2 再驗證（2026-12-01，二進位＋E2E）

升級至 OpenCode v2.4.2 後重新核對二進位與真實對話，所有前提皆成立：

- `ctx.session.hook` 仍存在；簽名新增第三個可選參數（依 `providerID` 過濾），既有的雙參數呼叫不受影響。
- `context`、`compaction`、`generate` 三個觸發點與 `event.agent` 字串格式均未變動。
- `event.system` 仍為文字區塊陣列；環境描述改由獨立的 instruction 服務渲染，與日期（`Today's date:`）及遠端機器列表各成段落並以空行分隔，兩句開頭字串維持不變。
- E2E 驗證：載入插件後，`chat` agent 的模型請求系統提示不含環境段落但保留日期段落；未載入插件的對照組則包含環境段落。

---

## 3. pwsh-profile-loader（OpenCode 插件）

- **原始碼**：[`opencode/pwsh-profile-loader/index.ts`](../opencode/pwsh-profile-loader/index.ts)
- **測試**：[`opencode/tests/pwsh-profile-loader/index.mjs`](../opencode/tests/pwsh-profile-loader/index.mjs)
- **歷史記錄**：[`docs/archive/PLAN.md`](archive/PLAN.md)

### 成因

OpenCode 執行 shell 命令時固定帶入 `-NoProfile`，導致 pwsh 的個人設定（UTF-8 編碼、PATH 補充、Python 虛擬環境自動啟用等）無法生效。

### 實作方式與條件

OpenCode 的 `shell.create.before` hook 僅能修改命令字串，無法修改啟動參數。因此插件在命令前附加一段 794 字元的載入前綴，依 pwsh 原生順序依序載入四個 profile 檔（`AllUsersAllHosts`、`AllUsersCurrentHost`、`CurrentUserAllHosts`、`$PROFILE`），完成後再執行原命令。

實測確認的行為條件：

- profile 發生錯誤時，錯誤會以 pwsh 原生格式輸出，不中斷原命令執行。
- 重複經過 hook 時不會重複附加前綴；四個 profile 檔皆不存在時不執行任何動作。
- 權限評估看到的命令內容因版本而異：v2.2.6 在 hook 之前以原始命令進行權限判定；v2.4.2 起 `ShellTool.prepare` 移至 hook 之後，改以「前綴＋命令」進行評估。以萬用字元為主的權限規則不受影響，但對命令開頭敏感的精確規則需於升級時確認。
- v2.2.6 與 v2.4.2 均確認 OpenCode 在 hook 執行後才讀取 `event.command` 組裝 spawn 參數（v2.4.2 新增的 automation 路徑除外，見下方已知差異）。

### 開銷

每次命令增加約 0–1 ms（解析 794 字元前綴與檢查檔案存在），加上執行使用者 profile 的時間（本機量測約 90–102 ms，實際耗時取決於 profile 內容）。無需編譯或額外部署檔案。

### 已知差異

- **profile 中的 `exit` 會提前結束 pwsh**：前綴的 `catch` 僅攔截例外（`throw`），無法攔截 `exit`，與一般終端機載入 profile 的行為一致。
- **profile 的標準輸出會併入工具輸出**：例如 oh-my-posh 等初始化輸出會隨每次 shell 命令結果一併出現，屬原生行為。
- **automation 觸發的 shell 命令不載入 profile（v2.4.2 起）**：`Shell.create` 新增了 hook 後回調，automation 路徑會藉此將 `command`、`cwd`、`shell`、`timeout` 還原為原始值並剝除前綴。此行為位於 OpenCode 本體且在 hook 之後，插件無法介入，表現與未安裝插件時相同。
- **權限與策略評估包含前綴（v2.4.2 起）**：詳見上方「實作方式與條件」。

---

## 4. OpenCode 升級驗證流程

OpenCode 升級時可依下列四層步驟確認兩個插件的成立條件是否變動（參考 2026-12-01 由 v2.2.6 升至 v2.4.2 的驗證記錄）。第 1 層已整合進 `npm run test:oc`（[`opencode/tests/upstream-drift/index.mjs`](../opencode/tests/upstream-drift/index.mjs)），第 2 至 4 層為手動檢查。

### 第 1 層：二進位字面量檢查（自動化）

針對本機安裝的 OpenCode 二進位搜尋跨版本穩定的字面量：

- 參數陣列 `["-NoLogo","-NoProfile","-NonInteractive","-Command",`：存在表示 `-NoProfile` 行為仍在；若消失則需重新評估 `pwsh-profile-loader` 是否仍需保留。
- 兩句環境描述開頭字串（直接從插件原始碼讀取比對）：偵測 OpenCode 是否修改提示詞文字。
- `@opencode/PluginHooks` 與 `"shell","create.before"`：確認 hook 機制與事件名稱是否仍在，若消失需進入第 3 層人工檢查。

結果會標示比對到的 OpenCode 版本；找不到本機安裝時標記為 SKIP（可用 `OC_DRIFT_ROOT` 指定 `@opencode/cli` 套件目錄）。

### 第 2 層：插件載入確認

執行 `opencode plugin list`，確認兩個插件均有列出。若列表為空，通常是設定檔中的路徑失效（例如 2026-12-01 曾因 `oc-plugins/` 改名為 `opencode/` 導致插件未載入）；修正設定後執行 `opencode reload` 套用。

### 第 3 層：二進位機制核對（人工）

OpenCode 二進位內含低偏移的 bytecode 字串表與高偏移的 minified bundle。使用 `rg -a --byte-offset` 定位第 1 層字面量（重複出現時取高偏移處）並檢視上下文：

- `Shell.create`：`trigger("shell","create.before",…)` 之後才讀取 `event.command`／`event.shell` 組裝 spawn 參數；主工具路徑未還原 command；確認 automation 路徑的還原行為是否變動。
- `ShellTool.prepare`：確認權限評估輸入為原始命令或改寫後命令。
- `PluginHooks` registry：確認同一事件物件依序傳入各 hook 後原樣回傳。
- session hook：確認 `context`／`compaction`／`generate` 觸發點、`event.agent` 型別、system 區塊佈局與開頭字串皆未變動。
- 插件 API：確認 `ctx.session.hook`／`ctx.shell.hook` 未新增必填參數。

### 第 4 層：端對端驗證（真實對話）

- **前綴驗證**：於 shell 工具執行 `[Environment]::GetCommandLineArgs()`，確認命令列為 `-NoProfile -Command <794 字元前綴><原命令>`，且 profile 定義的函式（如 `Auto-Activate-Venv`）可正常呼叫。
- **automation 對照**：確認同一個 profile 函式於 automation shell 命令中的狀態。
- **chat-trim 驗證**：於 `chat` agent 新對話確認模型收到的系統提示不含環境段落但保留日期段落（並與未載入插件時對照）。

驗證完成後僅更新本文件與 [`docs/archive/PLAN.md`](archive/PLAN.md) §9 的版本記錄，不於插件原始碼註解中記錄版本號。

---

## 5. trim-context（pi 擴充）

- **原始碼**：[`pi-agent/trim-context/index.ts`](../pi-agent/trim-context/index.ts)
- **測試**：[`pi-agent/tests/trim-context/index.mjs`](../pi-agent/tests/trim-context/index.mjs)

---

# 測試

測試程式與插件目錄分開存放，手動複製插件目錄安裝時不會夾帶測試檔案。

## 現行測試項目

- **`pi-agent/tests/native-powershell/index.mjs`**（50 項檢查）：實際執行 pwsh 驗證啟動與結束行為：
  - 啟動參數：確認保留 `-NonInteractive` 與 UTF-8 前綴，移除 `-NoProfile`、`-ExecutionPolicy`、`Bypass`，命令列與直接啟動 pwsh 一致。
  - 參數過濾單元測試：確認內建五個參數過濾後僅剩 `-NonInteractive -Command`，其餘未知參數原樣保留（不需 pwsh 即可執行）。
  - 離開碼與環境變數：確認離開碼原樣回傳，呼叫端傳入的 `env` 正確傳遞給子行程。
  - 背景子行程處理：涵蓋 `Start-Process -NoNewWindow` 與 `cmd /c start /b`，確認背景行程持有繼承的輸出管道時仍於一秒內返回。
  - 逾時、取消與工作目錄：驗證檢查順序、逾時上限、錯誤訊息與工作目錄不存在時的錯誤回報。
  - 非互動行為：驗證 `$Host.UI.PromptForChoice`、`Get-Credential`、`Read-Host` 均立即回傳錯誤而不阻塞。
  - 套件結構：`pi.extensions` 指向的檔案存在，且 `package.json` 不含外部相依欄位。
  - 編碼輸出：確認字碼頁為 65001 且中文輸出正確（不依賴 profile）。
  - Windows PowerShell 5.1（系統有安裝時執行，否則 SKIP）：驗證重導向原生 stderr 且結束碼為 0 時回傳 0，以及明確 `exit 2` 不受後綴覆蓋。
  - 上游比對與結構檢查：以本機 pi 的 `createPowerShellTool` 建立工具執行真實命令，並比對 `dist` 中的 `POWERSHELL_ARGS`、`UTF8_OUTPUT_PREFIX`、`WINDOWS_POWERSHELL_EXIT_SUFFIX`、`EXIT_STDIO_GRACE_MS`、`MAX_TIMEOUT_MS`；同時檢查三項上游介面條件（入口是否匯出 `POWERSHELL_ARGS`、`PowerShellToolOptions` 欄位集合、exports map 是否開放 `./dist`）。找不到 pi 套件時（可用 `NPS_PI_ROOT` 指定）標記為 SKIP。
  - 無 PowerShell 環境：確認工具仍可註冊，`exec` 回傳與內建版相同的錯誤訊息；找不到 PowerShell 執行檔時，需執行 pwsh 的項目皆標記為 SKIP，輸出分開統計 `passed`、`skipped`、`failed`。
- **`opencode/tests/packaging/index.mjs`**（22 項檢查）：檢查 `package.json` 與插件原始碼：
  - `package.json` 不宣告外部依賴欄位、`main` 指向的檔案存在、名稱以 `opencode-` 開頭。
  - 原始碼不從 `@opencode/plugin` 匯入。兩支插件僅需 `define` 函式（功能為原樣回傳插件物件），改以本地宣告可避免 npm 安裝時連帶下載 OpenCode 完整依賴（實測由 273 個套件／168 MB 降至 1 個套件／42 KB）。
  - 匯出的插件物件包含 `id` 與 `setup` 欄位。
- **`opencode/tests/chat-trim-context/index.mjs`**（30 項檢查）：直接以 Node 載入插件執行 `setup()`：
  - 驗證 `context`、`compaction`、`generate` 三個 hook 皆有註冊；缺少 `ctx.session.hook` 時安全返回且不註冊。
  - 分別呼叫三個 hook，驗證兩句環境開頭段落無論獨立成塊、夾雜於其他段落中或後方僅剩空白時皆會被移除；其餘段落、首個區塊、非文字區塊與非 `chat` agent 均維持原樣。
  - 逐字比對原始碼中的兩句環境開頭字串。
- **`opencode/tests/pwsh-profile-loader/index.mjs`**（20 項檢查）：分兩層驗證實際執行行為：
  - 第一層（hook 行為）：確認僅對 `pwsh` 與 `powershell` 附加前綴，不處理 `bash`、非字串或純空白命令，不重複附加前綴，依序檢查四個 profile 檔，出錯時沿用 pwsh 原生錯誤格式，缺少 hook API 時不動作。
  - 第二層（真實 pwsh 執行）：移除環境變數 PATH 中的 git 後由 profile 補回以驗證 profile 載入；另驗證離開碼原樣回傳、無 profile 檔時不報錯、profile 發生錯誤時錯誤輸出至 stderr 且原命令照常執行、profile 定義的變數與函式於命令中可用。
- **`opencode/tests/upstream-drift/index.mjs`**（5 項檢查）：對應第 4 節第 1 層，比對本機 OpenCode 二進位中的參數陣列、兩句環境開頭字串、`@opencode/PluginHooks` 與 `"shell","create.before"`。找不到本機安裝時（可用 `OC_DRIFT_ROOT` 指定）標記為 SKIP。

執行測試：

```bash
npm run test:pi   # pi 擴充：native-powershell、trim-context
npm run test:oc   # OpenCode 插件：packaging（22 項）＋ chat-trim-context（30 項）＋ pwsh-profile-loader（20 項）＋ upstream-drift（5 項）
```

環境需求：Node.js 22.6 以上（利用內建 TypeScript 型別剝離直接執行，不需編譯）。

## 封存測試

封存模組的回歸測試（含已停用的 `pwsh-profile-shim` 11 項測試）與執行方式見 [`archive/README.md`](../archive/README.md)。

---

# 封存模組歷史規格

舊版環境修復層（`pi-agent/env-guard`、`opencode/env-guard`）的歷史設計、判準與根因分析（含 `MSYS_NO_PATHCONV` 閘門、暫存目錄處理、統計分類與未處理項目）留存於 [`docs/archive/spec-old.md`](archive/spec-old.md)。
