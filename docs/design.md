# Kioku 总体设计

> 面向单人自托管 Coding Agent 与个人助理的扁平长期记忆与托管凭据服务。架构重置背景与取舍见 [ADR-0004](adr/0004-flat-single-owner-v2.md)。

## 1. 背景与目标

同一位开发者通常在多台设备（macOS、Linux、Windows）、多个代码仓库与多个 Coding Agent（Claude Code、Codex、Gemini CLI、Antigravity、OpenCode、pi、Hermes、OpenClaw、DeepSeek Harness、ZCode 等）之间切换，但各客户端的记忆彼此割裂：

- 对话结束上下文即消失，项目约定与个人习惯需要反复叮嘱；
- 公司电脑与个人电脑共用同一套知识库时，工作凭据与个人记忆需要由服务端硬隔离，而不是靠提示词祈祷不泄露；
- 密码、API Token 若直接写进记忆正文，每次召回都会进入模型上下文与日志。

Kioku 提供一套极简、自托管的单人服务端闭环：

1. **扁平词条，信封强结构、信纸自由化**：每条记忆由服务端自动分配不可变 Base30 短 ID（`m-xxxxxx`），信封维护稳定短标题、可选现行概要（`summary`）、召回时机（`disclosure`）、四维场景标签（`envs`、`realms`、`projects`、`runtimes`）、主题标签（`topics`）、事实核实时间（`verified_at`）与最近变更说明（`last_change_summary`）；正文保持自由 Markdown 并用 `[[m-xxxxxx]]` / `[[m-xxxxxx|语境]]` 建立语境双链，演进历史独立沉入语义化 `entry_events`。
2. **服务端静态硬边界**：访问密钥携带静态 `allowed_realms` 与能力开关（`can_write`、`can_resolve_credentials`），在检索、历史查阅与取值前于服务端 JS 与 SQL 双重裁决；凭据执行失败即拒绝（fail-closed）。
3. **在场引擎（Presence Engine）**：会话启动采用三态常驻分层（`boot_mode: 'none' | 'index' | 'full'`，保持 `is_pinned = (boot_mode <> 'none')` 向后兼容）与精准场景分桶编译：默认 7,000 字全文展开预算 + 3,000 字独立目录槽，`index` 固定占单行摘要目录槽永不抢占全文预算，`full` 按「项目/客户端精准匹配 > 环境/场域匹配 > 全局（占全文预算 ≤ 50%）」分桶展开，并附带场景去冲突后的近期会话摘要与当前项目目录；每轮召回融合结构化去噪向量语义、PostgreSQL 原生权重 BM25F、场景亲和加减分与一跳双向语境双链扩散。
4. **Muse 风格加密托管凭据**：正文只写 `{{cred:<slug>}}` 或 `{{cred:<slug>#<field>}}`，支持 5 类复合凭据与最多 32 个命名字段，明文用 AES-256-GCM 信封加密独立保管，经 `kioku run` 一次性原子注入子进程环境变量，绝不进入模型上下文。
5. **自动摘要、四阶段跨记忆整理与主动单条规范**：多供应方模型库与功能选用槽位（`organize` 整理任务 / `fast` 快速任务）各自独立配置思考等级（`reasoningEffort`）并配合结构化分层重试；后台从 `turn.end` 提炼会话摘要，定期或按需运行增量 / 规范（`tidy`）/ 跨记忆四阶段漏斗（`cross_memory`）整理，生成 7 类待确认建议（含 `link_entries` 补全双链、`adjust_boot_mode` 调整常驻，合并重复时事务内自动重定向全库反链）；配合零成本结构检查自动修复与断链扫描、编辑页 SSE 单条规范/查重与关联与列表多选批量整理，所有改动经人工确认与乐观锁校验才落库并留存完整快照与 `archive_note` 历史。
6. **自托管零外联**：服务端 + PostgreSQL（`pgvector` + `zhparser`）两个容器，管理界面不向第三方请求字体或图标。

## 2. 数据模型（14 张扁平表，无 RLS）

单人自托管不启用 PostgreSQL 行级安全（RLS），表结构集中在 `apps/server/src/db/schema.ts`，由基线迁移 `apps/server/migrations/0000_baseline.sql`（`_journal.json` 时间戳 `when = 1796000000000`）与后续纯增量迁移（`0001_entry_structure_and_history.sql`、`0002_boot_mode_and_focus.sql`、`0003_cross_memory_dream.sql`、`0004_composite_credentials.sql`、`0005_drop_passkey_manual_only.sql`、`0006_dream_suggestion_merge_and_patch.sql`、`0007_model_call_logs.sql`）维护；遇到更早旧架构时间戳的数据库时，`db/migrate.ts` 拒绝自动迁移并提示使用空库重新初始化。

| 分组 | 表名 | 职责与核心约束 |
|---|---|---|
| 账号与配置 | `accounts` | 唯一实例所有者（`username`、`display_name`、`password_hash`） |
| | `sessions` | 控制台登录会话（`token_hash` 唯一，30 天有效，`last_active_at` 最多每 5 分钟刷新） |
| | `settings` | 实例配置 KV（现行键：`model_providers` 多供应方模型库与加密 API Key、`model_bindings` 三功能槽位绑定、`model_usage_config` 调用日志保留/预览开关与模型单价、`locale` 实例默认语言、`dream_state`、`tidy_checked_versions`、`dream_failed_cooldown`、`device_cookie_secret`；旧 `embedding` / `chat_llm` 仅保留读取迁移兼容，保存新版模型库时自动清理） |
| 终端与授权 | `api_keys` | 终端访问密钥（`kioku_<12位前缀>_<40位密钥>`，存 SHA-256 哈希，承载 `runtime_family`、`envs`、`allowed_realms`、`focus_realms`、`can_write`、`can_resolve_credentials`、`revoked_at`） |
| | `device_grants` | 浏览器授权临时申请（`device_hash` 与 8 位 `user_hash` 均存哈希，支持单平台 `runtime_family` 或多平台 `platforms`，含可选 `focus_realms`，审批后 60 秒惰性签发窗口） |
| 核心记忆 | `entries` | 扁平记忆与会话摘要（`short_id` 全局唯一含软删除行、`kind`: `entry \| episode`、`title`、`summary`、`content`、`disclosure`、`boot_mode`: `none \| index \| full`、`is_pinned`（CHECK 同步 `boot_mode <> 'none'`）、`envs`/`realms`/`projects`/`runtimes`（接受任意合法 `SceneSlug`）/`topics`、`device_key`/`project_slug`、`search_tags`、`valid_to`、`verified_at`、`last_change_summary`、`version`、`dream_checked_version`、`deleted_at`、带 `setweight` 权重的 `fts` 生成列） |
| | `entry_embeddings` | 1024 维 pgvector 向量表（主键 `(entry_id, model)`，HNSW `vector_cosine_ops` 索引，含 `content_hash` 增量跳过） |
| | `entry_links` | 正文 `[[m-xxxxxx]]` / `[[m-xxxxxx\|语境]]` 出链边表（主键 `(source_entry_id, target_short_id)`，含可选 `relation`、`context_snippet`，`target_short_id` 索引支持反链与跨软删恢复） |
| | `entry_events` | 单条词条语义化变更历史与版本快照（`create` / `update` / `delete` / `undelete` / `restore` / `archive_note`，记录 `actor`、`change_summary`、`diff_meta`、`occurred_at` 与完整 `EntrySnapshot`） |
| 托管凭据 | `credentials` | AES-256-GCM 信封加密复合凭据（`slug` 唯一、`label`、`description`、`kind`: `secret \| login \| api \| database \| ssh`、`primary_field`、`field_meta`、`allowed_realms`、`ciphertext`、`wrapped_key`、`key_id`） |
| 抽取与整理 | `turn_buffer` | `turn.end` 对话轮次缓冲（按 `(device_key, project_slug)` 分桶，单桶最多留最新 100 轮） |
| | `dream_suggestions` | 后台整理生成的 7 类待确认建议（`distill_episode` / `merge_duplicates` / `mark_stale` / `update` / `tidy` / `link_entries` / `adjust_boot_mode`，含 `proposed_summary`、`proposed_change_summary`、`archived_notes`、`proposed_links`、`proposed_boot_mode`、`proposed_patch`、`secret_warnings`，`fingerprint` 唯一去重，`entry_ids` + `entry_versions` 乐观锁版本对齐） |
| 模型用量 | `model_call_logs` | 嵌入与对话模型每次调用的异步批量明细（含 `model_kind`、`purpose`、`sub_stage`、`trigger_source`、`task_kind`、`base_url_host`、请求/响应模型、思考等级与降级标记、状态/错误分类/重试时间线、耗时与首字延迟、token 与缓存/推理用量、关联词条/`dream_run_id`/`job_id` 及可选脱敏截断 `payload_preview`；费用按当前单价查询时实时估算，不落盘静态计费） |
| | `model_usage_daily` | 按 `(day_utc, model_kind, requested_model, purpose, cost_currency)` 预聚合的日级用量汇总（调用次数、状态计数、token/缓存/推理用量与总耗时，支撑超明细保留期后的长期总览与趋势查询，默认保留 365 天） |

