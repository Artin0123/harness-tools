# Archive — 封存模組與歷史修復層

本目錄存放已停用並封存的 Harness 外掛、擴充模組與歷史測試。

---

## 封存內容

### 1. `opencode/env-guard` (OpenCode)
- **封存原因**：OpenCode 已改用 PowerShell 執行環境，原本針對 MSYS Bash 的路徑修正與暫存目錄處理（`path`、`glob`、`patchText`、`workdir`）不再需要。
- **實作重點**：記錄了 OpenCode 在 Node/Bun 執行層下路徑受 host API 限制時的處理方式，相關設計與數據保留於 [`docs/archive/oc-env-guard-redesign.md`](../docs/archive/oc-env-guard-redesign.md)。

### 2. `pi-agent/env-guard` (pi)

- **封存原因**：pi 已改由現行的 `pi-agent/native-powershell` 提供原生 PowerShell 執行，原有 Bash 下的暫存路徑改寫與 cmd banner 偵測隨之停用。
- **實作重點**：記錄了透過 `cygpath -w /tmp` 取得暫存目錄、辨識互動式 `cmd.exe` Banner 與跨行程 PID 持久化統計的做法。
- **轉用 PWSH 後的複測記錄**：實測本機 pi 的 `resolveToCwd` 後，確認暫存路徑解析問題仍存在且不限於 Bash：`/tmp` 會解析為 `C:\tmp`；`$TEMP`、`$env:TEMP`、`%TEMP%` 不會展開，而是直接當成字面路徑在專案根目錄下建立同名資料夾（原 `env-guard` 的比對規則亦未涵蓋 `$env:TEMP`）。由於變數形式建立的資料夾位於專案內，透過 `git diff` 容易發現且不具破壞性，而 `/tmp` 在 PowerShell 語境下很少出現，因此不恢復此修復。PowerShell 下 `cmd //c` 進入互動模式回傳 exit 0 屬於指令語法錯誤，不另行介入；`MSYS_NO_PATHCONV` 偵測僅適用於 Bash 環境。

### 3. `opencode/pwsh-profile-shim` (OpenCode v2)
- **封存原因**：已被同目錄新增的 `pwsh-profile-loader` 取代。原方案透過 C# shim 執行檔（以內建 `csc` 編譯並部署至 `%LOCALAPPDATA%\opencode\pwshshim\`）移除 `-NoProfile`，每次呼叫約增加 ~17ms 的 CLR 啟動與雙行程開銷。檢查 v2.2.6 二進位後確認 spawner 是在 `shell.create.before` hook 執行完才讀取 `PH.command`（`trigger("shell","create.before",PH)` → `Pae(PH.shell, PH.command)`），因此改為純 hook 前置載入 `. $PROFILE`，免去額外行程與部署步驟。
- **實作重點**：包含 C# 5 的 Windows argv 重引號實作（無反斜線字面量，可直接內嵌於 JS template literal）、系統編譯器偵測、行程樹終止（`taskkill /T /F`）與直接子行程處理。對應的 11 項行為測試保留在 `archive/opencode/tests/shim/`。

### 4. `agy/agy-metrics-remote` (Antigravity CLI Remote Control)
- **封存原因**：因轉向本地 `agy --hub` 模式而封存。相較於雲端 Remote Control，本地 Hub 提供更多原生功能（如原生上下文用量指示器、不會自動建立新對話等），且走本地／區網連線較快、較穩定，可避免雲端隧道斷線問題。
- **實作重點**：零依賴 Python 本地遙測後端（`server.py`）與啟動輔助（`ensure_server.py`），包含 `conversations/*.db` Protobuf 解析、請求前額度追蹤、`ChainedAuth` 帳號偵測、`--open-remote` 日誌監聽跳轉，以及支援跨網域 iframe（`antigravity.google.com` ↔ `antigravity.static.usercontent.goog`）與 Google Trusted Types 的油猴腳本（`agy-metrics-overlay.user.js`）。

