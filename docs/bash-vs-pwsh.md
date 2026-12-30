# Windows 終端機比較：pwsh、Git Bash 與 `MSYS_NO_PATHCONV`

## 摘要

比較三種已套用設定檔的終端機環境：

1. **pwsh（含 `$PROFILE`）**：維持現有 `$PROFILE` 設定。
2. **bash（含 `.bashrc`，`MSYS_NO_PATHCONV` 未設定／等同 `=0`）**：啟用 MSYS 自動路徑轉換。
3. **bash（含 `.bashrc`，`MSYS_NO_PATHCONV=1`）**：關閉 MSYS 自動路徑轉換（原現況）。

兩種 Shell 各自有慣用寫法（pwsh 使用 `$env:TEMP`、`[IO.File]::WriteAllText`、here-string；bash 使用 `$TMPDIR`、`printf`、heredoc、`/dev/null`）。評估僅計算各 Shell 使用自身語法時會遇到的問題，不跨語法交叉扣分。

結論如下：

- **pwsh 表現優於 bash**：pwsh 的問題多在解析階段即報錯且訊息明確；bash 較常出現 exit 0 的靜默異常並在工作目錄或非預期位置建立檔案，後者無法透過 `.bashrc` 修復。
- **在套用同一份 `.bashrc` 修復後，`=0` 比 `=1` 高 0.5 分**：差距來自三個無法以機械方式修復的項目（資料參數、POSIX 路徑參數、環境變數前綴）。若實際使用場景以 `/owner/repo` 這類 ID 作為參數為主，則 `=1` 仍較有利（條件見第 5 節）。
- **`.bashrc` 適合加入的修復僅有三段**：`TMPDIR` 設定、`cmd` 函式與具名工具的 argv 層旗標包裝。其餘替代方案（`MSYS2_ARG_CONV_EXCL`、輸入端 lexer、移除 `where` 別名等）經評估後不採用，理由見第 8 節。

---

## 1. 方法與計分

### 測試方式

- 將 `record/pwsh-1/2`、`record/bash-1/2` 四份記錄中的指令原樣各執行一次，不修改指令、不略過 profile。每題皆為獨立行程，關閉 stdin，逾時設定 20 至 45 秒。
- 兩邊以各自慣用寫法正確完成的任務不扣分：
  - pwsh：`$env:TEMP`、`[IO.File]::WriteAllText`、`Set-Content -LiteralPath`、here-string 管線傳入 `python -`、中文參數與中文 stdin、`> nul`、未加引號的 Windows 路徑重導。
  - bash：`printf`、`cat`、heredoc、`tee`、`/dev/null`、中文參數與中文檔名。
- bash 的 `-c` 與 `-l` 行為不同：`-c` 時 `$TMPDIR` 為空，`-l` 時為 `/tmp`。記錄皆使用 `-c`，因此 `TMPDIR` 相關結論以 `-c` 為準。
- 對照 MSYS 轉換行為時，以 `env` 移除 `BASH_ENV` 與 `MSYS_NO_PATHCONV`，避免 `.bashrc` 重新載入設定。
- 測試環境：Git for Windows 2.56.0.4、pwsh 7.6.9（pwsh 的 console 與 `$OutputEncoding` 均為 UTF-8 / 65001）。

### 計分規則

以「預期正確」為基準（0 分），僅計算偏離程度，每階段扣 0.5 分：

| 狀態 | 偏離階段 | 分數 |
| --- | --- | --- |
| ✅ 正確 | 0 | 0 |
| ⚠️ 顯示具體錯誤，可依訊息修正 | 1 | −0.5 |
| ❌ 靜默失敗（含 exit 0 的假成功、超時） | 2 | −0.5×2 |
| 💥 額外傷害：建立或刪除非預期檔案、寫入非預期位置、終止非預期行程等（不論是否有錯誤訊息皆計此分） | 3 | −0.5×3 |