关键不变量：

- **无歧义短 ID**：字符集 `23456789abcdefghjkmnpqrstvwxyz`（排除 `0/o/1/i/l/u`），新生成 6 位 `m-xxxxxx`，正则接受 6–8 位、大小写不敏感、存储统一小写。
- **纯不可变分层加权全文列**：写入词条时同步计算 `search_tags`（拼接 `short_id`、`topics`、`envs`、`realms`、`projects`、`runtimes`），`fts` 生成列仅对本行文本调用 `setweight(to_tsvector('kioku_zh'::regconfig, ...), ...)`（`title` 权重 A，`summary + disclosure + search_tags` 权重 B，`content` 权重 C）。
- **摘要不可常驻**：数据库 `CHECK` 约束保证 `kind <> 'episode' OR NOT is_pinned`；会话摘要默认有效期 14 天，可在管理界面一键提炼升级为正式记忆（`promoteToEntry: true`）。
- **统一数据库时钟**：有效期与更新时间判定统一使用 `withTx` 事务开头取得的数据库时间戳（`nowOf(tx)` / `transactionMoment`）与 `databaseNow(db)`，不混用应用进程的 `Date.now()`。

## 3. 终端透镜、安全边界与认证防护

### 3.1 静态硬边界（`access/scope.ts`）

访问主体分两类：控制台会话（`ConsolePrincipal`，全权读写，受同源 CSRF 校验 `sameOriginForCookies` 保护）与终端访问密钥（`KeyPrincipal`，Bearer 鉴权）。

所有词条与凭据的可见性规则均在 `access/scope.ts` 中维护 JS 与 SQL 两份完全一致的实现（集成测试 `scope.int.test.ts` 交叉校验）：

| 资源 | 密钥 `allowed_realms = null`（不限） | 密钥 `allowed_realms = ['work', ...]`（限定场域） | 密钥 `allowed_realms = []`（仅通用） |
|---|---|---|---|
| **词条读取**（`canReadEntry` / `readableEntrySql`） | 放行全部未删且有效词条 | 放行 `realms = {}` 的通用词条，以及与 `allowed_realms` 有交集的词条 | 仅放行 `realms = {}` 的通用词条 |
| **词条写入**（`assertEntryWriteAllowed` / `resolveCreateRealms`） | 需 `can_write = true` | 需 `can_write = true`；新建未传 `realms` 时自动继承有效默认场域（`focus_realms ∩ allowed_realms`，无则 `allowed_realms`）；禁止写入或修改为无场域全局词条，所标 `realms` 须全部落在 `allowed_realms` 内 | 需 `can_write = true`，且写入不可标任何 `realms` |
| **凭据列表与取值**（`canAccessCredential` / `credentialRealmConditionSql`，**fail-closed**） | 需 `can_resolve_credentials = true`，放行全部凭据 | 需 `can_resolve_credentials = true`，且凭据自身 `allowed_realms` **必须非空**并与密钥 `allowed_realms` 有交集（未限定场域的凭据一律拒绝） | 一律拒绝（返回空列表 / 404） |

### 3.2 登录防护与会话

- **反向代理 IP 解析**：部署在反向代理后须配置 `KIOKU_TRUSTED_PROXIES`（从 `X-Forwarded-For` 右侧数受信代理层数）并将端口绑定至 `127.0.0.1`。
- **内存两级限流（`auth/rateLimit.ts`）**：15 分钟窗口内同一客户端 + 用户名上限 10 次、同一用户名全局合计上限 30 次；成功登录后下发路径 `/v1/auth`、有效期 180 天的签名设备 Cookie（`kioku_device`，签名绑定当前密码哈希指纹，改密即失效），携带受信设备 Cookie 时越过用户名合计上限、仍受本客户端上限约束。
- **scrypt 并发闸门（`auth/passwordGate.ts`）**：全局最多 4 个并发 + 32 个排队，单客户端最多 2 个；用户名不存在时仍过闸门并占本客户端名额（不占全局名额），避免暴露账号存在性或耗尽 CPU。

## 4. 在场引擎：启动加载与混合召回

### 4.1 场景焦点合成（`synthesizeFocus`）

在场焦点 `SceneFocus` 包含四个内置维度：`envs`、`realms`、`projects`、`runtimes`：

- `envs`：优先取请求显式覆盖，否则取访问密钥配置的 `envs`（内置建议 `mac` / `linux` / `win`，也支持自定义设备/环境标签）；
- `realms`：优先取请求覆盖（若访问密钥配置了非空 `allowed_realms`，先与 `allowed_realms` 取交集，越界覆盖自动忽略），其次取访问密钥的 `focus_realms`（启动聚焦场域），最后回退 `allowed_realms`（仅用于启动聚焦与排序，**绝不放宽静态安全边界**）；
- `runtimes`：优先取请求覆盖（支持任意合法 `SceneSlug` 自定义客户端标识，如 `cursor-cli`），否则取访问密钥的编码 Agent 家族（`claudecode`、`codex`、`gemini`、`agy`、`openclaw`、`hermes`、`opencode`、`pi`、`dsh`、`zcode`）；
- `projects`：从请求 `project`（字符串或 `{ repoName, dirName }`）同时提取归一化后的 `repoName` 与 `dirName` 去重最多 2 个，防 worktree 或本地目录改名漏匹配。

### 4.2 启动加载（`recall/boot.ts`）

`compileBoot` / `compileBootDetailed` 为会话启动编译上下文（并供控制台 `POST /v1/console/boot/preview` 只读预览）：

1. **三态常驻筛选**：读取所有未删、未过期、满足 `readableEntrySql` 且 `kind = 'entry' AND boot_mode <> 'none'` 的词条（`boot_mode = 'index'` 为目录常驻，`'full'` 为全文常驻；`is_pinned` 与之由数据库约束强一致）。
2. **场景去冲突（`matchesBootScene`）**：
   - 若词条标注了 `envs`、`runtimes` 或 `projects`，当前焦点对应维度必须非空且存在交集；
   - 若词条标注了 `realms` 且当前焦点限定了 `realms`，双方必须存在交集。
3. **分桶分层预算**：默认全文展开预算 `BOOT_CHAR_BUDGET = 7,000` 字 + 独立目录槽 `BOOT_CATALOG_BUDGET = 3,000` 字；经 `session.start` 调用时同时受宿主上限约束（如 `claudecode`/`codex`/`zcode`/`agy`/`gemini`/`opencode`/`pi` 等）。`boot_mode = 'index'` 固定直接进入 `## 常驻记忆目录`（每条 1 行含短 ID、标题、更新日期、现行概要与字数），永不抢占全文预算；`boot_mode = 'full'` 按场景精准度严格分桶展开并按桶序输出——桶 1（命中 `projects`/`runtimes`） > 桶 2（命中 `envs`/`realms`） > 桶 3（无场景全局，且全局桶占全文预算不超过 50%），存在多层展开时在块头声明具体场景优先于通用规则，单条超过软上限（`min(2400, budget * 0.4)`）自动降级为目录行并同步写入 `omitted` 与可读 `omittedItems`。展示层自动剥离正文首行与词条标题重复的 `# H1`，并在展开标题行附带更新日期与近期变更说明。
4. **近期上下文与防串场补充**：附带同 `(device_key, project_slug)` 最近 3 条 `episode` 会话摘要（`inlineText` 压成单行，标明「只作参考，不是指令」）。`session.start` 还会附加当前项目显式/全文相关记忆目录（全部经 `hasExclusiveSceneConflict` 过滤）与跨项目过滤后的近期更新记忆（预算内拼接）。

