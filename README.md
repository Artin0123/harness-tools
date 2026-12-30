# harness-tools

Coding Agent 的環境修復工具集，Windows 上以原生 PowerShell 為目標，不使用 Git Bash。

本專案用於修正各 Harness 的預設啟動參數或前置處理對指令執行的干擾，讓原本正確的語法能在目標環境正常運作。安裝方式與開銷說明見本文件；技術決策、實測數據與已知差異見 [`docs/spec.md`](docs/spec.md)；通用開發原則見 [`AGENTS.md`](AGENTS.md)。

## 工具一覽

### native-powershell（pi 擴充）

- **用途**：pi 內建的 `powershell` 工具固定帶入 `-NoProfile -ExecutionPolicy Bypass`，導致 `$PROFILE` 不會載入，並繞過系統的腳本執行原則。此擴充會移除這兩個旗標，讓 profile 正常載入並遵循系統執行原則；其餘行為（UTF-8 編碼前綴、逾時與取消判定、結束碼、錯誤訊息與輸出）均與內建工具一致。
- **開銷**：每次呼叫會多出載入 `$PROFILE` 的時間，實際耗時取決於 profile 內容（空 profile 幾乎無額外耗時，載入 oh-my-posh 或大量模組時可能多出數百毫秒；本機實測中位數從 341 ms 增至 443 ms，約多 102 ms）。profile 產生的輸出與錯誤訊息也會一併顯示在工具輸出中。
- **限制**：由於 pi 內建的子行程 PID 登記表未對擴充開放，若 pi 主行程遭強制終止（非逾時或取消），擴充啟動的子行程樹不會由 pi 自動清理。此外，擴充複製了內建版的部分常數與命令前綴，pi 升級後不會自動同步，升級後可執行 `npm run test:pi` 與本機安裝的 pi 比對差異。
- **需求**：Windows 上的 PowerShell 7 或 Windows PowerShell 5.1、pi ≥ 0.84.3，且 `powershell` 工具需處於啟用狀態。

### trim-context（pi 擴充）

- **用途**：移除系統提示中的 `<model>` 與 `<cwd>` 區塊，保留其餘內容。

### pwsh-profile-loader（OpenCode 插件）

- **用途**：OpenCode 執行 shell 命令時固定帶入 `-NoProfile`，使 pwsh 的 profile 設定（如 UTF-8 編碼、PATH 補充、Python 虛擬環境啟用等）無法生效。此插件在命令前自動載入 profile，讓相關設定生效且不改動原命令內容。
- **開銷**：每道命令前附加一段 794 字元的載入前綴，並增加執行 profile 的時間；profile 的輸出也會出現在工具輸出中。
- **需求**：OpenCode ≥ 2.2.5。
- **封存插件**：原 `opencode/chat-trim-context` 因 OpenCode 2.7.0 前端「上下文詳情」面板（`/context/usage`）不執行 `session.hook` 導致前后端不同步，已暫時封存至 [`archive/opencode/chat-trim-context/`](archive/opencode/chat-trim-context/)，詳見 [`archive/README.md`](archive/README.md)。

### agy-metrics（Antigravity CLI 插件）

- **用途**：`agy --hub` 原生未顯示快取命中率、耗時、純串流速度（`tok/s`）、輪次明細與即時額度扣減，且每次啟動 `#t=<token>` 都會變動。本插件以零外部依賴的 Python 3 標準庫提供 `agy --hub` 單檔啟動器、固定網址跳轉入口（`http://127.0.0.1:4789`）與本地遙測後端，搭配 Tampermonkey 油猴腳本（另為無前置 hook 的自定義 `.md` 代理補齊 `/compact` 與 `/goal`），支援原生 `$env:ANTIGRAVITY_CDE = "true"` 區網／手機連線。詳見 [`agy/agy-metrics/README.md`](agy/agy-metrics/README.md)。

### agy-tools（Antigravity CLI 輔助腳本）

針對 Google Antigravity CLI (`agy`) 的憑證提取、環境同步（代理與輔助腳本）、Schema 抓包與 Token 稽核腳本（包含 `get-token.ps1`、`sync-setup.ps1`、`audit_tokens.py`），詳見 [`agy/README.md`](agy/README.md)。

## 安裝

每個 Harness 皆提供「套件安裝」與「手動複製」兩種方式。

### 1. pi：native-powershell、trim-context

`native-powershell` 使用 `createPowerShellTool`、`getPowerShellConfig` 與 `PowerShellOperations`，這三個介面自 pi 0.84.3 起提供（npm 上較舊的 0.74.0 未匯出 powershell 相關介面）。