- **修復加分** = `0.5 × 修復跨越的階段數 × 覆蓋率 c`。例如從 ❌ 修成 ✅ 為 2 階段（最多 +0.5×2）；若僅涵蓋 10/1000 的寫法，則乘以 10/1000。
- **副作用**：原本正常的流程被改成報錯，扣 0.5。
- **同機制變體合併**：屬同一失敗機制的寫法變體僅計為一個項目，取最嚴重狀態。
- **開放集合限制**：若修復需窮盡 bash 語法（開放集合），誤修會破壞合法語法、保守處理則漏修持續增加，不予採用（視為負無限）。
- 錯誤訊息中出現轉換後字樣仍計為 ⚠️，因程式確實收到該值；若將此類計為 ❌，`=1` 相對 `=0` 會更有利。
- `cmd` 函式的覆蓋率 `c` 與具名工具包裝的覆蓋率 `c₃` 缺乏實際出現頻率統計，故保留為變數並標示範圍。

### 不計分項目

- **跨 Shell 錯用語法**：將某個 Shell 的語法直接打進另一個 Shell（如在 pwsh 打 `echo %TEMP%`、在 bash 打 `dir /b`），屬於語法選錯而非 Shell 缺陷，列於第 9 節不計分。
- **cmd 端行為**：相同字串送入 `cmd` 時兩邊結果一致者，列於第 2 節共同項目，兩邊扣分相同，不影響排名。

---

## 2. 共同項目（cmd 端行為，兩邊輸入相同）

| 情境 | pwsh（含 `$PROFILE`） | bash `=0` | bash `=1` | 是否可修復 |
| --- | --- | --- | --- | --- |
| 正斜線路徑傳給 cmd 的 `type` | ⚠️ −0.5：`The syntax of the command is incorrect.` | ⚠️ −0.5 | ⚠️ −0.5 | 無法修復，cmd 內建指令本身不接受。 |
| **小計** | **−0.5** | **−0.5** | **−0.5** | |

---

## 3. pwsh 專屬

以下問題源自 pwsh 本身的解析規則或別名，bash 無對應行為，不扣分。

| 情境 | 實測結果 | 狀態 | 是否可修復（`$PROFILE`） |
| --- | --- | --- | --- |
| **W1** `&` 落在 `cmd /c "…"` 字串外（巢狀引號錯位） | URL 中的 `&b=2` 被視為背景運算子，報 `The module 'b=2 > %TEMP%' could not be loaded` 並產生背景 `Job1`。有無 `^&` 結果相同，輸出檔未產生。 | ⚠️ −0.5 | 無法修復，屬 pwsh 解析器行為。 |
| **W2** 巢狀雙引號、含 `'` 的 `cmd /c "…"` | 回報 ParserError：`string is missing the terminator: '`、`Unexpected token '}'`。`start ""` 搭配含空白路徑則由 cmd 報 `The filename, directory name, or volume label syntax is incorrect`。 | ⚠️ −0.5 | 無法修復。 |
| **W3** 雙引號字串內的 `\"`（傳給 `python -c`） | `\"` 非 pwsh 跳脫字元，字串於該處提前結束，python 程式碼遭截斷，報 `The term '.*' is not recognized`。 | ⚠️ −0.5 | 無法修復。 |
| **W4** `where python` | `where` 為 `Where-Object` 別名，遮蔽 `where.exe`，無任何輸出。 | ❌ −0.5×2 | 技術上可移除別名，但評估後不採用，見第 8 節。 |
| **小計** | | **−2.5** | |

> 註（W1）：殘留的背景 Job 不建立或刪除檔案，亦不終止其他行程，工作階段結束即消失，故未計為額外傷害；若計為額外傷害（−0.5×3），pwsh 總分多扣 1.0，不影響總排名。

---

## 4. bash 專屬（Shell 語法）

以下問題源自 bash 的重導向、跳脫與引號規則，pwsh 無對應行為。