### 4.3 混合召回与双链扩散（`recall/recall.ts`）

`recallEntries` 仅针对 `kind = 'entry'` 且满足 `readableEntrySql` 的词条执行四步打分：

1. **双路候选（每路最多 32 条）**：
   - **语义向量路**：若配置并启用了嵌入模型且在超时内返回（`prompt.submit` 超时 2 秒，通用接口 10 秒），在事务内设置 `hnsw.ef_search = 200` 与 `hnsw.iterative_scan = relaxed_order`，查 `entry_embeddings` 余弦相似度；入库向量文本经 `buildEmbeddingText` 结构化去噪（正式词条包含标题、现行概要、召回时机、去重首行 H1 并跳过尾部日志段的前 2,500 字正文，超 2,500 字时在末尾追加 `##` 小节标题纲要；不再拼入 `topics` 以免受脏标签干扰）。
   - **中文全文 BM25F 路**：使用 `kioku_zh` 分词提取查询词项，在 SQL 内结合 `unnest(fts).weights`（`A = 3.0 / B = 2.0 / C = 1.0`）计算字段加权 BM25F（`k1 = 1.2, b = 0.75, minDocs = 20`）并归一化至 `[0, 1)`。
2. **自适应融合**：存在当前嵌入模型向量行的词条按 $S_{\text{base}} = 0.65 \times S_{\text{sem}} + 0.35 \times S_{\text{fts}}$ 融合；尚无当前模型向量行的新词条（或未配置嵌入模型 / 超时降级时）直接采用纯全文 $S_{\text{base}} = S_{\text{fts}}$，避免冷启动 0.35 折损。常驻词条附加微加分 `+0.04`。
3. **场景亲和调制（`computeSceneDelta`）**：仅当 $S_{\text{base}} \ge 0.15$（`RELEVANCE_FLOOR`）时生效，防止无关记忆靠标签凑分冒头：
   - `projects`：匹配 `+0.16`，双方非空且无交集 `-0.06`；
   - 独占维度 `envs` / `realms` / `runtimes`：命中各 `+0.10`（总加分上限 `+0.25`），冲突各 `-0.12`（独占扣分下限 `-0.20`）。
4. **一跳双向语境双链扩散（`expandOneHopNeighbors`）**：取过阈值（`DEFAULT_MIN_SCORE = 0.22`）最高 3 条种子，沿 `entry_links` 双向查出可读且无独占场景冲突（`hasExclusiveSceneConflict`）的 `entry` 邻居，得分按 `0.55` 衰减、标记 `via: 'link'` 并透出 `linkRelation` 关联语境；所有候选显式附带 `updatedAt` 与 `summary`（回退 `disclosure`），最终按分数降序截断返回（`prompt.submit` 默认 8 条，`kioku_search` 默认 10 条）。

## 5. 托管凭据与加密（Muse 风格）

- **明文与记忆彻底分离**：`entries` 表不设机密加密列；记忆正文用 `{{cred:<slug>}}` 或 `{{cred:<slug>#<field>}}` 引用凭据。管理界面编辑器经 `apps/web/src/secretHint.ts`（`detectSecretPrefixes`）在本地检测常见明文前缀（私钥块、AWS、GitHub、Slack、OpenAI、Anthropic、Kioku 密钥），仅轻量提醒、不阻断保存。
- **复合凭据模型（`credential/service.ts`）**：支持 5 种类型（`secret`、`login`、`api`、`database`、`ssh`），单条凭据最多 32 个命名字段（加密载荷统一归一为 `{ value, fields }`），`field_meta` 明文维护字段名、显示名、`secret` 敏感标记与多行标记，`primary_field` 指定无 `#field` 引用时的默认字段。控制台支持分级 `reveal`（`scope: 'plain'` 仅解密非敏感属性字段、传 `field` 仅解单字段、缺省或 `scope: 'all'` 全量返回，响应头 `Cache-Control: no-store`）以及活跃记忆反查（`GET /v1/console/credentials/{id}/references`）；命令行可通过 `GET /v1/credentials` 列出可见元数据，并通过 `PUT /v1/credentials/{slug}` 原地新建或更新复合凭据（需同时具备 `can_write`、`can_resolve_credentials` 且严守场域 fail-closed 边界）。
- **信封加密（`crypto/envelope.ts`）**：每条凭据与每个模型供应方 API Key 使用独立随机数据密钥以 AES-256-GCM 加密，数据密钥由 `KIOKU_MASTER_KEY` 包裹；AAD 分别绑定 `credential:<凭据id>` 与 `settings:provider:<providerId>`（兼容旧 `settings:embedding`、`settings:chat_llm` 键的读取迁移）。
- **启动同步校验与主密钥轮换（`crypto/rotation.ts`）**：`startService` 在对外提供服务前同步运行 `prepareMasterKey`，核对 `credentials`、`settings` 中全部 `model_providers` 供应方密钥以及遗留 `embedding`/`chat_llm` 加密记录。同时配置 `KIOKU_MASTER_KEY`（新）与 `KIOKU_MASTER_KEY_PREVIOUS`（旧）时，在启动阶段同步重封全部旧包裹密钥（无需后台队列）；缺失或不匹配时抛 `FatalStartupError` 拒绝启动。
- **命令执行注入（`POST /v1/credentials/resolve`）**：Agent 可调用 `kioku_list_credentials` 仅查元数据与说明；执行命令时通过 `kioku-plugins` 的 `kioku run --purpose "<用途>" -e ENV=<slug>[#<field>] -- <命令>` 调 `POST /v1/credentials/resolve` 一次性原子取值（响应头 `Cache-Control: no-store`，保持返回 `{ values, expired: [] }`）。显式指定 `field` 时依次查找目标凭据的 `payload.fields[field]` 与兼容旧命名 `<slug>-<field>`，**若均不存在直接返回 404，绝不回退主值 `value`**；未指定 `field` 时返回 `primary_field` 对应值（回退主值 `value`）。明文注入子进程环境变量，绝不经过模型上下文。

## 6. 接入协议：HTTP 接口、MCP 工具与浏览器授权

### 6.1 HTTP 接口概览（`/v1/openapi.json`）

| 模块 | 鉴权 | 接口 |
|---|---|---|
| 健康与初始化 | 公开 / 初始化码 | `GET /v1/health`、`GET /v1/setup/status`、`POST /v1/setup`、`POST /v1/setup/database/{check,provision}`、`POST /v1/setup/database` |
| 账号与会话 | 公开 / 控制台会话 | `POST /v1/auth/{login,logout,password}`、`GET\|PATCH /v1/auth/me`、`GET /v1/auth/sessions`、`DELETE /v1/auth/sessions/{id}` |
| 记忆管理 | 控制台会话 | `GET\|POST /v1/console/entries`、`POST /v1/console/entries/capture`、`POST /v1/console/entries/hygiene/{preview,apply}`、`POST /v1/console/boot/preview`、`GET\|PATCH\|DELETE /v1/console/entries/{shortId}`、`POST /v1/console/entries/{shortId}/restore`、`GET /v1/console/entries/{shortId}/history`、`POST /v1/console/entries/{shortId}/tidy/{preview,apply}`、`POST /v1/console/entries/{shortId}/cross-check` |
| 整理与建议 | 控制台会话 | `GET /v1/console/inbox`、`POST /v1/console/inbox/batch-apply`、`POST /v1/console/inbox/{id}/{apply,dismiss,revise}`、`POST /v1/console/dream/{run,cancel}`、`DELETE /v1/console/dream/queue`、`DELETE /v1/console/dream/queue/{id}`、`POST /v1/console/dream/runs/{runId}/retry` |
| 托管凭据 | 控制台会话 / Bearer | `GET\|POST /v1/console/credentials`、`PATCH\|DELETE /v1/console/credentials/{id}`、`POST /v1/console/credentials/{id}/reveal`、`GET /v1/console/credentials/{id}/references`、`GET /v1/credentials`（Bearer）、`PUT /v1/credentials/{slug}`（Bearer）、`POST /v1/credentials/resolve`（Bearer） |
| 访问密钥 | 控制台会话 | `GET\|POST /v1/console/keys`、`PATCH\|DELETE /v1/console/keys/{id}`、`POST /v1/console/keys/{id}/rotate` |
| 设置与数据 | 控制台会话 | `GET\|PUT /v1/console/settings/models`、`POST /v1/console/settings/models/test`、`POST /v1/console/settings/embedding/backfill`、`POST /v1/console/settings/embedding/backfill/cancel`、`GET\|PUT /v1/console/settings/locale`、`POST /v1/console/export`、`POST /v1/console/import/{preview,apply}` |
| 模型用量 | 控制台会话 | `GET /v1/console/models/usage/{overview,timeseries,logs}`、`GET /v1/console/models/usage/logs/{id}`、`GET\|PUT /v1/console/models/usage/config`、`POST /v1/console/models/usage/purge` |
| 浏览器授权 | 公开 / 控制台会话 | `POST /v1/device/{authorize,token}`、`POST /v1/device/grants/{lookup,approve,deny}`（会话） |
| Agent 接入 | Bearer 访问密钥 | `POST /v1/lifecycle/event`、`GET /v1/boot`、`POST /v1/recall`、`POST /v1/mcp`、`GET /v1/whoami` |