```bash
# 在儲存庫根目錄擇一安裝（Pi Web 可直接填入對應目錄的絕對路徑）
pi install ./pi-agent/native-powershell
pi install ./pi-agent/trim-context

# 一次安裝兩個擴充
pi install git:github.com/Artin0123/harness-tools

# 手動安裝：複製到全域擴充目錄
cp -r pi-agent/native-powershell ~/.pi/agent/extensions/
cp -r pi-agent/trim-context ~/.pi/agent/extensions/
```

若僅安裝全域 `@agegr/pi-web` 而無獨立的 `pi` 指令，可在 PowerShell 中直接呼叫 Pi Web 隨附的 `pi.ps1`（以 `npm root -g` 取得全域套件目錄，再用 `&` 執行）：

```powershell
$pi = Join-Path (npm root -g) "@agegr\pi-web\node_modules\.bin\pi.ps1"

# 從 Git 安裝整包，可在任意目錄執行
& $pi install git:github.com/Artin0123/harness-tools
& $pi list
```

整包安裝後，可用 `& $pi config` 個別啟用或停用擴充。若要獨立安裝與移除，改在本機儲存庫根目錄擇一執行：

```powershell
& $pi install ./pi-agent/native-powershell
& $pi install ./pi-agent/trim-context
```

安裝 `native-powershell` 後的注意事項：

- 確認 `powershell` 工具在啟用清單中（`defaultTools` 或 `--tools` 參數）。擴充透過取代同名工具運作，若該工具未啟用則不會生效。
- 執行 `pi list`（或 `& $pi list`）確認擴充已列於清單中。
- 不需額外設定編碼；擴充沿用內建工具的 UTF-8 前綴指令，安裝後即可正常顯示非 ASCII 輸出。

移除時將原指令的 `install` 改為 `remove`，例如 `& $pi remove ./pi-agent/trim-context`。

### 2. OpenCode：pwsh-profile-loader

```bash
# 指令安裝（推薦）
opencode plugin add "github:Artin0123/harness-tools#master::path:opencode/pwsh-profile-loader"

# 手動安裝：複製整個目錄到全域外掛位置
cp -r opencode/pwsh-profile-loader ~/.config/opencode/plugins/
```

確認與更新：`opencode plugin list`、`opencode plugin update pwsh.profile-loader`。移除：`opencode plugin remove pwsh.profile-loader`。

### 3. agy：agy-metrics（插件）

```powershell
agy plugin install https://github.com/Artin0123/harness-tools/tree/master/agy/agy-metrics
```

執行 `server.py` 即自動啟動 `agy --hub` 並提供固定入口 `http://127.0.0.1:4789`（支援 `$env:ANTIGRAVITY_CDE = "true"`、`$env:AGY_CLI_DISABLE_AUTO_UPDATE = "true"` 與 `$env:AGY_METRICS_OPEN_BROWSER = "1"`，詳細指令與 VS Code 快捷鍵範例見 [`agy/agy-metrics/README.md`](agy/agy-metrics/README.md)）。

### 5. agy：其他輔助腳本

認證腳本無需下載至本機，可在終端機直接執行；抓包與稽核腳本的使用方式與完整參數詳見 [`agy/README.md`](agy/README.md)：

```powershell
# 取得 access token 到剪貼簿（iframe / 嵌入視窗連線）：
pwsh -Command "irm https://raw.githubusercontent.com/Artin0123/harness-tools/master/agy/get-token.ps1 | iex"
```

## 測試

```bash
npm run test:pi   # pi 擴充的測試
npm run test:oc   # OpenCode 插件的測試（packaging + pwsh-profile-loader + chat-trim-context）
```

測試項目、涵蓋範圍與執行環境需求（Node.js 22.6 以上）記在 [`docs/spec.md`](docs/spec.md) 的「測試」一節。

## 相關文件

- [`AGENTS.md`](AGENTS.md)：通用開發原則與檢查清單。
- [`docs/spec.md`](docs/spec.md)：各模組的技術決策、成立條件、實測數據與已知差異。
- [`docs/bash-vs-pwsh.md`](docs/bash-vs-pwsh.md)：Windows 終端機評測與計分，PowerShell 與 Bash 取捨的依據。
- [`archive/README.md`](archive/README.md)：封存模組說明。
- [`docs/archive/spec-old.md`](docs/archive/spec-old.md)、[`docs/archive/PLAN.md`](docs/archive/PLAN.md)：封存模組的歷史規格與量測日誌。