| 情境 | 實測結果 | 狀態 | 是否可修復（`.bashrc`） |
| --- | --- | --- | --- |
| **B1** `> nul` | 在工作目錄建立實體檔案 `nul`。`echo x > nul` 後，`python … > nul 2>&1 \| tee` 又將其覆寫為 5 bytes，`tee` 目標檔為 0 bytes。 | 💥 −0.5×3 | 無法修復，重導向由 bash 處理，`.bashrc` 無法攔截。 |
| **B2** 未加引號的 Windows 反斜線路徑重導 | `echo hi > C:\Users\artin\zz_foo.txt` 在工作目錄建立 `C:Usersartinzz_foo.txt`（exit 0）；`cat C:\Users\…` 報 `No such file`。 | 💥 −0.5×3 | 無法修復，屬 bash 反斜線跳脫規則。 |
| **B3** `cmd /c "…"` 內的巢狀雙引號與不平衡引號 | 引號經 bash 重新切分：`echo "a b"` 變為 `a" "b`；含 `'` 的檔名產生異常檔案 `UsersartinAppDataLocalTempzz its`（100 bytes，exit 1），cmd 報 `Error occurred while processing: a.`；奇偶不平衡時報 `unexpected EOF`（exit 2），整句未執行。 | 💥 −0.5×3（取最嚴重變體） | 無法修復，bash 先完成引號解析才傳給 cmd。 |
| **B4** `&` 落在引號外 | `curl … "https://httpbin.org/get?a=1&b=2" > …` 被 bash 視為背景執行（exit 0），僅印出 `%{http_code}`，狀態檔未產生。 | ❌ −0.5×2 | 無法修復，屬 bash 語法。 |
| **B5** heredoc 後另起一行接參數 | `python - <<'EOF' … EOF` 後方的 `arg1 "arg two"` 被當作新指令，回報 `ARGS: ['-']` 與 `arg1: command not found`（exit 127）。 | ⚠️ −0.5 | 無法修復（屬原記錄寫法問題；參數寫在 `python -` 同一行即可正常傳入）。 |
| **小計** | | **−6.0** | |

---

## 5. bash 專屬（MSYS 路徑轉換）：`=0` 與 `=1` 差異

`MSYS_NO_PATHCONV` 控制 bash 啟動 Windows 原生程式時，是否將以 `/` 開頭、形似路徑的參數轉換為 Windows 路徑。pwsh 無此層級，不適用。

| 情境 | bash `=0` | bash `=1` | `.bashrc` 是否可修復 |
| --- | --- | --- | --- |
| **K1** `cmd /c ver` | ❌ −0.5×2：`/c` 被轉成 `C:/`，cmd 進入互動模式印出 banner 後 exit 0，指令未執行 | ✅ 0 | 可。`cmd` 函式：`=0` 側 `+0.5×2·c` |
| **K2** `cmd //c ver` | ✅ 0：`//c` 被轉為 `/c` | ❌ −0.5×2：`//c` 原樣傳入，進入互動模式印出 banner 後 exit 0 | 可。`cmd` 函式：`=1` 側 `+0.5×2·c` |
| **K3** 單斜線旗標（`taskkill /IM`、`tasklist /FI`、`findstr /i`） | ⚠️ −0.5：回報 `Invalid argument/option - 'C:/…/git/2.56.0.4/IM'` | ✅ 0 | 可，僅限具名工具：`+0.5·c₃` |
| **K4** 雙斜線旗標（`taskkill //IM`） | ✅ 0 | ⚠️ −0.5：回報 `Invalid argument/option - '//IM'` | 可，僅限具名工具：`+0.5·c₃` |
| **K5** `/a/b` 資料參數（`/astral-sh/uv`） | ❌ −0.5×2：python 靜默收到 `C:/…/git/…/astral-sh/uv`，無錯誤 | ✅ 0：原樣通過 | 無法修復（需依語意區分資料與路徑）。 |
| **K6** POSIX 路徑傳給原生程式（`/tmp/x`、`/c/x`、`--opt=/tmp/x`） | ✅ 0：自動轉成 `C:/…` | ⚠️ −0.5：python 報 `can't open file 'C:\tmp\…'` | 無法修復（需攔截所有原生程式）。 |
| **K7** 環境變數前綴帶路徑（`FOO=/c/x prog`） | ✅ 0：轉成 `C:/x` | ❌ −0.5×2：程式收到字面 `/c/x`，無錯誤 | 無法修復。 |
| **K8** `$TMPDIR/…`（`bash -c`） | 💥 −0.5×3：`$TMPDIR` 為空，`"$TMPDIR/x"` 變成 `/x`，解析至 `C:\Users\artin\scoop\apps\git\2.56.0.4\x`（git 安裝目錄） | 💥 −0.5×3：同左 | 可。`TMPDIR` 修復：`+0.5×3` |
| **修復前小計** | **−4.0** | **−4.5** | |