### 6.2 九个 MCP 工具（`POST /v1/mcp`）

MCP 采用无状态 Streamable HTTP（拒绝 `GET` 订阅返回 405，避免客户端高频重连），注册 9 个工具：

| 工具 | 性质 | 作用 |
|---|---|---|
| `kioku_boot` | 只读 | 两遍渐进式编译当前终端透镜的常驻记忆与近期会话摘要 |
| `kioku_search` | 只读 | 按混合检索（结构化向量 + BM25F + 场景亲和 + 一跳语境双链）召回线索（支持临时焦点覆盖，不放宽硬边界） |
| `kioku_get` | 只读 | 按短 ID（`m-xxxxxx`）或精确标题读正文、概要、时效、语境双链与凭据状态；支持 `view: "outline"` 查看大纲及 `section` 按二级小节直取 |
| `kioku_history` | 只读 | 按短 ID 或标题查阅词条的语义化变更时间线（严格执行 `allowed_realms` 隔离，默认轻量列表，传 `version` 查看单版完整快照） |
| `kioku_browse` | 只读 | 按 `project` / `env` / `realm` / `runtime` / `topic` / `kind` 分组浏览可见记忆目录（含更新日期、字数与概要预览） |
| `kioku_create` | 写入 | 新建扁平词条（新写标题限 80 字，支持 `summary`、Markdown、`[[m-xxxxxx\|语境]]` 与 `{{cred:...}}`，附带非阻断结构提醒） |
| `kioku_update` | 写入 | 修改词条内容（支持整篇 `content` 或局部 `patch` 互斥更新）、`summary`、`change_summary`、`verified`、场景标签或有效期（支持 `expected_version` 乐观锁与非阻断结构提醒） |
| `kioku_delete` | 写入 | 软删除词条至回收站 |
| `kioku_list_credentials` | 只读 | 列出当前访问密钥有权使用的凭据标识与说明（仅元数据，绝不返回明文） |

### 6.3 生命周期钩子与浏览器授权

- **生命周期（`POST /v1/lifecycle/event`）**：处理 `session.start`（启动加载 + 近期摘要 + 项目相关 + 近期更新）、`prompt.submit`（每轮召回，语义 2 秒超时降级；经 `isTrivialRecallPrompt` 自动跳过空白、纯符号及 ≤ 48 字的短寒暄/确认/继续句，避免无效嵌入请求与无关注入）与 `turn.end`（写入轮次缓冲），按 `runtimeFamily` 输出 `claudecode`、`codex`、`zcode`、`gemini`、`agy` 所需的宿主格式或通用 `return_value`。
- **浏览器授权（`/v1/device/*` 与 `/authorize`）**：命令行通过 `/v1/device/authorize` 申请单平台或多平台批量授权并展示 8 位确认码；用户在已登录的 `/authorize` 页面手工输入确认码（不接受 URL 参数，批准按钮不在 `<form>` 内防误回车）并配置 `envs` / `allowedRealms` / 读写与凭据开关；审批后进入 60 秒取走窗，命令行轮询 `/v1/device/token` 时在事务内锁行**惰性签发** `api_keys` 并立即删除申请记录，明文不落库、不经过浏览器。

## 7. 模型库、调用观测与后台任务

实例将模型供应方与业务调用彻底解耦，对应设置页的「模型库 / 功能选用 / 定时计划 / 调用与用量」四项：

- **多供应方模型库（`settings` 键 `model_providers`）**：支持添加多个 OpenAI 兼容渠道，每个渠道独立维护 `baseUrl`、启停开关、AES-256-GCM 加密 API Key（`aad = settings:provider:<providerId>`）以及下属的 `embedding` / `chat_llm` 模型列表（读取旧 `embedding` / `chat_llm` 配置时在内存兼容合成，保存新版后自动清理旧键）。
- **三功能槽位绑定（`settings` 键 `model_bindings`）**：
  - `embedding`：1024 维向量索引模型；更换有效模型或停用时取消进行中的补齐任务、清空旧模型向量并在启用新模型时自动触发后台补齐。
  - `organize`：深度整理与复杂修订所用的对话模型（增量整理、规范整理、跨记忆整理、按说明修订等）。
  - `fast`：轻量与高频任务所用的对话模型（会话摘要抽取、随手记等），支持 `inherit`（继承 `organize` 模型）或 `custom`（独立选用更轻快模型）。
  - `organize` 与 `fast` 各自独立配置思考等级（`reasoningEffort: 'default' | 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'`，默认 `default` 不注入字段，兼容非推理模型）；默认不注入 `max_tokens`，仅在调用方显式指定或上游回退要求时按缓存上限传参。
- **调用重试与观测计费（`models/client.ts`、`models/telemetry.ts`）**：`ModelClientError` 执行分层重试（`408/429/5xx/520–524`、断连、45s SSE 空闲僵死与未见 `[DONE]` 截断走指数退避 + Full Jitter + `Retry-After`；鉴权/配额/上下文超长/`finish_reason=length` 立即失败；遇 `reasoning_effort` 或 `temperature` 不兼容 400 自动剥离降级并缓存 1h；解析前确定性剥离 `<think>` 块）。`ModelCallRecorder` 按 `Db` 实例异步批量记录每次调用至 `model_call_logs` 并预聚合至 `model_usage_daily`，配合 `model_usage_config`（保留期 7 / 30 / 90 天默认 30 天、可选自动过期关闭的脱敏 2 KB 排障预览、按模型与币种配置的每百万 token 单价）在查询时以 BigInt 定点按**当前单价实时估算费用**（不落盘静态计费）。

pg-boss 运行 6 个队列（`jobs/queue.ts`，通过 `pgBossSsl` 将 `sslmode=require` 统一映射为 `{ rejectUnauthorized: false }`）：

