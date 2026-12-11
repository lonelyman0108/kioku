<p align="right"><a href="../migrate-from-lore.md">English</a> | <a href="../zh-CN/migrate-from-lore.md">简体中文</a> | 繁體中文</p>

# 從 Lore 遷移至 Kioku

本指南介紹如何將現有的 [Lore](https://github.com/FFatTiger/lore) 執行個體（`lore-backup-v1` 匯出格式）完整遷移至 Kioku——在不覆蓋既有資料的前提下匯入記憶、核對欄位對應與明文機密、完成匯入後清理與加固，並將本機各 Coding Agent 用戶端平滑切換至 Kioku。

## 準備與前置條件

1. **部署並初始化 Kioku：** 先依 [部署與維運](deploy.md) 啟動新的 Kioku 執行個體並建立管理員帳號。若準備儲存上游模型 API Key，或將 Lore 記憶正文中的明文密碼拆入 Kioku 的 **憑證**，請務必於 `.env` 中設定 `KIOKU_MASTER_KEY`。
2. **決定模型選用（匯入前可選）：**
   - 提前設定 1024 維嵌入模型後，Lore 記憶匯入完成便會自動觸發背景向量補齊。
   - 若希望維持接近 Lore 的低 LLM 呼叫量（關閉每輪對話的自動工作階段摘要抽取），可依需求設定嵌入模型與 **深度整理** 模型，再於 **設定 › 功能選用** 中將 **快速任務** 設為 **單獨指定模型** 且維持「停用」（並於 **設定 › 定時計畫** 關閉定時「規範整理」）。亦可完全不設定對話模型——啟動載入、混合/BM25 全文召回、手動讀寫、版本歷史與零模型 **結構檢查** 皆可正常使用。
3. **切換完成前保留 Lore：** 在確認匯入結果與新工作階段召回正常前，維持舊 Lore 服務可連線（或先下載一份備份 JSON）。

## 第 1 步：從 Lore 匯入記憶

開啟 Kioku 管理介面，進入 **設定 › 備份與遷移** → **匯入資料** → 選擇 **外部匯入 · Lore**。

匯入固定採 **兩步驟流程（預覽 → 套用）**，且 **絕不覆蓋既有記憶**。支援兩種方式：

### 方式 A：上傳匯出檔案

適合 Lore 部署於公網明文 HTTP、位於驗證閘道後方，或已離線僅保留匯出檔案的情境。

1. 於 Lore 匯出 JSON 備份檔案（`lore-backup-v1` 格式）。
2. 選擇 **上傳匯出檔案**，拖曳或選取 `.json` 檔案。
3. 點擊 **預覽匯入**。

檔案上傳前，瀏覽器會自動將其裁剪為 Kioku 所需的 5 張核心資料表（`nodes`、`memories`、`edges`、`paths`、`glossary_keywords`），並移除已廢棄紀錄的 `content`；Lore 的 `app_settings`（可能包含模型 API Key）與召回紀錄絕不會上傳。裁剪後的上傳大小上限為 **32 MiB**（單表最多 200,000 列）。

### 方式 B：從位址拉取

適合 Kioku 伺服器能經 HTTPS 或區網 / 本機直連 Lore 的情境。

1. 選擇 **從位址拉取**。
2. 填寫 Lore 服務基礎位址——例如 `https://lore.example.com` 或 `http://127.0.0.1:18901`（位址中不可包含查詢參數、片段或 Basic Auth 帳號密碼）。
3. 填寫 Lore 的 **API Token**（若 Lore 未啟用驗證則留空）。權杖僅用於本次拉取，絕不儲存、不寫入日誌。
4. 點擊 **預覽匯入**。

Kioku 伺服器直接請求 `GET <基礎位址>/api/backup?action=export`（不跟隨重新導向、逾時 120 秒、回應上限 **128 MiB**）。若於非區網位址使用明文 `http://`，介面會提示 API Token 將以明文傳輸，建議改用 HTTPS 或改走方式 A 上傳檔案。

## 第 2 步：核對欄位對應、衝突與告警

### Lore 資料如何對應至 Kioku

| Lore 欄位 / 概念 | Kioku 匯入結果 | 說明 |
|---|---|---|
| 活躍記憶（`deprecated = false`） | 正式記憶（`kind = 'entry'`） | 每個節點僅取最新未廢棄版本；已廢棄列、空正文或超過 100,000 字元的紀錄會自動略過並於預覽說明原因 |
| 正文首個 `# H1` 標題或路徑末段 | `title` | 自動自 `content` 移除重複首行 `# H1` 及舊版行內 glossary 列 |
| `edge.priority <= 0` | `bootMode = 'full'` | 工作階段啟動時進入全文常駐預算展開 |
| `edge.priority === 1` | `bootMode = 'index'` | 工作階段啟動時進入獨立目錄常駐槽 |
| `edge.priority >= 2` | `bootMode = 'none'` | 按需召回 |
| `core://agent/<runtime>` | `runtimes` + `topics` | 合法用戶端識別（排除 `generic` 與 `mcp`）歸入 `runtimes`；`agent` 與其餘路徑段歸入 `topics` |
| `project://<repo>/...` 或 `projects://<repo>/...` | `projects` + `topics` | 正規化後的專案名稱歸入 `projects`；其餘路徑段歸入 `topics` |
| 其他域與路徑段 | `topics` | 每條記憶最多保留 5 個正規化主題標籤 |
| `glossary_keywords` | 不匯入 | 僅校驗備份格式相容性，不再寫入 `topics`（Kioku 依靠向量 + `kioku_zh` BM25F + 場景標籤召回） |
| `edge.disclosure` | `disclosure` | 最長截斷至 500 字元 |
| Lore 內部 URI（`core://...`、`project://...`）與 `[[slug]]` 連結 | `[[m-xxxxxx]]` 雙鏈 | 分配短 ID 後於第二輪自動改寫程式碼區塊之外的內部參照 |
| `node.created_at` 與最新記憶 `created_at` | `createdAt` 與 `updatedAt` | 保留原始建立與更新時間 |
| 裝置環境 / 場域 | `envs = []`、`realms = []` | Lore 無對應的硬隔離維度，匯入後依需求手動補標 |

### 點擊匯入前於預覽清單重點核對

運用篩選器（**全部**、**可匯入**、**衝突或略過**）逐項檢視：

- **排除 Lore 專屬啟動規則：** `core://agent`、`core://agent/<client>` 等節點常包含 Lore 專屬工具名稱（`lore_get_node`、`lore_create_node`）、URI 樹規範、`priority` 上限或 `glossary` 寫法。建議於預覽時取消勾選（或匯入後立即清理），避免與 Kioku 內建使用引導衝突。
- **留意同名衝突：** 與 Kioku 現有記憶同名的項目會標記為 `已有同名 · 略過`，點擊 **全選可匯入** 時預設不勾選；確需保留兩份時再手動勾選。
- **記下明文金鑰告警：** Kioku 會在預覽時掃描常見明文前綴（私鑰區塊、AWS、GitHub、Slack、OpenAI、Anthropic、Kioku 存取金鑰、資料庫連線字串、Bearer JWT）並附上非阻斷提醒，請記下命中項目以便第 3 步拆分。

點擊 **匯入（N 條記憶）** 執行寫入。每條匯入記憶會獲得不可變 Base30 短 ID（`m-xxxxxx`）與初始 `create` 版本紀錄；若已啟用嵌入模型，背景將自動排隊補齊向量索引（`embed-backfill`）。

## 第 3 步：匯入後清理與安全加固

切換用戶端前，建議完成以下核查：

1. **將明文機密遷入託管憑證：**
   針對預覽標出明文告警的記憶（以及先前寫在 Lore 正文中的密碼、權杖或私鑰），於 **憑證** 頁新增託管憑證（單條支援最多 32 個命名欄位、明文衍生 `uris`/`username` 索引、可選標籤 `tags` 與 `allowed_realms`），隨後自記憶正文刪除明文秘密，僅以自然語言保留服務位址、連接埠、角色與憑證識別碼。之後 Agent 透過 `kioku_list_credentials` 檢索目錄，執行指令時透過 `kioku run -e VAR=<slug>[#<field>] -- <command>` 直接注入子程序環境變數，或在金鑰明確允許讀取明文時經 `kioku_reveal_credential` 按需受控讀取。
2. **複查常駐啟動記憶：**
   於 **記憶** 頁核查「全文常駐」與「目錄常駐」清單。清理殘留的 Lore 工具指令或路徑樹規範，將篇幅較長的參考資料由 `full` 調整為 `index` 或 `none`，維持啟動上下文精煉（預設全文常駐預算 7,000 字、目錄常駐槽 3,000 字）。
3. **執行一次零模型「結構檢查」：**
   開啟 **整理** 頁點擊 **結構檢查**。此檢查完全確定性、不呼叫對話模型：會自動將殘留且能唯一對應活躍記憶的舊 Lore URI 改寫為 `[[m-xxxxxx]]`，移除重複標題與舊版 glossary 列，並列出無法自動消解的舊參照與懸空斷鏈供人工處理。
4. **依需求補標 `realms` 與 `envs`（多裝置 / 工作與個人隔離）：**
   匯入後的記憶預設 `realms = []`（視為通用記憶，所有存取金鑰皆可讀取，包含限定場域的金鑰）。若準備為工作電腦簽發受限金鑰（例如 `allowed_realms = ['work']`），請於簽發前先為純個人或純工作記憶標上對應 `realms`。對單機或作業系統專屬設定補標 `envs`（例如 `mac`、`linux`），避免跨環境啟動串場。
5. **可選——以「整理」進一步打磨：**
   若已設定對話模型，可於 **整理** 頁執行 **增量整理** 或 **查重與關聯**（或於 **記憶** 頁勾選一批項目整理），用來補齊現行概要（`summary`）、合併重複項目與補全 `[[m-xxxxxx]]` 雙鏈。所有異動皆以待確認建議呈現，人工確認後才會寫入。

## 第 4 步：切換本機 Agent 用戶端

各平台外掛與 `@kioku-memory/cli` 維護於 [kioku-plugins](https://github.com/lonelyman0108/kioku-plugins)。在每台終端機上依下列順序切換：

1. **移除衝突的 Lore 用戶端外掛與掛鉤：**

   ```bash
   npx @kioku-memory/cli clean --tool lore
   ```

   亦可直接執行 `npx @kioku-memory/cli` 進入互動控制台後按 `x`。`kioku clean` 會依平台清理 Lore 外掛、MCP 設定、生命週期掛鉤、環境變數以及 Lore 託管寫入的 `@~/.claude/lore-guidance.md` 匯入列，絕不會刪除 Lore 伺服器資料、`~/.lore/docker` 或 `~/.lore/config.json`。
2. **將各 Coding Agent 接入 Kioku：**

   ```bash
   npx @kioku-memory/cli connect
   ```

   於 Kioku 管理介面的瀏覽器授權頁（`/authorize`）輸入確認碼核准，依終端機設定存取金鑰的 `envs`、`allowed_realms`、`focus_realms` 及讀寫/憑證權限，命令列會自動寫入設定並安裝外掛。
3. **驗證切換結果：**

   ```bash
   npx @kioku-memory/cli doctor --all
   ```

   重新啟動各 Agent 並開啟新工作階段，確認：
   - 工作階段啟動注入 `<kioku-boot>`，且未同時出現舊 Lore 的啟動或召回區塊；
   - 日常提問可正常回傳 `<recall>` 候選，且 `kioku_search` / `kioku_get` 運作正常；
   - 若已拆分託管憑證，`kioku run -e VAR=<slug> -- <command>` 可正確注入且不輸出明文。
4. **下線舊 Lore 執行個體（可選）：**
   所有裝置皆驗證無誤後，停止舊 Lore 容器，並妥善刪除本機留存的 Lore 匯出 `.json` 檔案（特別是仍包含明文機密或 `app_settings` API Key 的檔案）。

## 常見問題排查

- **上傳檔案提示超過 32 MiB：** 改用 **從位址拉取**（上限 128 MiB），或先於 Lore 清理廢棄/過大節點後再重新匯出。
- **從位址拉取回報重新導向或 `401` / `403`：** 請直接填寫最終規範 HTTPS 位址（Kioku 拉取 Lore 時不跟隨重新導向），並核對 **API Token** 與 Lore 的 `API_TOKEN` 一致。
- **剛匯入的記憶在語意召回中找不到：** 開啟頂列 **背景任務**（或 **設定 › 功能選用**），確認已啟用 1024 維嵌入模型且 `embed-backfill` 已完成。向量補齊完成前，`kioku_zh` 中文全文 BM25 召回已可立即生效。
- **限定場域的工作金鑰讀到了匯入的個人記憶：** `realms = []` 的記憶屬於通用記憶，對所有金鑰可見。為純個人記憶標上專屬場域（例如 `personal`）後，限定 `allowed_realms = ['work']` 的金鑰即無法讀取。