> 註（K8）：測試時僅透過 `cygpath` 解析目標路徑，未實際寫入 git 安裝目錄。依額外傷害定義（寫入非預期位置）計為 −0.5×3；兩欄相同，不影響排名。

### `=1` 與 `=0` 的取捨條件

不加權計算下，`=1` 相對 `=0` 差 **−0.5**：

- `=1` 的優勢：K1 `+0.5×2`、K3 `+0.5`、K5 `+0.5×2`。
- `=1` 的代價：K2 `−0.5×2`、K4 `−0.5`、K6 `−0.5`、K7 `−0.5×2`。

套用 `.bashrc` 修復後，K1 至 K4 的差距相互抵消，勝負取決於各情境的實際出現頻率 `f`：

> `=1` 較佳的條件為：`f(K5) × 1.0 > f(K6) × 0.5 + f(K7) × 1.0`

若實際工作流中 `/owner/repo` 這類 ID 資料參數（K5）出現頻率遠高於 K6 與 K7，則採用 `=1` 較合適；目前尚無實際頻率統計數據。

---

## 6. `.bashrc` 修復設計與程式碼

以下三段修復均運作於 **argv 層**：函式接收的是 bash 完成引號與字串拼接後的最終參數陣列，可大幅減少邊界情況。

實測 argv 傳入形態（原生程式實際收到的參數）：

| 寫法 | 原生程式收到 | 說明 |
| --- | --- | --- |
| `"/c"`、`'/c'` | 與 `/c` 相同 | 引號已由 bash 處理 |
| `/c"ver"` | 與 `/cver` 相同 | 拼接已由 bash 處理 |
| `cmd /c ver& echo after` | bash 將 `&` 拆成兩道指令 | `&` 屬於 Shell 層，函式不需處理 |
| `///c`、`/c/`、`\c`、`/c:` | 均非有效 cmd 開關 | 規則不改動 |
| `/cver`（附著寫法） | cmd 接受 | 開關格式為「`/` + 字母 + 任意尾端」 |

因此引號、拼接、`&` 與多餘斜線不會成為函式的邊界問題。`cmd` 開關屬封閉語法，規則僅在命令為 `cmd` 且位於第一個 `/c`、`/k` 之前生效，不需解析 bash 語法也不會誤修。

無法窮舉的部分僅在於**覆蓋率**：包含命令包裝寫法（`env cmd`、`timeout cmd`、`xargs`、`command cmd`、完整路徑、`$COMSPEC`）與工具清單。未涵蓋的寫法僅維持原狀，不會比未修復時更差，與輸入端 lexer 的誤修風險本質不同。

### 6.1 `TMPDIR`（K8：`+0.5×3`，覆蓋率 1）

```bash
if [ -n "$LOCALAPPDATA" ]; then export TMPDIR="${LOCALAPPDATA//\\//}/Temp"; fi
```

- **原因**：`bash -c` 下 `$TMPDIR` 為空，`"$TMPDIR/x"` 會展開成 `/x` 並指向 git 安裝目錄。
- **採用 `LOCALAPPDATA` 而非 `TEMP`**：在 bash 中 `TEMP` 已被轉為 `/tmp`，而 `/tmp` 在 `=1` 模式下不會轉換，原生程式無法存取（python 實測 `isdir: False`）；`LOCALAPPDATA` 則維持 Windows 路徑形式。
- **採用 `${var//\\//}`**：使用純參數展開而不 fork 子行程（避免 MSYS 約 20ms/次的 fork 開銷）。
- **結果**：展開為 `C:/Users/artin/AppData/Local/Temp`，實測 bash 內建指令、python、`mktemp` 均可正常存取。
- **前提與限制**：假設系統暫存目錄位於 `%LOCALAPPDATA%\Temp`，且會覆蓋 login shell 原本的 `/tmp`；直接以字面 `/tmp/x` 傳給原生程式的情況（K6）在 `=1` 下仍為 ⚠️。

### 6.2 `cmd` 函式（K1、K2：各 `+0.5×2·c`）