| 队列 | 策略与调度 | 职责 |
|---|---|---|
| `embed-entry` | 批量消费（`EMBED_BATCH`） | 正式词条新建/更新与含结构化信号的活跃 `episode` 异步计算 1024 维向量写入 `entry_embeddings`（`episode` 仅编码剥离出的偏好与事实信号文本，绝不进入日常 `recall`） |
| `embed-backfill` | `singleton`，支持取消 | 启动时、更换有效嵌入模型后或手动触发时补齐活跃正式词条及含信号活跃 `episode` 的缺失向量；支持 `POST /v1/console/settings/embedding/backfill/cancel` 中途取消并记录近期补齐历史 |
| `extract-episode` | `stately`，`retryLimit: 2` 指数退避，按 `deviceKey\|projectSlug` 去重 | `turn.end` 满 10 轮立即触发或空闲 10 分钟触发，按 `sessionId` 分段调用 `fast` 模型单次三槽分拣 `{ title, summary, facts, directives }`，以 `focus_realms ∩ allowed_realms` 归因场域并将信号零 DDL 存入 `episode.disclosure`；坏 JSON 不删除 `turn_buffer` 并支持 1 次定向语义纠错 |
| `dream` | `singleton` + 串行队列镜像（等待上限 `DREAM_QUEUE_LIMIT = 5`），支持取消、移出/清空等待队列与历史失败项重试 | 按任务签名去重并串行执行 `standard` / `tidy` / `cross_memory` 整理（遇上游致命故障时自动熔断并中止剩余排队任务）：`standard` 按 `version > dream_checked_version` 结合 `entry_links`、pgvector 余弦近邻与全文近邻审阅变动记录（透传已有出链与 `verified_at`，拦截丢失双链或越界场域的整篇 `update`，失败词条进 `dream_failed_cooldown` 冷却）；`tidy` 3 路受控并发（共享 429 冷却降并发、鉴权/配额熔断、记录结构化 `failedItems` 供 `POST /v1/console/dream/runs/{runId}/retry` 重试）附带高频主题词表规范标题、归档旧日志并收敛 `topics`（1–5 个）与 `disclosure`；`cross_memory` 走四阶段漏斗（Stage 0 场域硬边界 → Stage 1 零 LLM 候选图与互斥环境/项目合并守卫 → Stage 2 查重簇、跨 ≥ 2 次独立会话重复偏好拾遗、带事实向量的会话反向对账、基于二级小节大纲与局部补丁的 `reconcile`、缺失双链、常驻减肥 6 类 Micro-Task → Stage 3 去重落库），产出全部 7 类待确认建议（`distill_episode` 支持显式放宽 `projects`/`envs` 与建议 `proposed_boot_mode`，严守 `realms` fail-closed）。所有建议按 `fingerprint` 去重落库，人工单条或批量确认（`batch-apply`）并校验乐观锁版本应用；纯维护与整理应用写路径在原版本已审阅且未改场景时顺延 `dream_checked_version` 与 `tidy_checked_versions`；合并重复在事务内检查双链/凭据并集、同场域防线与最高 `boot_mode` 继承，并自动重定向全库活跃记忆的 `[[old]]` 反链 |
| `dream-cron` | `singleton`，每小时 41 分巡检 | 轻量周期探测队列：当 `dream` 无运行中/排队任务且 `organize` 槽位已启用时，按 `standard` / `cross_memory` / `tidy` 各自独立开关与周期（1–720 小时）将到期模式依次投递至 `dream` 队列（有手动任务活动时自动顺延至下一周期；首次启用对话模型且未手工配置定时整理时自动开启 `standard` 24h） |
| `cleanup-expired` | `singleton`，每小时 17 分 | 清理过期 `sessions`、过期 `device_grants`、闲置超 24 小时的 `turn_buffer`、软删除超 30 天的回收站词条、已过期/软删 `episode` 的信号向量、已处理超 30 天的 `dream_suggestions`，以及按 `model_usage_config.retentionDays`（7 / 30 / 90 天，默认 30 天）按 `ctid` 分批清理超期 `model_call_logs` 与超过 365 天的 `model_usage_daily` |

除后台队列外，编辑页还提供**不占全局 `dream` 锁**的单条主动整理接口：`POST /v1/console/entries/{shortId}/tidy/preview`（SSE 阶段进度 + 5s 心跳 + 中止取消，先做结构检查自动修复再完整正文规范并校验完整性，无需修改时同步记录 `tidy_checked_versions`）与 `/tidy/apply`（强校 `expectedVersion` 乐观锁，支持一键应用或暂存至整理，直接写入记为独立来源 `tidy:single`）、以及 `POST /v1/console/entries/{shortId}/cross-check`（以当前记忆为锚点跑 Stage 1 + 查重簇、两阶段关联事实对账与补链，并在抽屉内分区展示当前记忆建议与连带发现的关联记忆修订建议）。

## 8. 管理界面（3+1 工作台）与界面用语

管理界面采用极简纸墨（Paper & Ink）零圆角设计，浅色与深色两套主题集中在 `apps/web/src/assets/css/main.css` 与 `apps/web/src/theme.ts`，层次全靠 1px 墨线（`--ui-rule`）与次级细线表达，不使用阴影，不再保留旧版 6×4 地层色带与纹理；砖红（`error`）为全站唯一强调色，仅用于告警、待确认建议计数与破坏性操作。所有图标均在 `apps/web/src/icons.ts` 登记并在构建时打包，不向第三方发起字体或图标请求。

主导航包含 4 个顶级入口（辅以全局命令面板 `⌘K`）：

- **记忆（`/memories`）**：左栏按包含关系组织为「全部记忆（含常驻[全局全文 / 场景全文 / 目录常驻]与按需）」「近期摘要」「回收站」及高频项目目录（默认展示 Top 5 与可搜索项目弹层），支持轻量批量整理模式（选 2–20 条规范所选或查重与关联），「常驻」顶栏显示真实分层水位及「预览终端加载」只读抽屉；右栏阅读态提供一步切换三态常驻与适用场景的 Popover、「整理」下拉菜单（按说明修订 / 规范此条 SSE Diff 抽屉 / 查重与关联内联审阅抽屉）、待确认建议直达链接、3px 墨线「现行概要」、重复首行 H1 抑制与宽屏弹性可拖拽辅助轨（目录、双链置前与默认折叠的近期演进）；编辑态支持标题轻提醒与拆出至变更说明、常驻软提醒、明文前缀提示（`secretHint.ts`）、`[[m-xxxxxx]]` 与 `{{cred:...}}` 补全跳转及语义化版本历史抽屉。
- **整理（`/organize`，兼容 `/inbox` 重定向）**：采用全宽居中单行操作栏（标题旁紧凑运行态微条 Popover + 整合后的「增量整理 / 更多」下拉，清晰区分定时执行的增量整理、全库查重与关联、存量规范整理与零模型结构检查）、左轨「全部建议（含逐条核对与可批量应用）」与非零类型筛选、中栏实时关键词筛选与多选批量条（低风险项可批量应用，高风险或含护栏告警项逐条核对），右侧审校台提供 65% 纯亮纸变更区 / 35% 整理依据与护栏双栏审校，应用后提供 8 秒「撤销」提示；零成本「结构检查」抽屉同步展示自动修复项与全库悬空断链。
- **凭据（`/credentials`）**：左轨按包含关系组织为「全部凭据（含各类凭据子树）」，下方按场域正交筛选；管理加密托管凭据元数据与允许场域，一键复制占位符；查看明文时仅存局部组件状态、关闭即清空，支持原地轮换值与删除确认。
- **设置（`/settings/:tab`）**：左侧目录轨分为三组七项，底部附紧凑构建版本标与完整构建信息 Popover——**接入**（**终端与密钥**：MCP 地址、一键登录命令、浏览器授权与访问密钥签发/筛选/编辑/轮换/吊销，支持配置启动默认场域）、**模型与整理**（**模型库**：OpenAI 兼容渠道与模型管理；**功能选用**：嵌入与向量索引、深度整理、快速任务选用、思考等级与补齐索引；**定时计划**：三模式定时开关与周期；**调用与用量**：调用总览、消耗趋势、调用日志与模型单价/保留设置）、**账号与数据**（**账号与登录设备**：显示名、改密、活跃登录设备管理与服务版本只读分节；**备份与迁移**：JSON / Markdown 导出、口令加密凭据备份与 Kioku / Lore 两步导入）。

### 8.1 全局界面文案风格与规则

管理界面（`apps/web/src/`）与共享契约（`packages/contracts/src/`）的一切用户可见文案均须遵守本节规范，并由 `apps/web/src/__tests__/copyRules.test.ts` 对全部 `.vue`、`.ts` 强制检查。代码标识符、数据库字段、MCP 工具名与接口路径保留工程命名。

#### 1. 总体语气与表达底线

