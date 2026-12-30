# OpenCode v2 封存插件技術規格（chat-trim-context、pwsh-profile-loader）

本文件保留已封存的 OpenCode v2 插件（[`archive/opencode/`](../../archive/opencode/)）的技術決策、行為條件、版本驗證與升級檢查流程。封存原因與獨立測試執行方式見 [`archive/README.md`](../../archive/README.md)。

---

## 1. chat-trim-context（OpenCode 插件）

- **封存原始碼**：[`archive/opencode/chat-trim-context/index.ts`](../../archive/opencode/chat-trim-context/index.ts)
- **封存測試**：[`archive/opencode/tests/chat-trim-context/index.mjs`](../../archive/opencode/tests/chat-trim-context/index.mjs)

### 成因

OpenCode 在 `chat` 模式下，每次發送給模型的系統提示都會附帶內建環境、日期與暫存目錄等描述，佔用額外上下文空間。

### 處理範圍與條件

插件於啟動時註冊 `context`、`compaction`、`generate` 三個 hook，僅針對 `chat` agent 生效：

- 讀取 `event.system` 中（`index > 0`）文字區塊附帶的結構化中繼資料 `part.metadata.experimental.instructions`，依穩定鍵名過濾掉 OpenCode 無原生開關可關閉的三項內建指令：`core/date`、`core/environment`、`core/temp-dir`，並將剩餘項目以 `\n\n` 重新拼接；若過濾後為空則整塊移除。
- 具備原生開關或條件觸發的項目不在此插件內攔截：`Model Identity`（`-opencode.prompt.identity`）與 `MCP guidance`（`core/mcp-guidance`，僅於該會話實際開放 MCP 工具時注入）交由 OpenCode 原生機制管理。
- 第一個文字區塊（OpenCode 用於放置 agent 系統提示）、非文字區塊與不含結構化 `instructions` 中繼資料的區塊一律保留不處理。
- 若 OpenCode 未提供 `ctx.session.hook`，插件直接略過註冊，不報錯也不執行任何動作。

### v2.7.0 狀態與封存原因（2026-12-30）

升級至 OpenCode v2.7.0 後核對 `packages/core/src/session/model-request.ts`、`packages/core/src/instructions/builtins.ts` 與 `packages/core/src/session/context-usage.ts`：

- **後端真實請求仍正常生效**：`SessionModelRequest.prepare` 仍會依序觸發 `context`、`compaction`、`generate` 三個 hook 並以改寫後的 `shaped.system` 發送給模型；`InstructionBuiltIns` 的三項內建指令鍵名（`core/date`、`core/environment`、`core/temp-dir`）均直接出現在 `part.metadata.experimental.instructions` 中。
- **前端「上下文詳情」面板與真實請求不同步**：OpenCode 2.7.0 桌面／網頁版的上下文詳情面板讀取 `/context/usage`（`context-usage.ts`），該端點直接讀取資料庫指令快照並硬編碼塞入 `IdentityPlugin.identity(...)`，**完全不執行 `session.hook("context")` 也不檢查 `-opencode.prompt.identity`**。因此啟用本插件時，前端面板仍會持續顯示已被移除的 `core/date`、`core/environment`、`core/temp-dir`（與 `-opencode.prompt.identity` 相同）。由於 `/context/usage` 沒有開放外部插件介面，本插件已移入封存。

### v2.4.2 驗證記錄（2026-12-01，二進位＋E2E）

- `ctx.session.hook` 存在；簽名新增第三個可選參數（依 `providerID` 過濾），雙參數呼叫不受影響。
- `context`、`compaction`、`generate` 三個觸發點與 `event.agent` 字串格式均未變動。
- E2E 驗證：載入插件後，`chat` agent 的模型請求系統提示不含環境段落；未載入插件的對照組則包含環境段落。

---

## 2. pwsh-profile-loader（OpenCode 插件）