```bash
_cmdsw() { local a=() sw=1 x
  for x in "$@"; do
    if [ $sw = 1 ]; then
      if [ -n "${MSYS_NO_PATHCONV+x}" ]; then case "$x" in //[A-Za-z]*) x="${x#/}";; esac
      else case "$x" in /[A-Za-z]*) x="/$x";; esac; fi
      case "${x#/}" in [cCkK]*) sw=0;; esac
    fi
    a+=("$x")
  done; command cmd "${a[@]}"; }
cmd() { _cmdsw "$@"; }; cmd.exe() { _cmdsw "$@"; }
```

設計重點：

- **雙向相容**：依 `MSYS_NO_PATHCONV` 是否定義決定轉換方向（與 MSYS 判定一致）：`=1` 時將 `//c` 削為 `/c`；`=0` 時將 `/c` 補為 `//c`，再由轉換層削回 `/c`。
- **`sw` 旗標**：僅轉換第一個 `/c`、`/k` 之前的開關區段，不改動命令字串本體（實測 `cmd /c "echo //c stays"` 原樣輸出 `//c stays`）。
- **`[cCkK]*` 前綴比對**：相容 `cmd /cver` 等附著寫法。
- **同時定義 `cmd` 與 `cmd.exe`**：並以 `command cmd` 避免遞迴呼叫自身。

實測範圍：

| 寫法 | `=0` | `=1` |
| --- | --- | --- |
| `cmd /c ver`、`cmd //c ver` | 正常 | 正常 |
| `cmd /cver` | 正常 | 正常 |
| `cmd /d /s /c "echo hi"` | 正常 | 正常 |
| `cmd.exe` | `/c` 正常 | `//c` 正常 |
| `cmd //d //c "echo hi"` | 未測（依對稱性推論） | 正常 |
| 命令字串內含 `//c` 或 `/c` | `cmd /c "echo /c stays"` 原樣輸出 | `cmd /c "echo //c stays"` 原樣輸出 |
| exit code | `cmd /c "exit 7"` 回傳 7 | `cmd //c "exit 7"` 回傳 7 |

未涵蓋的寫法（實測 `env cmd` 未生效，其餘依機制推論）：`env cmd`、`timeout 5 cmd`、`command cmd`、`xargs`、完整路徑 `/c/Windows/System32/cmd.exe`、`$COMSPEC`，因此覆蓋率 `c < 1`。

### 6.3 具名工具的旗標包裝（K3、K4：各 `+0.5·c₃`）

```bash
_sf() { local t="$1"; shift; local a=() x
  for x in "$@"; do
    if [ -n "${MSYS_NO_PATHCONV+x}" ]; then case "$x" in //[A-Za-z?]*) [[ "${x#//}" != */* ]] && x="${x#/}";; esac
    else case "$x" in /[A-Za-z?]*) [[ "${x#/}" != */* ]] && x="/$x";; esac; fi
    a+=("$x")
  done; command "$t" "${a[@]}"; }
taskkill() { _sf taskkill "$@"; }; tasklist() { _sf tasklist "$@"; }; findstr() { _sf findstr "$@"; }
```

設計重點：

- **僅處理單段旗標**：以 `[[ … != */* ]]` 排除含第二個斜線的參數，避免影響 `//server/share`（UNC 路徑）或 `/tmp/x` 等真實路徑。
- **具名清單原因**：bash 沒有原生程式執行前的通用 argv hook，而 DEBUG trap 需解析 `BASH_COMMAND`（屬輸入端 lexer），因此僅針對已知工具包裝，覆蓋率 `c₃ < 1`。
- **實測結果**：`taskkill /IM`、`taskkill //IM`、`tasklist /FI`、`findstr /i` 於兩種模式皆正常。
- **潛在邊界（未實測）**：若具名工具收到單段 POSIX 路徑（如 `findstr x /tmp`），`=0` 模式下會被改寫為 `//tmp` 而停止轉換，發生機率極低。

### 修復後的 bash（MSYS）小計

| 項目 | bash `=0` | bash `=1` |
| --- | --- | --- |
| 修復前 | −4.0 | −4.5 |
| K8 `TMPDIR` | +0.5×3 | +0.5×3 |
| K1 / K2 `cmd` 函式 | +0.5×2·c | +0.5×2·c |
| K3 / K4 旗標包裝 | +0.5·c₃ | +0.5·c₃ |
| **小計** | **−2.5 + c + 0.5·c₃**（範圍 −2.5 至 −1.0） | **−3.0 + c + 0.5·c₃**（範圍 −3.0 至 −1.5） |