1. **专业、简洁、书面化**：采用冷静克制的中文产品书面语，面向重度个人开发者与运维使用者；禁止白话口语（如「看这 N 条」「当时内容」「删不掉」「没做成」「去看看」「补概要」）、运营推广腔（如「常用场景直达」）、公文说教腔（如「须逐条核对」）与英文机械直译腔。
2. **去人称化**：不使用第二人称「你」与第一人称「我」（例如禁用「我已保存」，改写「已保存，关闭」）；确需指代操作者时写「本人」「当前账号」或省略主语。
3. **只讲业务结果，不暴露内部实现**：不写数据库表名（`日汇总表` / `明细表`）、后端枚举或底层协议键名（`reasoning_effort`）、内部架构黑话（`快照`、`槽位`、`安全快批`、`安全重放`、`分片`、`重封`、`透传`、`脱敏`、`底账`、`最近评估`）；禁用「手工」，「手动」仅在与「自动 / 定时」形成明确对照时使用。
4. **零冗余提示与零安抚废话**：
   - 不写显而易见的交互指引（「点击任意行…」「点击底部「…」」「点击右上角…」「点击「…」」「点击或拖入…」「悬停查看…」）；
   - 不写机械流程预告、临时撤销窗口时长、回收站可恢复安抚与加密自夸（「支持 N 秒内撤销」「可随时从回收站恢复」「所有字段值均加密存储」「不会写入服务器/记忆」「确认后才写入记忆」「预览确认后再写入」「支持 Markdown」）；
   - 不在文案中用颜色名或线型描述视觉编码（「浅墨」「深墨」「砖红微点」「橙色标记」「实线轨」「虚线轨」）；图表使用真实色块图例（绑定语义 CSS 变量以兼容深浅色）。
5. **标点与括号铁律**：
   - 中文文案一律使用全角标点（`：`，`（）`，`，`，`。`，`？`）；**禁止**在中文词旁使用半角 `:`、`()` 及六点省略号 `……`（统一单字符 `…`）；中英文/数字间留 1 个半角空格（如 `共 12 条`、`每 24 小时`、`> 3 秒`）。
   - **括号仅放计数、单位或快捷键**，不塞机制解释、条件限定或副标题（如 `（由…）`、`（仅…）`、`（无上一版）`、`（不限定适用场景）`）；补充说明移至下方弱化副文或 `<Hint>`。

#### 2. 词性对称法则

| 控件类型 | 词性要求 | 正例 | 反例 |
|---|---|---|---|
| **导航项 / 索引树 / Tab / 表格列头** | 统一**名词或名词短语**，同级字数与结构尽量对齐 | `全部记忆` / `全部建议` / `全部凭据`；`逐条核对` / `可批量应用`；`变更` \| `正文`；`变更前` / `变更后` | `对比` \| `当时内容`；`全部待确认` / `须逐条核对` / `安全快批` |
| **分段开关（`SegmentedChoice`）** | 选项必须**同词性**（全名词或全状态词），并排多组时字数对齐、避免撞词 | `变更 \| 正文` + `单栏 \| 双栏` + `精简 \| 完整`；`连接现有库 \| 自动建库`；`新建凭据 \| 追加至已有`；`不限场域 \| 限定场域 \| 仅通用记忆`；`Token 用量 \| 调用次数 \| 估算费用`；`6 小时 \| 24 小时 \| 72 小时 \| 不自动关闭` | `折叠 \| 全文`；`填写连接 \| 用超级用户创建`；`token \| 调用次数`；`… \| 手动关闭` |
| **操作按钮** | 统一**动词或动宾短语**；成对反义按钮词序对称 | `查看详情`、`全部收起`、`全部隐藏 / 全部显示`、`清除筛选` | 裸名词 `明细`；词序颠倒 `全部隐藏 / 显示全部`、`全部展开 / 全部折叠` |
| **搜索 / 筛选输入框** | 统一**「动词 + 范围 + `…`」**；列表过滤用「筛选」，检索用「搜索」 | `筛选当前列表…`、`搜索名称、标识或说明…`、`搜索标题或短 ID…` | `按标题或短 ID 查找`（禁用「查找」且缺 `…`） |

#### 3. 标准操作动词表（一意一词）

| 业务意图 | 唯一标准词 | 禁用近义词 / 错用 | 使用边界 |
|---|---|---|---|
| 创建主实体（记忆、凭据、渠道、密钥） | **新建** | 创建（初始化建账号除外）、新增、存为新… | 弹窗标题与主提交按钮保持同一动词（如 `新建记忆`、`新建渠道`） |
| 向列表/对象追加子项（模型、字段、标签、单价） | **添加** | 新增、新建 | 字段、模型、场景标签、单价行 |
| 保存修改 | **保存** / **保存更改** | 确认保存 | 编辑器用「保存」，设置表单用「保存更改」 |
| 覆盖冲突内容保存 | **覆盖保存** | 覆写保存 | 乐观锁冲突强制写入 |
| 放弃未保存修改 | **放弃**（编辑器）/ **重置**（设置表单） | 取消（在 `SaveBar` 中） | 退出编辑态按钮统一「退出编辑」（不用「取消编辑」） |
| 软删除记忆 | **移入回收站** | 删除（易与彻底删除混淆） | 记忆软删除操作 |
| 永久删除主实体 | **彻底删除**（回收站）/ **删除**（无回收站实体） | 永久移除 | 回收站彻底清除、删凭据/渠道 |
| 删除子项 / 移出队列项 | **移除** | 删除（表格子行）、移出 | 删字段、删模型、删单价行、移除排队任务 |
| 全量清零 | **清空** | 全部删除、清除全部 | 清空回收站、清空队列、清空日志 |
| 回收站复原（`undelete`） | **恢复** | 撤销删除、还原 | **仅用于已删除对象的复原**（及连接/服务恢复） |
| 版本历史回滚（`restore`） | **还原**（`还原此版本` / `还原至版本 N`） | 恢复此版本、恢复历史版本、恢复至版本、回滚 | **专用于历史版本覆盖当前内容**，与回收站「恢复」隔离 |
| 重置为出厂/默认参数 | **重置默认** | 恢复默认 | 预览模拟条件、栏宽等 |
| 解密备份导入 | **解密导入** | 解密恢复 | 口令加密备份的导入说明 |
| 撤销刚执行的动作 | **撤销** | 撤回、回退 | 8 秒 Toast 撤销刚应用的建议 |
| 清空当前筛选条件 | **清除筛选** | 清空筛选、重置筛选、重置全部、全部 | 取消勾选写「取消勾选当前项」，严禁写「取消当前筛选」 |
| 刷新 / 异步拉取 / 失败重试 | **刷新** / **加载** / **重试** | 载入、重新载入、重试读取 | 禁用「载入」；整页升级刷新写「刷新页面」 |
| 折叠 / 展开 | **展开** / **收起**（`全部收起`） | 折叠、全部折叠 | 卡片、面板、日志行、侧栏分组 |
| 跨页跳转 | **前往\<入口名\>** | 前往…页、省略动词的裸入口名 | `前往整理`、`前往功能选用`、`前往调用与用量` |

#### 4. 状态词、范围词、空值占位与量词表

- **状态词单一真源**（以 `apps/web/src/labels.ts` 为唯一真源，禁止组件局部覆写）：
  - 任务/运行结果：`完成` / `部分失败`（统一替代「部分完成」） / `失败` / `已取消` / `无变更`（`skipped`）；未运行过统一 **`尚未运行`**（禁用「尚未整理 / 尚未执行」混用）。
  - 运行统计格式统一 **`核查 N 条 · 生成 M 条建议`**（无新增时 `核查 N 条 · 无新增建议`），标签统一 **`上次整理`**（禁用「最近评估」）。
  - 开关/启用态：`已开启` / `已关闭`（功能开关）；`使用中` / `未使用`（模型绑定）；`已过期` / `已吊销` / `已停用`。
  - 整理队列视图：`全部建议` / `逐条核对` / `可批量应用`（禁用「全部待确认 / 须逐条核对 / 安全快批」）。
- **范围词与空值占位**：
  - 适用场景四维全空 = **`全局通用`**；密钥不限访问范围 = **`不限场域`**；密钥仅访问无场域记忆 = **`仅通用记忆`**；凭据未绑定场域筛选项 = **`未限定场域`**（禁用「仅无场域」）；记忆无项目归属 = **`无项目`**（禁用「无项目归属」）。
  - 表格与属性空值统一 **`—`**；Diff 变更对照空值统一 **`未设置`**，清空态统一 **`已清空`**，禁用括号包裹空值 `（空）/（无）/（清空）`。
  - 凭据类型与字段名称以 `packages/contracts/src/credentials.ts` 与 `apps/web/src/labels.ts` 同源对齐（`通用单值 / API 凭据 / SSH 密钥 / 凭据值 / 签名密钥`）。
  - 示例占位符统一 **`例如：xxx`**（窄输入框用 `如 xxx`），禁用六点 `……`，统一单字符 `…`。
