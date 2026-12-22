import type { zhCNAgentMcpMessages } from '../../zh-CN/agent/mcp'

export const zhTWAgentMcpMessages = {
  'agent.mcp.getUnsupported': '不支援 GET 訂閱',
  'agent.mcp.internalError': '服務內部錯誤，請稍後重試',
  'agent.mcp.searchEmpty': '未召回到相關記憶。',
  'agent.mcp.search.includeEpisodesHint':
    '提示：預設不檢索近期工作階段摘要；如需一併檢索，可傳 `include_episodes: true`。',
  'agent.mcp.searchHybridLimitExceeded':
    'hybrid 模式下 limit 最多為 {max}（如需更多請使用 mode: "exact"）',
  'agent.mcp.deleted': '已將 {id} 移入資源回收筒。',
  'agent.mcp.deletedBacklinksHeading':
    '提醒：以下 {count} 條記憶仍參照此記憶，建議順手清理或改鏈：',
  'agent.mcp.deletedBacklinkLine': '- [[{shortId}]] {title}',
  'agent.mcp.deletedBacklinksMore': '- 其餘 {count} 條已省略，可按短 ID 檢索定位',

  'agent.mcp.exact.empty': '找不到包含「{query}」的精確比對結果（共 0 條）。',
  'agent.mcp.exact.sceneFilterHint':
    '提示：目前場景篩選下沒有符合項目，可移除 env / realm / project / runtime 篩選後重試。',
  'agent.mcp.exact.hybridFallbackHint':
    '提示：未找到字面完全符合的結果；如需語意或主題檢索，請改用預設 mode: "hybrid"。',
  'agent.mcp.exact.outOfRange': '精確比對共 {total} 條，目前偏移 offset={offset} 已超出結果範圍。',
  'agent.mcp.exact.heading': '## 精確比對（共 {total} 條，目前第 {start}–{end} 條）',
  'agent.mcp.exact.snippetLine': '  比對：{snippet}',
  'agent.mcp.exact.moreTip':
    '提示：還有 {remaining} 條符合結果，可傳 `offset: {nextOffset}` 繼續翻頁。',
  'agent.mcp.exact.moreLimitReachedTip':
    '提示：還有 {remaining} 條符合結果，已達到分頁偏移上限（{maxOffset}），請收窄關鍵字或加上環境、場域、專案等篩選條件。',

  'agent.mcp.bootMode.none': '按需召回',
  'agent.mcp.bootMode.index': '目錄常駐',
  'agent.mcp.bootMode.full': '全文常駐',

  'agent.mcp.eventType.create': '建立',
  'agent.mcp.eventType.update': '修改',
  'agent.mcp.eventType.delete': '移入資源回收筒',
  'agent.mcp.eventType.undelete': '恢復生效',
  'agent.mcp.eventType.restore': '還原版本',
  'agent.mcp.eventType.archive_note': '歷史歸檔',

  'agent.mcp.kind.entry': '正式記憶',
  'agent.mcp.kind.episode': '工作階段摘要',

  'agent.mcp.detail.verifiedPart': '（核實：{date}）',
  'agent.mcp.detail.metaLine':
    '類型：{kind} | 啟動載入：{bootMode} | 版本：v{version} | 更新：{updated}{verified}',
  'agent.mcp.detail.historyHint': '（另有歷史記錄，需追溯時呼叫 kioku_history）',
  'agent.mcp.detail.lastChange': '最近變更：{summary}{hint}',
  'agent.mcp.detail.historySummary':
    '歷史記錄：共記錄近期 {count} 條以上變更，需追溯時呼叫 kioku_history',
  'agent.mcp.detail.summary': '現行概要：{summary}',
  'agent.mcp.detail.metaProjects': '專案：{value}',
  'agent.mcp.detail.metaEnvs': '環境：{value}',
  'agent.mcp.detail.metaRealms': '場域：{value}',
  'agent.mcp.detail.metaRuntimes': '用戶端：{value}',
  'agent.mcp.detail.metaTopics': '主題：{value}',
  'agent.mcp.detail.metaValidTo': '有效期至：{value}',
  'agent.mcp.detail.disclosure': '觸發場景：{disclosure}',
  'agent.mcp.detail.noSections': '（正文暫無二級小節）',
  'agent.mcp.detail.sectionQuote': '「{heading}」',
  'agent.mcp.detail.listSep': '、',
  'agent.mcp.detail.sectionNotFound': '找不到小節「{section}」。可用小節：{available}',
  'agent.mcp.detail.outlineHeading': '## 正文大綱（全文共 {chars} 字）',
  'agent.mcp.detail.outlineItem': '- {heading}（{chars} 字）{preview}',
  'agent.mcp.detail.outlineTip':
    '提示：如需讀取某一節，可傳 `section: "<小節標題>"` 呼叫 kioku_get。',
  'agent.mcp.detail.sectionDirLine': '小節目錄：{items}',
  'agent.mcp.detail.sectionDirItem': '{heading}({chars}字)',
  'agent.mcp.detail.linksHeading': '## 關聯記憶',
  'agent.mcp.detail.linkRelation': '（{relation}）',
  'agent.mcp.detail.outboundLine': '- 出鏈：[[{shortId}]] {title}{rel}',
  'agent.mcp.detail.backlinkLine': '- 反鏈：[[{shortId}]] {title}{rel}',
  'agent.mcp.detail.unresolvedLineFull': '- 未解析：[[{shortId}]]（目標不存在或已刪除）',
  'agent.mcp.detail.unresolvedLineRestricted': '- 未解析：[[{shortId}]]（目前範圍未解析）',
  'agent.mcp.detail.warningsHeading': '## 結構建議（非阻斷，已儲存）',

  'agent.mcp.history.versionNotFound': '{target} 找不到版本 v{version} 的歷史記錄。',
  'agent.mcp.history.empty': '{target} 暫無歷史記錄。',
  'agent.mcp.history.systemActor': '系統',
  'agent.mcp.history.snapshotHeading': '# {target} · 歷史版本 v{version}',
  'agent.mcp.history.snapshotMeta': '時間：{time} | 操作：{action} | 來源：{actor}',
  'agent.mcp.history.changeSummary': '變更說明：{text}',
  'agent.mcp.history.title': '標題：{title}',
  'agent.mcp.history.timelineHeading': '# {target} · 變更歷史（共 {count} 條）',
  'agent.mcp.history.archivedLabel': '歸檔',
  'agent.mcp.history.deltaPos': '（+{delta} 字）',
  'agent.mcp.history.deltaNeg': '（{delta} 字）',
  'agent.mcp.history.changedFields': '異動欄位：{fields}{delta}',
  'agent.mcp.history.contentChanged': '正文變動{delta}',
  'agent.mcp.history.timelineItem': '- {ver} · {time} · {kind}（{actor}）{suffix}',
  'agent.mcp.history.tip':
    '提示：如需檢視某一版本的完整內容，傳 `version: <版本號>` 呼叫 kioku_history。',

  'agent.mcp.browse.empty': '暫無符合的記憶。',
  'agent.mcp.browse.groupHeading': '## {label}（{count}）',
  'agent.mcp.browse.pinFull': ' [全文常駐]',
  'agent.mcp.browse.pinIndex': ' [目錄常駐]',
  'agent.mcp.browse.charsK': ' · {k}k字',
  'agent.mcp.browse.truncated': '結果已截斷，可加上篩選條件進一步縮小範圍。',

  'agent.mcp.cred.empty': '無可用憑證。',
  'agent.mcp.cred.emptyFiltered':
    '未找到符合的憑證；可移除篩選條件並空參呼叫 kioku_list_credentials 檢視全量目錄。',
  'agent.mcp.cred.heading': '## 可用憑證清單（僅中繼資料）',
  'agent.mcp.cred.realmsBadge': ' [場域：{realms}]',
  'agent.mcp.cred.tagsBadge': ' [標籤：{tags}]',
  'agent.mcp.cred.itemLine': '- `{slug}`{labelPart}{realms}{desc}',
  'agent.mcp.cred.urisLine': '  - 網址：{uris}',
  'agent.mcp.cred.usernameLine': '  - 使用者名稱：`{username}`',
  'agent.mcp.cred.secret': '機密',
  'agent.mcp.cred.plain': '明文',
  'agent.mcp.cred.primarySuffix': '，預設',
  'agent.mcp.cred.fieldItem': '`{name}`（{level}{primary}）',
  'agent.mcp.cred.availableFields': '  - 可用欄位：{fields}',
  'agent.mcp.cred.defaultField': '  - 預設欄位：`{field}`',
  'agent.mcp.cred.updatedAtLine': '  - 更新時間：`{updatedAt}`',
  'agent.mcp.cred.truncated':
    '共符合 {total} 條，已顯示前 {shown} 條；可傳入 url、query 或增大 limit 縮小範圍。',
  'agent.mcp.cred.tip':
    '提示：全部欄位值均加密託管；執行命令時可用 `kioku run -e VAR=<slug> -- <命令>`（取預設欄位）或 `kioku run -e VAR=<slug>#<field> -- <命令>`（取指定欄位，不存在的欄位將直接報錯）。',
  'agent.mcp.cred.tipRevealSuffix':
    '瀏覽器登入或互動驗證可按需呼叫 kioku_reveal_credential(slug, fields, purpose)，絕不在回覆中複述明文。',
  'agent.mcp.cred.tipRevealOnly':
    '提示：全部欄位值均加密託管；瀏覽器登入或互動驗證可按需呼叫 kioku_reveal_credential(slug, fields, purpose)，絕不在回覆中複述明文。',
  'agent.mcp.cred.savedCreated': '已新建託管憑證 `{slug}`（{label}），updatedAt: {updatedAt}。',
  'agent.mcp.cred.savedUpdated': '已更新託管憑證 `{slug}`（{label}），updatedAt: {updatedAt}。',
  'agent.mcp.cred.revealHeading': '## 憑證明文：`{slug}`（嚴禁寫入記憶或在回覆中複述）',
  'agent.mcp.cred.revealFieldLine': '- `{field}`: {value}',

  'agent.mcp.patch.kind':
    '局部修補方式：replace（精確替換片段）、insert_under_heading（插入到二級小節末）、append（文末追加）',
  'agent.mcp.patch.oldText': 'kind=replace 時待替換的原正文片段（須唯一符合）',
  'agent.mcp.patch.newText':
    'kind=replace 時的替換後片段（直接陳述現行狀態與原因，不寫「不再/改用/已切換」等變更過渡語；傳空字串 "" 可直接刪除符合片段）',
  'agent.mcp.patch.heading': 'kind=insert_under_heading 時的二級小節標題',
  'agent.mcp.patch.text':
    'kind=insert_under_heading 或 append 時要寫入的文字（只寫現行狀態與原因，不寫變更日誌或「不再/改用/已切換」等過渡語）',

  'agent.mcp.tool.boot.desc': '載入目前存取金鑰與場景對應的常駐記憶與近期工作階段摘要',
  'agent.mcp.tool.boot.project': '目前專案識別碼',
  'agent.mcp.tool.boot.deviceKey': '目前裝置識別碼',
  'agent.mcp.tool.boot.env': '暫時環境焦點覆寫，如 mac、win、linux',
  'agent.mcp.tool.boot.realm': '暫時場域焦點覆寫（僅影響啟動聚焦，不放寬金鑰授權邊界）',
  'agent.mcp.tool.boot.runtime': '暫時用戶端識別碼覆寫，支援自訂用戶端名稱',

  'agent.mcp.tool.search.desc':
    '檢索長期記憶。日常按語意、主題或自然語言提問一律用預設 mode="hybrid"（向量 + 加權全文 + 場景親和 + 一跳雙鏈）；僅在需要確定性排查精確字面量（短 ID、網域、IP、程式碼符號、待下線舊詞）且傳入短關鍵字時改用 mode="exact"（零漏檢並支援分頁；搜 m-xxxxxx 可查出參照該 ID 的所有記憶，即使目標已刪除）',
  'agent.mcp.tool.search.query':
    '查詢語句或精確字面關鍵字（mode="exact" 請傳簡短精確詞，純 ASCII 至少 2 個字元）',
  'agent.mcp.tool.search.mode':
    '檢索模式：hybrid（預設，日常語意或主題檢索）或 exact（精確字面子字串比對，僅用於短 ID、網域、IP、程式碼符號、舊詞排查，支援分頁）',
  'agent.mcp.tool.search.limit': '回傳條數，預設 10（hybrid 最多 30，exact 最多 50）',
  'agent.mcp.tool.search.offset': '分頁偏移量，僅 mode="exact" 生效（預設 0，上限 5000）',
  'agent.mcp.tool.search.env':
    '環境條件（hybrid 作暫時焦點排序；exact 嚴格按環境標籤篩選，不含未標環境的記憶），如 mac、win、linux',
  'agent.mcp.tool.search.realm':
    '場域條件（hybrid 作暫時焦點排序；exact 嚴格按場域標籤篩選，不含未標場域的記憶；均不放寬金鑰授權邊界）',
  'agent.mcp.tool.search.project':
    '專案條件（hybrid 作暫時焦點排序；exact 嚴格按專案標籤篩選，不含未標專案的記憶）',
  'agent.mcp.tool.search.runtime':
    '用戶端條件（hybrid 作暫時焦點排序；exact 嚴格按用戶端標籤篩選，不含未標用戶端的記憶）',
  'agent.mcp.tool.search.includeEpisodes':
    '是否一併檢索活躍未過期的近期工作階段摘要（預設 false；hybrid 模式走獨立全文通道限額混入僅供參考，exact 模式與正式記憶共用篩選與分頁）',

  'agent.mcp.tool.get.desc':
    '按短 ID（m-xxxxxx）或精確標題讀取記憶正文、現行概要、更新時間與雙鏈鄰居；支援先看大綱或按二級小節直取',
  'agent.mcp.tool.get.id': '記憶短 ID（如 m-234abc）或精確標題',
  'agent.mcp.tool.get.view': '檢視模式：full（預設回傳全文）或 outline（僅回傳概要與二級小節目錄）',
  'agent.mcp.tool.get.section': '僅讀取指定的二級小節（## 標題），適合超長手冊按需擷取',

  'agent.mcp.tool.history.desc':
    '讀取單條記憶的語意變更時間線，或按 version 查閱特定歷史版本完整內容（預設不回傳大段內容，節省上下文）',
  'agent.mcp.tool.history.id': '記憶短 ID（如 m-234abc）或精確標題',
  'agent.mcp.tool.history.limit': '回傳最近條數，預設 10',
  'agent.mcp.tool.history.version': '指定版本號時回傳該版本的完整正文',

  'agent.mcp.tool.browse.desc':
    '按專案、環境、場域、用戶端、主題或類型分組瀏覽可見記憶目錄（含更新時間與篇幅）',
  'agent.mcp.tool.browse.groupBy': '分組維度，預設 project',
  'agent.mcp.tool.browse.kind': '按類型篩選：entry 或 episode',
  'agent.mcp.tool.browse.topic': '按主題標籤篩選',
  'agent.mcp.tool.browse.project': '按專案篩選',
  'agent.mcp.tool.browse.env': '按環境篩選',
  'agent.mcp.tool.browse.realm': '按場域篩選',
  'agent.mcp.tool.browse.runtime': '按用戶端篩選',
  'agent.mcp.tool.browse.pinnedOnly': '僅看常駐啟動載入項目',
  'agent.mcp.tool.browse.query': '按標題或短 ID 關鍵字篩選',
  'agent.mcp.tool.browse.limit': '最多回傳條數',

  'agent.mcp.tool.create.desc':
    '新建一條扁平長期記憶；標題、摘要、正文與變更說明統一使用{language}（專有名詞、程式碼、命令與識別碼保持原樣）；標題應簡短穩定且不含日期或更新日誌，正文只寫現行狀態與長期原因、不寫變更日誌或過渡語，單機特例須寫清適用主機與前提避免泛化；參照其他記憶預設寫裸 [[m-xxxxxx]]（讀取與介面會自動解析最新標題，勿複製標題到 |...，僅說明簡短語境時可寫 [[m-xxxxxx|語境]]）；涉及服務帳號時僅記位址、連接埠、角色與憑證識別碼，嚴禁寫入明文密碼或金鑰',
  'agent.mcp.tool.create.title':
    '簡短穩定的主題名（建議 ≤24 字，上限 80 字），嚴禁寫入日期或變更日誌',
  'agent.mcp.tool.create.summary': '1–2 句現行結論摘要（≤300 字），供啟動載入目錄與檢索速覽',
  'agent.mcp.tool.create.content':
    'Markdown 正文（只寫現行狀態與長期原因，不寫變更日誌或過渡語；單機設定、本機路徑或有前提條件的結論須寫明適用主機與前提，無須在首行重複標題）',
  'agent.mcp.tool.create.changeSummary': '初始建立背景說明（單行，寫入版本歷史）',
  'agent.mcp.tool.create.topics': '主題標籤清單',
  'agent.mcp.tool.create.envs':
    '適用環境或主機識別碼，除系統名（如 ["mac", "linux", "win"]）外亦支援自訂主機識別碼（如 ["home-24"]）；envs 按交集比對，專屬單機隔離時僅標主機識別碼、勿同時混標通用系統名',
  'agent.mcp.tool.create.realms':
    '適用場域，如 ["work"]；不限場域的金鑰省略表示通用，限定場域的金鑰省略此欄位時自動繼承目前預設場域（不可明確傳空陣列）',
  'agent.mcp.tool.create.projects': '適用專案識別碼清單',
  'agent.mcp.tool.create.runtimes': '適用用戶端識別碼清單（支援自訂用戶端識別碼）',
  'agent.mcp.tool.create.bootMode':
    '啟動載入方式：full（全文常駐，僅放極簡跨工作階段鐵律，建議 ≤1200 字）、index（目錄常駐，適合長篇參考手冊，啟動僅展示摘要行）、none（按需召回，預設）',
  'agent.mcp.tool.create.isPinned':
    '相容參數：true 等價於 boot_mode=full，false 等價於 none；同時傳入時以 boot_mode 為準',
  'agent.mcp.tool.create.disclosure':
    '何時需要想起此條的簡短說明（單機或有前提條件的結論應標明適用主機與前提）',
  'agent.mcp.tool.create.validTo': '過期時間（ISO 8601 帶時區），留空長期有效',

  'agent.mcp.tool.update.desc':
    '修改已有記憶的現行狀態、概要或中繼資料；寫入內容與變更說明統一使用{language}（專有名詞、程式碼、命令與識別碼保持原樣）；也適用於主對話中根據使用者糾偏收緊記憶適用範圍或修正前提，單處修改優先使用 patch、多處分散小改優先使用 patches（按陣列順序串行原子生效，replace 傳 new_text="" 可刪除符合文字）以免整篇覆蓋主體，正文與概要只寫現行狀態、不寫「不再/改用/已切換」等歷史過渡語，參照其他記憶預設寫裸 [[m-xxxxxx]]（讀取與介面會自動解析最新標題，勿複製標題到 |...，僅說明簡短語境時可寫 [[m-xxxxxx|語境]]），同步調整 envs/projects/disclosure 並一律在 change_summary 中記錄變更過程與原因',
  'agent.mcp.tool.update.id': '記憶短 ID（如 m-234abc）或精確標題',
  'agent.mcp.tool.update.expectedVersion': '預期版本號（樂觀鎖）',
  'agent.mcp.tool.update.title': '穩定短主題名（建議 ≤24 字），嚴禁寫入日期或變更日誌',
  'agent.mcp.tool.update.summary':
    '1–2 句現行結論摘要（只寫現行狀態與結論，不寫變更過程或過渡語；傳入 null 清空）',
  'agent.mcp.tool.update.content':
    '整篇替換正文（與 patch / patches 互斥）；只維護現行狀態與原因，不堆砌歷史流水帳、不寫「不再/改用/已切換」等歷史過渡語（變更過程寫進 change_summary）',
  'agent.mcp.tool.update.patch':
    '單處局部修補更新（與 content / patches 互斥），修改長文件優先使用以避免誤刪無關段落；replace 傳 new_text="" 可直接刪除符合片段，寫入內容同樣只寫現行狀態與原因、不寫歷史過渡語（變更過程寫進 change_summary）',
  'agent.mcp.tool.update.patches':
    '多處局部修補陣列（1–10 塊，與 content / patch 互斥），按陣列順序串行原子生效，任一塊失敗整次更新回復；遇多處分散小改優先使用以避免整篇重寫，replace 傳 new_text="" 可直接刪除符合文字',
  'agent.mcp.tool.update.changeSummary':
    '本次改了什麼及原因（單行），寫入版本歷史並在召回與清單中展示',
  'agent.mcp.tool.update.verified': '設為 true 重新整理事實最近核實時間',
  'agent.mcp.tool.update.topics': '覆寫主題標籤清單',
  'agent.mcp.tool.update.envs':
    '覆寫適用環境或主機識別碼清單（支援 mac/linux/win 與自訂主機識別碼如 home-24；交集比對，單機隔離僅標主機識別碼）',
  'agent.mcp.tool.update.realms': '覆寫適用場域清單',
  'agent.mcp.tool.update.projects': '覆寫適用專案清單',
  'agent.mcp.tool.update.runtimes': '覆寫適用用戶端清單（支援自訂用戶端識別碼）',
  'agent.mcp.tool.update.bootMode':
    '修改啟動載入方式：full（全文常駐，僅放極簡跨工作階段鐵律）、index（目錄常駐，僅注入摘要目錄行）、none（按需召回）',
  'agent.mcp.tool.update.isPinned':
    '相容參數：true 等價於 boot_mode=full，false 等價於 none；同時傳入時以 boot_mode 為準',
  'agent.mcp.tool.update.disclosure': '觸發場景說明（傳入 null 清空）',
  'agent.mcp.tool.update.validTo': '過期時間（ISO 8601 帶時區，傳入 null 改為長期有效）',

  'agent.mcp.tool.delete.desc': '軟刪除一條記憶（移入資源回收筒，可在管理介面恢復）',
  'agent.mcp.tool.delete.id': '記憶短 ID（如 m-234abc）或精確標題',
  'agent.mcp.tool.delete.expectedVersion': '預期版本號',
  'agent.mcp.tool.delete.changeSummary': '刪除或退場原因（使用{language}，寫入版本歷史）',

  'agent.mcp.tool.listCredentials.desc':
    '檢索或列出目前存取金鑰允許使用的託管憑證中繼資料（含 slug、名稱、網址、使用者名稱、標籤、欄位名稱與允許場域，絕不回傳機密值）。單次建議只傳 url 或 query 之一；未命中時可空參全列兜底',
  'agent.mcp.tool.listCredentials.url':
    '依網址、網域或 IP:連接埠精確/父域比對（如 https://panel.example.com 或 192.0.2.20:5432）',
  'agent.mcp.tool.listCredentials.query': '依服務名稱、簡稱、slug、使用者名稱、網址或標籤分詞檢索',
  'agent.mcp.tool.listCredentials.limit': '最多回傳條數，預設 50，上限 200',

  'agent.mcp.tool.saveCredentials.desc':
    '加密儲存或更新一條託管憑證。名稱與用途說明統一使用{language}（專有名詞、網址、帳號與識別碼保持原樣）。使用者發來或部署產生的帳密/權杖應直接呼叫此工具入庫，排查中偶遇 .env 等既有秘密待任務尾聲詢問後再存；回覆僅一句告知且絕不複述明文。新建遇同 slug 或同可見 (host, username) 會回傳 409 與既有非密摘要；更新既有項目時須傳 slug 與 expected_updated_at，傳入 secret 會寫入該憑證的預設欄位（見清單「預設欄位」），若僅改非預設欄位（如 database 的 password、ssh 的 passphrase）或中繼資料請省略 secret 改傳 fields',
  'agent.mcp.tool.saveCredentials.label':
    '憑證顯示名稱，使用{language}（如「家庭 NAS 管理員」「GitHub 發佈權杖」）',
  'agent.mcp.tool.saveCredentials.url':
    '選填：服務登入網址、介面位址或主機:連接埠（多條換行分隔，自動標為明文索引；嚴禁帶嵌入式口令或含密碼的 DSN）',
  'agent.mcp.tool.saveCredentials.username': '選填：登入使用者名稱或帳號（自動標為明文索引）',
  'agent.mcp.tool.saveCredentials.secret':
    '主秘密值（新建必填、更新選填；更新時寫入該憑證的預設欄位，僅改其他欄位時請省略）',
  'agent.mcp.tool.saveCredentials.fields':
    '選填：附加鍵值對欄位（host/port/database 預設明文，其餘預設機密；更新省略 secret 時可直接修改指定欄位）',
  'agent.mcp.tool.saveCredentials.description': '選填：補充用途說明（使用{language}）',
  'agent.mcp.tool.saveCredentials.realms': '選填：適用場域清單（不傳時沿用金鑰預設場域）',
  'agent.mcp.tool.saveCredentials.tags': '選填：檢索標籤清單',
  'agent.mcp.tool.saveCredentials.slug': '選填：指定憑證識別碼（新建省略時自動產生；更新時必填）',
  'agent.mcp.tool.saveCredentials.expectedUpdatedAt':
    '選填：更新既有憑證時的樂觀鎖時間戳（取自清單或 409 衝突摘要中的 updatedAt）',

  'agent.mcp.tool.revealCredentials.desc':
    '按需讀取單條託管憑證的指定欄位明文（每次必錄安全稽核並受限頻保護）。僅用於瀏覽器自動登入、互動表單或無命令列場景；命令列任務仍優先用 kioku run 盲注。絕不在回覆或記憶中複述明文',
  'agent.mcp.tool.revealCredentials.slug': '目標憑證識別碼（來自 kioku_list_credentials）',
  'agent.mcp.tool.revealCredentials.fields':
    '選填：要讀取的欄位名稱陣列（最多 8 個；省略則僅讀預設主欄位）',
  'agent.mcp.tool.revealCredentials.purpose':
    '必填：本次讀取用途的簡短說明（使用{language}，寫入安全稽核日誌）',
} as const satisfies Record<keyof typeof zhCNAgentMcpMessages, string>
