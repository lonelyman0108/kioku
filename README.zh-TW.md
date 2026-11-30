<p align="center"><img src="apps/web/public/favicon.svg" width="88" alt="Kioku"></p>

<h1 align="center">Kioku · 記憶</h1>

<p align="center"><b>專為 Coding Agent 與個人助理打造的自託管長期記憶與託管憑證服務。</b></p>

<p align="center">
跨終端、跨專案、跨用戶端共用同一套扁平記憶庫；<br>
依目前裝置與場域自動組裝上下文，將機密鎖在上下文之外。
</p>

<div align="center">

[English](README.md) | [简体中文](README.zh-CN.md) | 繁體中文

</div>

<p align="center">
<a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-2A2B26?style=flat-square" alt="Apache-2.0"></a>
<img src="https://img.shields.io/badge/self--hosted-2_containers-2A2B26?style=flat-square" alt="自託管，兩個容器">
<img src="https://img.shields.io/badge/PostgreSQL-pgvector_·_zhparser-2A2B26?style=flat-square&logo=postgresql&logoColor=white" alt="PostgreSQL">
</p>

<p align="center">
<a href="#快速開始">快速開始</a> ·
<a href="#接入">接入</a> ·
<a href="docs/design.md">設計</a> ·
<a href="docs/deploy.md">部署與維運</a> ·
<a href="https://github.com/lonelyman0108/kioku-plugins">外掛</a>
</p>

## 核心能力

- **扁平短 ID 與雙向雙鏈。** 每條記憶皆由伺服器分配全域唯一、不可變的無歧義 Base30 短 ID（`m-xxxxxx`），無須預先規劃資料夾階層；正文使用 `[[m-xxxxxx]]` 建立雙鏈，召回時沿雙鏈進行一跳語境擴散。
- **四維在場引擎（Presence Engine）。** 記憶直接標註 `envs`、`realms`、`projects`、`runtimes` 四維場景標籤：工作階段啟動時依目前終端環境自動去衝突編譯常駐記憶（全文常駐與目錄常駐各自獨立預算），並附上同裝置同專案的近期工作階段摘要；每輪召回融合 1024 維 pgvector 向量語意、PostgreSQL `kioku_zh` 中文分詞 BM25、場景親和加減分與一跳雙鏈（未設定嵌入模型時自動降級為純全文檢索）。
- **伺服器端靜態硬邊界。** 存取金鑰（`api_keys`）獨立限定 `allowed_realms`、讀寫與憑證取值權限，於檢索前由伺服器強制過濾，而非依賴提示詞約束；限定場域的金鑰存取憑證時嚴格執行失敗即拒絕（fail-closed）。
- **密碼不進上下文（Muse 風格託管憑證）。** 密碼、權杖、資料庫連線與 SSH 金鑰以 AES-256-GCM 信封加密獨立存放於 `credentials` 資料表，記憶正文只寫 `{{cred:<slug>}}` 或 `{{cred:<slug>#<field>}}`；Agent 僅見中繼資料，執行指令時透過 `kioku run` 一次性原子注入子程序環境變數。
- **自動摘要與審閱式整理。** 背景任務從 `turn.end` 提煉工作階段摘要，定期或手動巡檢（常規整理、規範精簡、跨記憶整理）產出「提煉摘要、合併重複、標記過時、更新內容、規範精簡、補全雙鏈、調整常駐」七類待確認建議；不會靜默竄改記憶，於管理介面「整理」頁確認後才依版本校驗寫入。
- **極簡 3+1 管理介面、全域多語言與零外聯自託管。** 紙墨零圓角控制台僅設「記憶 / 整理 / 憑證 / 設定」四項主導覽，支援版本歷史還原、JSON / Markdown 備份匯出（含可選口令加密憑證與外部 Lore 遷移）以及全端三語支援（`en`、`zh-CN`、`zh-TW`）；伺服器與 PostgreSQL 兩個容器，不向第三方請求字型與圖示。

## 快速開始