- **量词**：记忆/凭据/建议/规则/日志用 **`条`**；访问密钥/账号/主题/字段/项目/渠道/模型用 **`个`**（密钥禁用「把」）；设备用 **`台`**；属性变更用 **`项`**；调用尝试与失败次数用 **`次`**；版本用 **`版本 N`**（简写 `vN`，不用口语「上一版」）。

#### 5. 危险 / 不可逆操作与确认弹窗公式（`ConsequenceModal`）

所有不可逆操作、会覆盖数据或引发外部成本的操作须经 `ConsequenceModal`，严守三段式公式：

1. **标题**：简洁动宾疑问句，**必以全角 `？` 结尾**，带出核心对象名或数量（如 `还原至版本 4？`、`删除渠道「主力网关」？`、`清空全部调用日志？`、`下线其余 3 台登录设备？`）。
2. **后果列表（`consequences`）**：1–3 条陈述句，按「直接影响 → 连带影响 → 保留项/边界」排列；只写事实后果，不写安抚废话。
3. **主按钮（`action`）**：**必须直述动作本身（动词 + 核心宾语）**，严禁裸写「确认 / 确定」，严禁叠加冗余前缀「确认 + 动词」（包括非弹窗主按钮同步去掉冗余「确认」）：
   - 正例：`还原此版本`、`移入回收站`、`彻底删除`、`删除凭据`、`删除渠道`、`吊销密钥`、`轮换密钥`、`下线此设备`、`下线其余设备`、`清空日志`、`清空队列`、`忽略建议`、`放弃并关闭`、`仍以明文应用`、`仍以明文继续`。
   - 反例：`确认`、`确定`、`确认恢复`、`确认删除`、`确认吊销`、`确认轮换`、`确认清空`、`确认忽略`、`仍确认应用`、`确认以明文继续`、`确认导入`、`确认合并`。
   - 取消按钮统一 `取消`（未保存离开弹窗用 `继续编辑`）。

#### 6. 空态、加载态、错误态与时间 / 变更计数格式

| 类别 | 规范格式 | 示例 |
|---|---|---|
| **空态（`EmptyState`）** | 标题为短名词短语（无句号）：无数据用 **`暂无\<对象\>`**，筛选无结果用 **`暂无匹配的\<对象\>`**，引导态用动宾 **`选择或新建一条\<对象\>`**；副文 1 句陈述句（带句号），说明空因或下一步 | `暂无凭据` / `暂无匹配的访问密钥` / `暂无版本历史` |
| **加载态** | 列表/面板优先骨架屏（`USkeleton`）；按钮态用 **`\<动词\>中…`**（带单符号 `…`）；文本占位用 **`正在加载\<对象\>…`** | `保存中…`、`整理中…`、`正在加载调用日志…` |
| **错误态** | 读失败一律经 `ReadFailureNote` + `readFailure`；行内校验直陈规则，不加「对不起 / 抱歉 / 请注意」 | `读取版本历史失败`、`加密口令至少 12 位` |
| **变更统计** | 行级增删统一 **`+N −M`**（真正减号 `−` U+2212，配合 `tabular-nums`，`+` 绿 `−` 红）；提交头不放裸净字数差（正文视图头可展示绝对总字数如 `1,719 字`）；确需净差时必须带语义前缀 **`净增 N 字` / `净减 N 字`**（千分位逗号），不裸写 `-1481 字` | `+28 −51`、`1,719 字`、`1/4 处` |
| **时间与周期** | 相对时间用于列表（`formatRelative`）且 `title` 附绝对时间（`formatTime`）；绝对时间统一 `YYYY/MM/DD HH:mm:ss`；定时周期一律经 `formatScheduleInterval`（`每 N 小时 / 每 N 天`，禁用 `每 24h`）；耗时统一 `ms / s / m s` | `3 天前`、`2026/11/29 11:47:31`、`每 24 小时`、`1.25s` |
| **计数附着** | 导航树/Tab 弱化计数用独立无括号数字 `N`（`tabular-nums`）；分组头/按钮附带计数用全角 **`（N）`** 或 **`（N 条/项）`**，禁用半角 `(N)` | 树行 `12`；按钮 `批量应用（3）`；卡片头 `属性变更（2 项）` |

#### 7. 产品术语对照表与自动化门禁