K1 至 K4 的修復加分於兩側對稱抵消，剩餘 0.5 差距來自無 argv 層解法的 K5、K6、K7。

---

## 7. `env-guard` 擴充（pi 專屬，歷史評估）

原 `env-guard` 原始碼功能對應如下：

| 功能 | 作用位置 | 備註 |
| --- | --- | --- |
| `cmd` banner 偵測（exit 0 且前兩行為 `Microsoft Windows [` 與 `(c) Microsoft` 時附加提示） | pi 的 bash 工具輸出端 | 僅附加提示，不自動改寫指令。 |
| 檔案工具的 `/tmp`、`$TEMP`、`%TEMP%` 改寫 | pi 的檔案工具（write/edit/read/grep/find/ls） | 非 bash 指令層，不列入本文比較範圍。 |
| 轉換關閉時於 system prompt 加入說明 | 提示詞層 | 無法機械驗證效果，不計分。 |

banner 提示於 `=1` 模式下的實測涵蓋範圍：

- **會觸發提示（8 種）**：`cmd`、`cmd.exe`、`cmd //C`、`cmd /d //c`、`command cmd`、`env cmd`、`timeout 5 cmd`、完整路徑。
- **不觸發提示（3 種）**：輸出遭 `| head -1` 截斷、重導至 `> /dev/null`、命令鏈最後 exit 非 0（設計上略過）。

依計分規則，事後提示僅將 ❌ 改善為 ⚠️（+0.5 × 覆蓋率），且僅限 pi 使用，故不併入第 10 節總分。其與 `.bashrc` 函式可互補，對函式未涵蓋的包裝寫法（如 `env cmd`）提供事後提示。

---

## 8. 評估後不採用的方案

| 方案 | 實測結果 | 不採用原因 |
| --- | --- | --- |
| **`MSYS2_ARG_CONV_EXCL` 排除 `/c`、`/k`**（`=0` 下套用至所有程式） | Git for Windows 2.56.0.4 實測為**前綴比對**而非精確比對：`EXCL='/c'` 會讓 `/c`、`/cver`、`/c/Users/artin` 全部略過轉換。 | `/c/Users/...` 屬常見磁碟路徑，排除 `/c` 會導致原生程式誤解析為 `C:\c\Users\...`，副作用過大。 |
| **輸入端 lexer（改寫指令字串）** | 未實作（原 `env-guard` 亦已移除） | 需完整解析 bash 語法（引號、heredoc、`$()`、函式、`eval` 與字面字串），誤修會破壞合法指令，保守處理則漏修持續累積。 |
| **移除 pwsh 的 `where` 別名（W4）** | 移除後 `where python` 可呼叫 `where.exe`，但 `Get-Process pwsh \| where Name -eq pwsh` 會失效且無錯誤訊息（僅輸出表頭）。 | 等同將一種靜默失敗換成另一種，且缺乏兩者出現頻率數據。 |
| **將 git 的 `usr\bin` 加入 pwsh PATH 以提供 `tee`** | 未實測 | 會覆蓋 Windows 原生的 `find`、`sort` 等指令，副作用大於收益。 |
| **覆寫 pwsh 的 `dir`、`set`、`type`** | 未實測 | 均為內建 alias 或 cmdlet，覆寫會破壞原有語法。 |
| **`$PROFILE` 加入函式修正 pwsh 的 `cmd //c`** | pwsh 執行 `cmd //c ver` 同樣會進入互動模式（exit 0） | pwsh 慣用寫法為 `cmd /c`，`record/pwsh-1/2` 記錄中均無 `//c` 用法，不在比較範圍內。 |

---

## 9. 不計分的現象