- **封存原始碼**：[`archive/opencode/pwsh-profile-loader/index.ts`](../../archive/opencode/pwsh-profile-loader/index.ts)
- **封存測試**：[`archive/opencode/tests/pwsh-profile-loader/index.mjs`](../../archive/opencode/tests/pwsh-profile-loader/index.mjs)、[`archive/opencode/tests/packaging/index.mjs`](../../archive/opencode/tests/packaging/index.mjs)、[`archive/opencode/tests/upstream-drift/index.mjs`](../../archive/opencode/tests/upstream-drift/index.mjs)
- **歷史記錄**：[`docs/archive/PLAN.md`](PLAN.md)

### 成因

OpenCode 執行 shell 命令時固定帶入 `-NoProfile`（v2.2.6、v2.4.2、v2.7.0 均驗證相同），導致 pwsh 的個人設定（UTF-8 編碼、PATH 補充、Python 虛擬環境自動啟用等）無法生效。

### 實作方式與條件

OpenCode 的 `shell.create.before` hook 僅能修改命令字串，無法修改啟動參數。因此插件在命令前附加一段 794 字元的載入前綴，依 pwsh 原生順序依序載入四個 profile 檔（`AllUsersAllHosts`、`AllUsersCurrentHost`、`CurrentUserAllHosts`、`$PROFILE`），完成後再執行原命令。

實測確認的行為條件：

- profile 發生錯誤時，錯誤會以 pwsh 原生格式輸出，不中斷原命令執行。
- 重複經過 hook 時不會重複附加前綴；四個 profile 檔皆不存在時不執行任何動作。
- 權限評估看到的命令內容因版本而異：v2.2.6 在 hook 之前以原始命令進行權限判定；v2.4.2 起 `ShellTool.prepare` 移至 hook 之後，改以「前綴＋命令」進行評估。
- v2.2.6、v2.4.2 與 v2.7.0 均確認 OpenCode 在 hook 執行後才讀取 `event.command` 組裝 spawn 參數（v2.4.2 新增的 automation 路徑除外）。

### 開銷

每次命令增加約 0–1 ms（解析 794 字元前綴與檢查檔案存在），加上執行使用者 profile 的時間（本機量測約 90–102 ms，實際耗時取決於 profile 內容）。無需編譯或額外部署檔案。

### 已知差異

- **profile 中的 `exit` 會提前結束 pwsh**：前綴的 `catch` 僅攔截例外（`throw`），無法攔截 `exit`，與一般終端機載入 profile 的行為一致。
- **profile 的標準輸出會併入工具輸出**：例如 oh-my-posh 等初始化輸出會隨每次 shell 命令結果一併出現，屬原生行為。
- **automation 觸發的 shell 命令不載入 profile（v2.4.2 起）**：`Shell.create` 新增了 hook 後回調，automation 路徑會藉此將 `command`、`cwd`、`shell`、`timeout` 還原為原始值並剝除前綴。
- **權限與策略評估包含前綴（v2.4.2 起）**：詳見上方「實作方式與條件」。

---

## 3. OpenCode 升級驗證流程（若日後重新啟用）

若日後需重新啟用 OpenCode 插件，可依下列四層步驟確認成立條件：

1. **第 1 層（自動化二進位字面量檢查）**：執行 `node archive/opencode/tests/upstream-drift/index.mjs`（可用 `OC_DRIFT_ROOT` 指定 `@opencode/cli` 目錄），比對參數陣列 `["-NoLogo","-NoProfile","-NonInteractive","-Command",`、`@opencode/PluginHooks` 與 `"shell","create.before"`。
2. **第 2 層（插件載入確認）**：執行 `opencode plugin list` 確認插件列出。
3. **第 3 層（二進位機制核對）**：確認 `Shell.create` 仍在 `shell.create.before` 之後讀取 `event.command`，且 `SessionModelRequest.prepare` 仍觸發 `context`／`compaction`／`generate` hook。
4. **第 4 層（端對端驗證）**：於真實對話驗證 profile 載入與系統提示過濾結果。