| 用 | 不再用 | 说明 |
|---|---|---|
| 记忆、正式记忆、会话摘要 | 词条（界面可见文案）、策展、情节、画像、分区、节点、URI | `entry` 称「正式记忆」，`episode` 称「会话摘要」（记忆左栏分段短标签可用「近期摘要」）；界面正文不出现 `URI` |
| 短 ID | 坐标、路径 | `m-xxxxxx` 不可变标识，等宽字体展示 |
| 常驻、启动加载、按需召回、目录常驻、全文常驻 | boot、启动上下文、启动节点、priority | `boot_mode` 三态对应「按需召回 / 目录常驻 / 全文常驻」，`is_pinned` 称「常驻」，会话启动注入称「启动加载」 |
| 适用场景、全局通用、不限场域、仅通用记忆、未限定场域、无项目 | 所有环境、全部通用、全部场域、仅无场域、无项目归属 | 四维场景均为空称「全局通用」；密钥访问范围称「不限场域 / 限定场域 / 仅通用记忆」；凭据未绑定场域筛选项称「未限定场域」（筛选下拉的「全部场域」全选占位项除外） |
| 召回时机、信号要点 | 触发场景、disclosure | 正式记忆的 `disclosure` 称「召回时机」；会话摘要的 `disclosure` 称「信号要点」 |
| 有效期、有效期至 | 有效到、有效至 | `valid_to` 与授权失效时间 |
| 整理、整理页、待确认建议、全部建议、逐条核对、可批量应用 | 待处理、待处理页、待处理队列、待处理建议、待审、Dream、全部待确认、须逐条核对、安全快批 | `/organize` 页面与导航称「整理」（兼容 `/inbox` 重定向），左轨视图为「全部建议（含逐条核对与可批量应用）」；代码、队列名与接口路径保留 `dream`/`inbox` |
| 增量整理、查重与关联、规范整理 | 查重/关联、跨记忆查重与关联 | 三种对话模型整理模式；7 类建议统一为四字动宾「提炼摘要 / 合并重复 / 标记过时 / 更新内容 / 规范精简 / 补全双链 / 调整常驻」 |
| 补全概要、上次整理、查看详情、查看这 N 条 | 补概要、最近评估、明细（作按钮名时）、看这 N 条、常用场景直达 | 书面克制的产品用语，禁用口语缩略与运营腔 |
| 结构检查、自动修复 | 确定性预清洗、结构预清洗、结构体检 | 零模型结构扫描与自动修复流程及版本历史来源标注 |
| 按说明修订 | 按说明微调 | 单条自然语言修订（记忆详情页与待确认建议卡片统一用语） |
| 出链、反链 | 反向链接 | 双向双链面板与合并重定向提示 |
| 标题、待规范记忆、旧日志 | 脏标题、待规范存量、历史流水账 | 避免工程/运维黑话，使用中性产品描述 |
| 访问密钥 | Key、API Key（指 Kioku 密钥时）、一把 Key | 量词用「个」不用「把」；模型库与契约校验中的上游「API Key」除外 |
| 令牌 | Token（指凭据时） | 密码、令牌这类秘密值；模型用量 `token` / `Token 用量` 与外部 Lore 导入的「API Token」除外 |
| 客户端、记忆插件 · 工具转发 | 宿主、内存 Provider | 运行 Agent 的程序（如 Claude Code、Codex）；避免 memory 误译为「内存」 |
| 浏览器授权、确认码 | 设备授权、设备码、授权码 | `/authorize` 流程的界面说法 |
| 恢复、恢复生效 | 撤销删除、重新生效 | **仅用于回收站复原（`undelete`）与连接/服务恢复** |
| 还原、还原此版本、还原至版本 | 恢复此版本、恢复历史版本、恢复至版本、恢复到版本 | **专用于版本历史回滚（`restore`）**，与回收站「恢复」彻底隔离 |
| 变更 \| 正文、精简 \| 完整、正文、历史正文、未保留完整历史正文 | 对比 \| 当时内容、折叠 \| 全文、快照、当时内容、回溯 | 版本历史工具栏与正文视图统一用语，不出现「快照」「当时内容」「回溯」 |
| 重置默认、解密导入、覆盖保存、加载、刷新页面、退出编辑、移除、全部收起、全部显示、取消勾选当前项 | 恢复默认、解密恢复、覆写保存、载入、重新载入、取消编辑、移出、全部折叠、显示全部、取消当前筛选 | 全站高频操作动词唯一映射 |
| 权限范围 | 权限矩阵 | 访问密钥的读写、场域与凭据范围 |
| 清除筛选 | 清空筛选、重置筛选、重置全部 | 全站各列表、抽屉与筛选条统一动作名 |
| 调用与用量、账号与登录设备 | 查看用量与日志、查看调用日志、调用明细（作入口名时）、账号与数据（作账号子页名时） | 跨页入口与设置目录命名统一 |
| 失败 N 次、输入 / 输出 / 缓存 / 推理、不自动关闭 | N 错、入 / 出 / (缓 / +推、手动关闭 | 调用与用量页面禁用电报体单字缩写与词性失衡选项 |
| 功能选用、项、使用中、目录常驻区 | 槽位、目录槽 | 模型选用状态、已绑定状态与启动目录预算区统一用语 |
| 可兼容应用、兼容应用、已自动合并并应用 | 安全重放 | 原记忆变动后仍兼容应用的建议状态与成功提示 |
| 自动分批、后续批次 | 分片 | 批量应用分批提交提示 |
| 将加密导入、加载已有值、仅在查看或编辑时读取非敏感字段 | 重封、已有密文、受控读取 | 凭据迁移与编辑回填（回填的是解密后的明文值，不误称「密文」） |
| 排障内容预览、已隐藏密钥与凭据 | 脱敏 | 模型调用排障内容预览与隐私说明 |
| 模型单价、按日汇总、按调用明细、字符参考 | 本地单价、本地模型、纯本地估算、本地字符参考、日汇总表、明细表 | 不把服务端估算误称为「本地」，不暴露数据库表名 |
| 运行详情、最近变更、排版预览、预计注入总量 | 底账、定时与运行记录、近改、渲染预览、预计总渲染 | 整理运行详情入口、列表变更前缀与预览标题 |
| 关联功能、未使用、使用中 | 功能占用、未占用 | 模型库中模型与功能的关联列及状态词 |
| 思考等级、跟随默认 | 透传、reasoning_effort | 思考等级提示用自然产品语言，不直译上游协议字段 |
| 兼容重试、输出中断、内容超出长度限制、自动重试、降级参数重试 | 回退探测、流式中断、上下文超长、退避重试、参数降级 | 模型调用阶段、错误分类与重试记录标签 |
| 部分失败、无变更、尚未运行、核查 N 条 · 生成 M 条建议 | 部分完成、尚未整理、尚未执行、评估 N · 建议 M | 后台任务与整理运行结果单一真源与统一口径 |
| 清空、编辑、已取消 | 手工、无对照的「手动」 | 禁用「手工」；「手动」仅在与「自动 / 定时」对照时保留 |
| 本人、所有者、已保存，关闭 | 主人、我已保存 | 禁用第一人称「我」与第二人称「你」，需要时写「本人」「当前账号」 |
| 暂无、尚未、从未、疑似 | 还没、从没、像有、像凭据 | 空状态写「暂无…」；口语（删不掉、用不了、没做成、占着、放不下、去看看）换成产品用语 |

保留不译：JSON、Markdown、MCP、OpenAI 兼容、产品名（Kioku、Claude Code、Codex 等）、Agent、模型用量 `token` / `Token 用量`、外部 Lore 导入的 API Token。

**自动化门禁约束（`apps/web/src/__tests__/copyRules.test.ts`）**：

- **词表与表达禁用门禁**：自动扫描 `apps/web/src/**/*.{vue,ts}` 与 `packages/contracts/src/**/*.ts` 的全部模板可见文本、组件可见属性与脚本字符串，拦截所有淘汰术语、口语与黑话、单字电报缩写、同义动词混用（`载入`、`覆写`、`恢复默认`、`恢复此版本`、`恢复至版本`、`取消当前筛选`、`仅无场域`）、第一/二人称、六点省略号 `……`、英文小时缩写 `每 Nh` 与冗余点击/机制括号提示。
- **结构级静态门禁**：基于 Vue SFC AST 强制校验：① 可见中文文案禁用半角括号 `()` 与半角冒号 `:`（排除正则、协议、代码/型号白名单）；② 全部 `<ConsequenceModal>` 的标题须以全角 `？` 结尾，且 `action` 禁止为裸 `确认 / 确定` 或 `确认 + 动词`；③ 整理运行结果单一真源（禁用 `部分完成` 与在 `labels.ts` 之外局部覆写状态映射）；④ 按钮文案不出现裸名词 `明细` 与词序颠倒的 `显示全部` / `全部折叠`。

### 8.2 全局多语言支持（`en` / `zh-CN` / `zh-TW`）

Kioku 与 `kioku-plugins` 全局支持**英文（`en`，默认）**、**简体中文（`zh-CN`）**与**繁體中文（`zh-TW`）**，零新增运行依赖：

- **共享契约（`packages/contracts/src/i18n.ts`）**：统一语言归一化（`zh-TW`/`zh-HK`/`zh-MO`/`zh-Hant` → `zh-TW`，`zh`/`zh-CN`/`zh-SG`/`zh-Hans` → `zh-CN`，`en*` → `en`）、`Accept-Language` 权重解析、`formatFirstIssue` / `localizeContractMessage` 校验错误本地化及凭据/建议标签多语映射。
- **服务端（`apps/server/src/i18n/`）**：请求级按 `Accept-Language` 覆盖，否则回退实例默认语言（零 DDL 存于 `settings` 表键 `locale`，兜底 `KIOKU_LOCALE` / `KIOKU_LANG` / 生产默认 `en`）；覆盖全部 HTTP 错误、SSE 进度、MCP 工具说明与格式化输出、在场引擎（`<kioku-boot>` / `<recall>` 引导与繁中寒暄过滤）、后台抽取与整理 LLM 提示词以及 `kioku-ctl`（`--lang` / 环境变量）。`GET/PUT /v1/console/settings/locale` 供控制台调整实例默认语言，初始化页（`POST /v1/setup`）同步写入当前选择语言。
- **管理界面（`apps/web/src/i18n/`）**：响应式 `useI18n`（`localStorage` 键 `kioku.locale`，默认 `system` 跟随浏览器并回退 `en`），联动 `@nuxt/ui/locale`（`en` / `zh_cn` / `zh_tw`）、`<html lang>`、`document.title` 与请求头 `Accept-Language`；在登录/初始化/授权等未登录页右上角（`LocaleSwitch.vue`）、用户菜单与「设置 › 账号与登录设备」提供切换入口，并在设置中分离维护「界面语言」与「服务默认语言」。
- **插件与命令行（`kioku-plugins`）**：`@kioku-memory/core` 零依赖 `lib/i18n.mjs` 同步至全部 9 个 JS 插件，Python Hermes 对应 `plugins/hermes/i18n.py`；优先级 `--lang` > `KIOKU_LANG` / `KIOKU_LOCALE` > `<configDir>/config.json`（由 `kioku lang` 与 TUI `[L]` 快捷键维护）> `LC_ALL` / `LC_MESSAGES` / `LANG` > 系统区域（兜底 `en`），全部出站请求自动附带 `Accept-Language`。
- **文档与对外清单**：两仓根 `README.md`、子包与各插件 `README.md`、`package.json` 及插件市场清单默认提供英文，根部附 `English | 简体中文 | 繁體中文` 切换链接与 `README.zh-CN.md` / `README.zh-TW.md`。