| 現象 | 原因 |
| --- | --- |
| 在 pwsh 執行 `echo %TEMP%`、`set TEMP`、`type nul`、`Get-Content %TEMP%\x`，或 `python -c "print('%TEMP%')"` 出現 `\U` 錯誤 | 屬 cmd 語法誤用於 pwsh，且 `\U` 屬 Python 字串跳脫規則。 |
| 在 bash 執行 `dir /b`、`echo %TEMP%`、`set`（輸出 bash 變數） | 屬 cmd 語法誤用於 bash。 |
| `cmd /c "…%%~f0…"`、`%%CD%%` 等批次變數寫法 | 屬 cmd 端行為，且兩邊測試輸入不同（`%~f0` vs `%CD%`），無法直接對照。 |
| `cmd` 內使用 `tee` 報 `'tee' is not recognized` | cmd 無內建 `tee`（bash 有 `tee`、pwsh 有 `Tee-Object`），屬跨語法誤用。 |
| `set "X=…"` 導致 cmd 印出完整環境變數 | 屬 cmd 端行為，兩邊相同輸入結果一致。 |
| JSON 字串含反斜線與引號寫檔後解析失敗 | 屬內容跳脫錯誤（`Invalid \escape`、`Expecting ',' delimiter`），兩邊皆錯；pwsh 的 `\"` 截斷另計於 W3。 |
| GBK 檔案經 cmd `type` 顯示亂碼 | 檔案編碼為 GBK 而終端機為 UTF-8，python 指定編碼解碼正常。 |

---

## 10. 總分彙總

| 分類 | pwsh（含 `$PROFILE`） | bash（含 `.bashrc`，`=0`） | bash（含 `.bashrc`，`=1`） |
| --- | --- | --- | --- |
| 共同：cmd 端（第 2 節） | −0.5 | −0.5 | −0.5 |
| pwsh 專屬（第 3 節） | −2.5 | 不適用 | 不適用 |
| bash 專屬：Shell 語法（第 4 節） | 不適用 | −6.0 | −6.0 |
| bash 專屬：MSYS 修復前（第 5 節） | 不適用 | −4.0 | −4.5 |
| `.bashrc` 修復加分（第 6 節） | 不適用 | +1.5 + c + 0.5·c₃ | +1.5 + c + 0.5·c₃ |
| **總計** | **−3.0** | **−9.0 + c + 0.5·c₃**（−9.0 至 −7.5） | **−9.5 + c + 0.5·c₃**（−9.5 至 −8.0） |

- **pwsh 得分最高**：即使 `c` 與 `c₃` 均取上限 1，bash 最高僅 −7.5。主要差距來自 bash 的 B1、B2、B3（`nul`、反斜線路徑、巢狀引號），三者皆會造成檔案副作用且無法以 `.bashrc` 修復。
- **`=0` 較 `=1` 高 0.5 分**：與 `c`、`c₃` 取值無關。
- 未修復的負項：K5（`=0` 側 −0.5×2）、K6（`=1` 側 −0.5）、K7（`=1` 側 −0.5×2）。

---

## 11. 限制與未驗證項目

- **缺乏 `c`、`c₃` 與各情境的真實頻率數據**：尚未統計實際歷史指令紀錄，故 `=0` 與 `=1` 的加權取捨僅列出公式條件。
- **第 2、3、4 節於 `=0` 下的結果為推論**：僅於 `=1` 下實測，推論依據為 `.bashrc` 的 `cmd` 函式使 `/c` 到達 cmd 時與 `=1` 等效。
- **K8 未實際寫入磁碟**：僅以 `cygpath` 驗證解析路徑，見第 5 節。
- **`TMPDIR` 的 `if` 保護條件**：僅作語法檢查，未單獨實測空值情境。
- **巢狀子 Shell 的 `.bashrc` 函式**：依賴 `BASH_ENV` 指向 `.bashrc` 重新載入，未單獨實測多層巢狀 `bash -c`。
- **W1 背景 Job 的扣分認定**：是否計為額外傷害不影響總排名，見第 3 節。
- **部分原記錄亂碼未重現**：原記錄中 `cmd /c ver` 版本字串與錯誤訊息亂碼在本次英文輸出環境下未重現。
- **與原記錄的細微差異**：`record/pwsh-2` 第 16 題實測為 ParserError（原記錄為無輸出、exit 1）；第 17 題 `tee` 失敗實測 exit code 為 255（原記錄為 1）。
- **`.bashrc` 範例程式碼僅供參考**：評估完成時尚未自動寫入本機 `.bashrc`。