```bash
curl -fsSLO https://raw.githubusercontent.com/lonelyman0108/kioku/main/compose.yaml
curl -fsSL -o .env https://raw.githubusercontent.com/lonelyman0108/kioku/main/.env.example   # 依註解產生密碼與主金鑰
docker compose up -d
```

開啟 `http://127.0.0.1:18920`，輸入紀錄中的初始化碼（`docker compose logs kioku`），建立唯一管理員帳號即可開始使用。若需區網 HTTP 存取、HTTPS 反向代理、從原始碼建置、設定預設語言（`KIOKU_LOCALE`）或輪換主金鑰，請先閱讀 [部署與維運](docs/deploy.md)。

## 接入

```bash
npx @kioku-memory/cli
```

不帶參數即可進入互動式精靈：自動偵測本機已安裝的 Coding Agent，選定後開啟瀏覽器 `/authorize` 頁面輸入確認碼核准，命令列自動為各工具寫入設定，存取金鑰明文全程不經由瀏覽器。

| 平台 | 啟動載入 | 每輪召回 | 工作階段摘要 | MCP 記憶工具 |
|---|:-:|:-:|:-:|:-:|
| Claude Code | ● | ● | ● | ● |
| Codex | ● | ● | ● | ● |
| Gemini CLI | ● | ● | ● | ● |
| Antigravity | ● | ● | ● | ● |
| OpenCode | ● | ● | ● | ● |
| pi | ● | ● | ● | ● |
| Hermes | ● | ● | ● | ● |
| OpenClaw | ● | ● | ● | ● |
| DeepSeek Harness | ● | ● | ● | ● |
| ZCode | ● | ● | ● | ● |
| 任意 MCP 用戶端 | — | — | — | ● |

各平台外掛與 `kioku` / `kioku run` 命令列維護於 [kioku-plugins](https://github.com/lonelyman0108/kioku-plugins)；MCP 端點為 `/v1/mcp`（Streamable HTTP，提供 `kioku_boot`、`kioku_search`、`kioku_get`、`kioku_history`、`kioku_browse`、`kioku_create`、`kioku_update`、`kioku_delete`、`kioku_list_credentials` 九個工具），完整 HTTP 契約見 `/v1/openapi.json`。

## 多語言支援

Kioku 全端原生支援 **English（`en`）**、**简体中文（`zh-CN`）** 與 **繁體中文（`zh-TW`）**：

- **Web 控制台：** 自動偵測瀏覽器語言，並可於登入 / 初始化頁、使用者選單與「設定 › 帳號與登入裝置」隨時切換。
- **伺服器、MCP、在場引擎與背景整理：** 單次請求優先遵循 `Accept-Language` 標頭；背景工作階段摘要抽取、整理提示詞及未附帶語言標頭的用戶端請求採用執行個體預設語言（可透過 `KIOKU_LOCALE` 或「設定 › 帳號與登入裝置」設定）。
- **CLI 與平台外掛：** 支援 `--lang`、`kioku lang`、`KIOKU_LANG` / `KIOKU_LOCALE` 與 TUI 互動切換，並於請求中自動傳遞 `Accept-Language` 與伺服器語言保持一致。

## 開發

```bash
scripts/bootstrap.sh && pnpm install
pnpm dev                      # 後端 18920，管理介面 5173
scripts/check.sh              # 門禁，與 CI 一致
```

| 目錄 | 內容 |
|---|---|
| `apps/server` | 後端：Node 22 + Hono + zod-openapi + Drizzle + pg-boss（12 張扁平資料表） |
| `apps/web` | 管理介面：Vue 3 + Nuxt UI 4（3+1 工作台，由後端託管） |
| `packages/contracts` | 前後端共用的 zod 契約與純工具函式 |

規範見 [CONTRIBUTING.md](CONTRIBUTING.md)、[AGENTS.md](AGENTS.md)，文件索引見 [docs/README.md](docs/README.md)，版本異動見 [CHANGELOG.md](CHANGELOG.md)。

## 授權條款

[Apache-2.0](LICENSE)。部分演算法與設計靈感源自 [Lore](https://github.com/FFatTiger/lore)（MIT），聲明見 [NOTICE](NOTICE)。