### 5. `opencode/chat-trim-context` (OpenCode v2)
- **封存原因**：OpenCode v2.7.0 桌面／網頁版前端的「上下文詳情」面板（`/context/usage`，`packages/core/src/session/context-usage.ts`）直接讀取資料庫指令快照並硬編碼塞入 `IdentityPlugin.identity(...)`，完全不執行 `session.hook("context")` 也不檢查 `-opencode.prompt.identity`。雖然本插件在後端真實模型請求中仍正常生效，但會造成前端面板顯示與實際送出的 Payload 不一致，且外部插件無法介入 `/context/usage`，因此在 OpenCode 上游修正面板同步前暫時封存停用。
- **實作重點**：透過 OpenCode 結構化中繼資料 `part.metadata.experimental.instructions` 依穩定鍵名移除 `chat` 模式下無原生開關的內建指令（`core/date`、`core/environment`、`core/temp-dir`），保留 `core/mcp-guidance` 與其餘項目。對應的 24 項行為測試保留在 `archive/opencode/tests/chat-trim-context/`。

### 6. `opencode/pwsh-profile-loader` (OpenCode v2)
- **封存原因**：主力工作流已轉回 `pi-web`（v0.23.0+ 已提供桌面／手機雙端輪次小地圖與 `trim-context` 前後端對齊）與 `agy --hub`，OpenCode 僅保留作備用方案，因此將僅存的 OpenCode 插件連同封裝／上游漂移測試一併移入封存。本插件本身機制於 OpenCode v2.7.0 實測仍完全正常，未來若需回鍋可直接從 `archive/opencode/` 移回啟用。
- **實作重點**：於 `shell.create.before` hook 在 `pwsh.exe`／`powershell.exe` 命令前附加四層 `$PROFILE` 載入前綴，繞過 OpenCode 寫死的 `-NoProfile` 旗標。對應測試保留於 `archive/opencode/tests/pwsh-profile-loader/`（20 項）、`archive/opencode/tests/packaging/`（11 項）與 `archive/opencode/tests/upstream-drift/`（3 項）。

**已刪除模組**：`cmdc-mods` 全系列（`env-guard`、`system-prompt`、`disable-tools`）。該系列當時針對多項轉換層問題逐一修補，涵蓋面廣且與現行架構差異大，已直接刪除不保留程式碼；歷史規格仍留存於 [`docs/archive/spec-old.md`](../docs/archive/spec-old.md)。

---

## 測試執行

封存程式碼與回歸測試仍可獨立執行，不列入現行 `package.json` 的 scripts。需驗證歷史行為時，可在專案根目錄以 Node 直接執行：

```bash
node archive/pi-agent/tests/env-guard/index.mjs            # pi env-guard（48 項）
node archive/opencode/tests/env-guard/index.mjs            # oc env-guard（110 項）
node archive/opencode/tests/chat-trim-context/index.mjs    # oc chat-trim-context（24 項）
node archive/opencode/tests/pwsh-profile-loader/index.mjs  # oc pwsh-profile-loader（20 項）
node archive/opencode/tests/packaging/index.mjs            # oc packaging（11 項）
node archive/opencode/tests/upstream-drift/index.mjs       # oc upstream-drift（3 項）
```

`pwsh-profile-shim` 的行為測試（11 項）位於 `archive/opencode/tests/shim/`，同樣以 Node 直接執行；`agy-metrics-remote` 的單元測試以 Python 執行：

```bash
python -m unittest discover -s archive/agy/agy-metrics-remote -p "test_*.py" -v
```

---

## 相關文件

- [`docs/bash-vs-pwsh.md`](../docs/bash-vs-pwsh.md) — Windows 終端機評測與計分，改用 PowerShell 的評估依據。
- [`docs/archive/opencode-spec.md`](../docs/archive/opencode-spec.md) — 封存 OpenCode v2 插件（`chat-trim-context`、`pwsh-profile-loader`）的技術規格與升級驗證流程。
- [`docs/archive/spec-old.md`](../docs/archive/spec-old.md) — 封存環境修復層的歷史技術規格書。
- [`docs/spec.md`](../docs/spec.md) — 現行模組技術規格書。
- [`docs/archive/`](../docs/archive/) — 歷史設計與移植記錄。

