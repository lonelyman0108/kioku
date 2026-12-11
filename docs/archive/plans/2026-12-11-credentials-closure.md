> 归档于 2026-12-12（已完成）：凭据解耦、派生索引、MCP 存取闭环、凭据界面重构、整理凭据简化与三语用词统一已合入 main（#306–#308，插件仓 `kioku-plugins#71`、`kioku-plugins#72`），现行设计见 [docs/design.md](../../design.md)。

# 凭据管理解耦、存取闭环与跨平台可用性计划（Kioku）

> 一个主题一份计划，覆盖从决策到收尾的全过程，持续勾选。
> 状态：已完成（已归档）　　开始：2026-12-11　　负责人：维护者 / agent
> 全部完成后，在文件第 1 行补充归档说明（`> 归档于 YYYY-MM-DD（已完成）：…`），用 `git mv` 移至 `docs/archive/plans/`（保持原文件名不变），并在 [docs/archive/README.md](../README.md) 中补登记索引。

## 背景、目标与核心原则

当前 Kioku 凭据底座（AES-256-GCM 信封加密、多字段 KV、fail-closed 场域边界、审计日志、口令加密导入导出）已经完备，但面向日常协作的存取链路存在 4 处核心断层：
1. **存不进去**：MCP 仅暴露只读的 `kioku_list_credentials`，缺少写入工具；插件引导未说明何时保存凭据。
2. **找不出来**：网址、用户名等非敏感属性藏在密文里，无法按 URL / IP:端口 / 关键词检索。
3. **取用单轨卡死**：仅允许 `kioku run` 环境变量注入，浏览器登录等交互场景无可控直取路径；同时 `kioku run` 仅在 Claude Code 下开箱可用，其余平台未打通本地 profile 回退；授权页默认关闭凭据开关导致新终端功能隐身。
4. **明文反漏与多余耦合**：用户在聊天中贴入凭据后，`turn.end` 原样落库 `turn_buffer` 并送往摘要模型；同时记忆与凭据之间维护了一套 `{{cred:slug}}` 占位符语法与反查链路，徒增跨模块耦合却并未解决存取闭环。

核心执行原则：
1. **彻底解耦记忆与凭据**：记忆模块只管自然语言知识（地址、端口、拓扑、服务说明、账号角色），凭据模块是独立密码保险箱，二者代码与心智零互相依赖；彻底移除 `{{cred:slug}}` 占位符体系，存量记忆正文中的既有字面量按普通文本处理，不做数据库重写。
2. **第一性原理与最小增量**：Kioku 凭据库独立自洽，不与外部密码库绑定，不提前抽空壳 `Provider` 接口、不新增核心表（保持 15 表不变）、不重写底层加密模型；只做直接打通存取闭环的高确定性改动。
3. **通用文本形态、严守边界**：保留通用多字段 KV + 多行文本（单字段上限 16,384 个 UTF-16 字符），天然支持账密、Token、AK/SK、JSON、PEM 及偶发私钥等文本形态；不为特殊类型造专用解析器、二进制附件、TOTP 或 `kioku run -f` 文件注入。
4. **安全、兼容与行数棘轮**：保留 `credentials.slug` 主键，`POST /v1/credentials/resolve`、`GET /v1/credentials`、`PUT /v1/credentials/{slug}`、`GET /v1/whoami` 与导出包保持向后兼容；MCP 直取独立受控于默认关闭的 `can_reveal_credentials` 且严禁复用控制台无鉴权 `reveal()`；所有改动严守 `scripts/lint/file-size.allowlist` 只减不增红线。

---

## 状态总览

更新于 2026-12-12：主仓（#306–#308）与插件仓（`kioku-plugins#71`、`kioku-plugins#72`）全部代码、界面重构、整理凭据提示简化、三语用词统一、独立代码审查与跨平台 E2E 验收均已完成并合入 `main`（插件仓发版待维护者确认版本号后另行发起）。

| 阶段 | 仓库 | 进度 | 状态 | 结束标志 |
|---|---|---|---|---|
| 0 · K0 彻底拆除 `{{cred:slug}}` 耦合（纯减法） | `kioku` | 5/5 | 已完成 | 移除占位符解析、反查、右轨引用、编辑器凭据插签与保留条款，`memory/` 与 `credential/` 零交叉调用，收紧白名单并过门禁（#306） |
| 1 · K1 派生索引列与非致命回填 | `kioku` | 5/5 | 已完成 | 迁移 `0013` 合入，4 处写入点接入派生索引，启动非致命回填与单测通过（#306） |
| 2 · K2 权限位拆分与授权页改造 | `kioku` | 6/6 | 已完成 | 迁移 `0014` 与三层非法组合校验合入，UI 默认勾选 `can_resolve`、独立暴露 `can_reveal`（#306） |
| 3 · K3 MCP 存取闭环、提示词与防漏 | `kioku` | 7/7 | 已完成 | `list` 增强（三档 URL + 四档关键词排序）+ `save` + `reveal` + `turn_buffer` 全局 LRU 清洗 + 三语提示词合入（#306） |
| 4 · K4 前端重构、整理简化与三语用词统一 | `kioku` | 4/4 | 已完成 | 凭据界面单栏重构与统一字段编辑、整理页轻量化位置标记、全站「注入 / 读取明文」三语统一（#306–#308） |
| 5 · P1–P3 插件跨平台 `kioku run` 与 CLI/TUI 同步 | `kioku-plugins` | 3/4 | 已合入主干（发版另行发起） | OpenClaw/OMP 白名单、`kioku run` 回退链、OpenCode `shell.env`、TUI 凭据权限行拆分与 5 平台 E2E 全部合入（`kioku-plugins#71`、`#72`）；P4 发版待维护者另行发起 |
| 6 · 端到端验收、文档同步与归档 | `kioku` / `kioku-plugins` | 3/3 | 已完成 | V1 设计文档与 `AGENTS.md` 同步、V2 全场景实机验收与多轮独立审查、V3 计划归档全部完成 |

---

## 整体架构设计

### 1. 正交双模块架构总览

记忆（Memory）与凭据（Credentials）彻底拆分为两个不直接相关的独立模块：
- `memory/` 不再持有 `credentialService` 依赖；
- `credential/` 不再扫描 `entries` 表；
- 两者仅在 Agent 协作层自然配合：Agent 读记忆获得地址/端口/服务名/账号角色，随后直接去凭据模块按 URL / 关键词 / 全列摘要检索并取用。

```mermaid
flowchart LR
  User["用户 / 浏览器 / 终端"] --> Agent["Coding Agent / 个人助理"]

  subgraph Mem["独立模块 1：记忆管理 (entries)"]
    M1["纯自然语言记忆 - IP / 域名 / 端口 / 拓扑 / 账号角色"]
    TB["turn_buffer 入库前全局 LRU 精确清洗 (>=8字)"]
  end

  subgraph Gate["凭据权限与路由层"]
    TS["credentialToolset(key) 单一判定源"]
    Scope["AccessScope allowed_realms fail-closed"]
    Limit["MCP reveal 限频 (10m/20次) + audit_logs"]
  end

  subgraph Cred["独立模块 2：凭据管理 (credentials)"]
    Idx["明文派生索引列 uris / username (仅 secret=false)"]
    Search["确定性匹配排序引擎 (3档 URL / 4档关键词 / 空参兜底)"]
    Vault["AES-256-GCM 密文载荷 fields + fieldMeta (唯一事实源)"]
    Backfill["backfillCredentialIndex() 启动非致命逐行补算"]
  end

  Agent -- "kioku_search / kioku_get" --> M1
  Agent -- "turn.end" --> TB
  Agent -- "MCP: list(url / query / 空参)" --> TS
  Agent -- "MCP: save(label, url, user, secret)" --> TS
  Agent -- "MCP: reveal(slug, fields, purpose)" --> TS
  Agent -- "CLI: kioku run -e VAR=slug" --> Scope

  TS --> Scope
  Scope --> Search
  Search --> Idx
  Scope --> Limit
  Limit -- "复用 resolveForKey" --> Vault
  Vault -- "deriveCredentialIndex()" --> Idx
  Vault -. "写入/读取登记短TTL值" .-> TB
  Backfill -. "prepareMasterKey 之后" .-> Idx
```

### 2. 数据存储与派生索引模型（K1 核心约束）

- **唯一事实源**：加密存储的 `payload.fields` 与 `field_meta` 仍是唯一事实源；`credentials` 表保留 `slug` 主键（保障 `kioku run` 与 CLI 兼容），新增两列 `uris text[] NULL` 与 `username text NULL`，仅作**派生索引**，杜绝双写漂移。
- **严格非密派生规则**（`deriveCredentialIndex(fieldMeta, fields)`）：
  - **仅读取 `secret === false` 的字段**（彻底杜绝 `database` 模板中 `secret: true` 的带密码 DSN `url` 被误抬成明文）。
  - `uris`：字段名在白名单 `url | endpoint | host` 内，trim、去重、最多 8 条；无命中写空数组 `[]`（区别于未回填的 `NULL`）。
  - `username`：取 `secret === false` 的 `username` 字段（trim，空则为 `null`）。
  - 修改 `fieldMeta`（如将字段在明文/机密间切换）强制并入 `needsDecrypt`，确保索引实时同步。
- **4 处写入口全覆盖**：`CredentialService.create`、`applyUpdateInTx`、`upsertForKey` 插入分支，以及绕过 service 直接写表的 `transfer/service.ts` 导入路径。
- **非致命回填**：新增 `0013_credential_index_columns`（`when = 1797300000000`），列默认 `NULL` 表示「尚未回填」。在 `startService` 调用 `prepareMasterKey` **之后**执行独立函数 `backfillCredentialIndex()`：只扫描 `WHERE uris IS NULL`，逐行 `try/catch`（单行损坏记 warn 跳过，绝不抛出 `StartupError` 触发只读 `failed` 态）；`checkMasterKey`（`kioku-ctl status`）保持只读不回填。
- **导出包零变更**：凭据导出本就强制口令加密，`uris`/`username` 作为派生列不写入 `ExportedCredentialRecord`，新旧备份双向兼容；`CredentialMeta` 通过 Zod `.default([])` / `.default(null)` 兼容旧客户端。

### 3. Agent 凭据检索链路与服务端匹配排序规则

全程采用确定性、可预测的轻量规则，全部在 `credentialRealmConditionSql` 权限过滤后的明文元数据（`slug`、`label`、`description`、`uris`、`username`、`tags`）上内存执行，零解密开销：

#### 3.1 Agent 侧 3 招递进检索
1. **有网址 / IP:端口 → 传 `url`**：对话或记忆提供了地址（如 `https://panel.example.com` 或 `192.0.2.20:5432`），优先调 `kioku_list_credentials(url="...")`。
2. **只有服务名 / 简称 / 账号 → 传 `query`**：如查某云服务 Token 或特定账号，调 `kioku_list_credentials(query="...")`。
3. **未命中或命名差异 → 空参全列兜底**：个人凭据库通常数十至数百条，空参 `kioku_list_credentials()` 返回前 50 条非密摘要（附截断提示），Agent 结合上下文扫一眼名称、网址与用户名即可识别目标。
- *工具描述明确引导单次优先只传 `url` 或 `query` 之一，避免英文域名与中文简称同时传入求交集导致误空。*

#### 3.2 服务端匹配与排序规则
- **`url` 匹配（先规范化：补全裸 `host:port`、主机名小写、剥除 80/443 默认端口）**：
  1. **Tier 1（最高优）**：`host` 与 `port` 完全一致（例：`192.0.2.20:5001` 优先命中 `:5001`，不混入同 IP 的 `:8006`）；
  2. **Tier 2**：`host` 完全一致（例：`https://panel.example.com/admin` 命中 `https://panel.example.com`，或裸 IP 列出该机全部端口）；
  3. **Tier 3（仅域名、不含 IP）**：已存凭据的 `host` 是查询 `host` 的父域且按 `.` label 边界匹配（例：已存 `example.com` 命中 `dash.example.com`）。**IP 严禁子串/前缀匹配**（防 `.1` 误配 `.10`）；**域名不做截后两段主域名归并**（防无 PSL 时把 `a.example.com.cn` 误截为 `com.cn`）。
- **`query` 匹配（按空格分词、大小写不敏感，全部词项均须命中 `slug`/`label`/`description`/`username`/`uris[]`/`tags[]` 之一）**：
  1. **Tier 1**：`slug` 精确相等；
  2. **Tier 2**：`label` 精确相等或前缀命中；
  3. **Tier 3**：`uris` 或 `username` 命中；
  4. **Tier 4**：`description` 或 `tags` 子串命中；
  - 同级按 `lastUsedAt DESC NULLS LAST, updatedAt DESC` 排序。

### 4. 权限矩阵与单一判定源（K2 核心约束）

新增 `api_keys.can_reveal_credentials` 与 `device_grants.can_reveal_credentials`（迁移 `0014_api_key_reveal_permission`，`when = 1797400000000`），由单一函数 `credentialToolset(key)` 统一驱动 MCP 工具注册、三语引导文案（并按 `runtimeFamily` 适配 `kioku run` 提示）及 `routes/mcp.ts` 的 403 分类：

| 终端条件 | `list` | `save` | `reveal` | `kioku run` | 说明 |
|---|---|---|---|---|---|
| `allowedRealms = []`（仅通用密钥） | ✗ | ✗ | ✗ | ✗ | 沿用 fail-closed；授权页两项开关置灰并提交 `false` |
| `resolve = false` | ✗ | ✗ | ✗ | ✗ | 不注册任何凭据工具 |
| `resolve = true, canWrite = false, reveal = false` | ✓ | ✗ | ✗ | ✓ | 只读目录 + 命令行注入 |
| `resolve = true, canWrite = true, reveal = false` | ✓ | ✓ | ✗ | ✓ | **授权页 UI 默认勾选**：可查、可存、可 `kioku run` |
| `resolve = true, canWrite = true, reveal = true` | ✓ | ✓ | ✓ | ✓ | **主力机手动开启**：增加受控 MCP 明文直取 |

三层拦截非法组合（禁止 `reveal = true && resolve = false`）：
1. **Contracts**：`superRefine` 覆盖新建、审批、更新三个 schema，非法直接 400。
2. **DB CHECK**：`api_keys` 加 `NOT can_reveal_credentials OR can_resolve_credentials`；`device_grants` 两列可空，以 `COALESCE` 表达等价约束。
3. **PATCH 级联**：更新密钥只传 `canResolveCredentials: false` 时，服务端自动清零 `canRevealCredentials` 并同步写入审计 `changedFields`；UI 关闭 `resolve` 时自动置灰取消 `reveal`。
4. **默认值边界**：`can_resolve_credentials` 默认勾选**仅改前端 UI 初始与重置状态**，API / Contracts / DB 默认值保持 `false`，不破坏脚本化调用与既有接口测试。

### 5. MCP 三工具契约与 `turn_buffer` 防漏（K3 核心约束）

| MCP 工具 | 参数契约 | 核心行为与防呆 |
|---|---|---|
| **`kioku_list_credentials`**（原地增强，不改名） | `url?`, `query?`, `limit?`（默认 50） | 权限过滤后在 JS 按第 3 节规则筛选排序。返回 `slug`、`label`、`description`、`uris`、`username`、字段元信息（绝不含密文）。 |
| **`kioku_save_credential`**（新增） | `label`, `url?`, `username?`, `secret`, `fields?`, `description?`, `realms?`, `tags?`, `slug?`, `expected_updated_at?` | 平铺常用项；`fields` 禁与 `url`/`username`/主字段重名（400）；含 `url`/`username` 存 `kind='login'`（主字段 `password`，`url`/`username` 自动 `secret: false`），否则 `kind='secret'`；空可选字段省略不传空串。从 `upsertForKey` 抽 `saveForKey(mode)` 复用场域校验；撞 `slug` 或当前密钥**可见范围内**撞 `(normalizedHost, username)` 返 409 + `MemoryError.details` 既有非密摘要（绝不泄露不可见凭据）；更新带 `expected_updated_at`，在 `SELECT ... FOR UPDATE` 后用 JS `getTime()` 比对；自动生成 `slug` 撞名重试放事务外或 savepoint；复用 `credential.upsert` 审计动作。 |
| **`kioku_reveal_credential`**（新增） | `slug`, `fields?`（默认主字段，最多 8 个，不提供 `all`）, `purpose`（必填） | **严禁复用控制台无鉴权 `reveal()`**，复用 `resolveForKey` 执行权限/场域校验与 `last_used_at` 更新；复用既有 `credential.reveal` 审计动作（白名单补 `purpose/requestId/source/fields`）；明文仅放响应 `text` 不入 `structuredContent`；不标 `readOnlyHint`；按密钥进程内限频（10 分钟 20 次）。 |

`turn_buffer` 防漏机制：
- 进程内维护**全局**有界短 TTL LRU（15 分钟，不按 `apiKeyId` 分桶，避免 MCP 与 hook 使用不同密钥导致漏洗），由 `save`、CLI `PUT upsert`、`reveal`、`resolve` 登记精确明文值。
- `bufferTurn` 落库前对 `userText`/`replyText` 替换命中值（**最短长度门槛 ≥ 8 字符**），且 **`turnHash` 仍按原文计算**（保障重启去重不失效）。
- **残余风险明示**：用户聊天粘贴明文时，`prompt.submit` 已先将原文送往对话模型与召回嵌入服务；本机制保护 Kioku `turn_buffer` 持久库与后续整理模型。

---

## 核心端到端流程

### 流程 1：存入凭据（用户发来 / 部署生成 / 排查偶发发现）

```mermaid
sequenceDiagram
  actor U as 用户
  participant A as Agent
  participant M as Kioku MCP / 服务端
  participant DB as PostgreSQL
  participant TB as turn_buffer 清洗

  alt 场景 A/B：用户直接发来 或 部署生成
    U->>A: 提供服务地址与账密 / 要求部署新服务
    A->>M: kioku_save_credential(label, url, username, secret)
    M->>DB: 校验权限与场域 -> 检查 slug 与可见 (host,username) 冲突
    alt 未冲突
      M->>DB: 加密落库 fields + 派生写入 uris/username + 记 audit_logs
      M-->>TB: 登记精确明文至全局短TTL LRU (>=8字)
      M-->>A: 返回新凭据非密摘要与 slug
    else 命中已有凭据 (409)
      M-->>A: 返回 409 + 既有非密摘要与 updatedAt
      A->>M: 确认更新后带 expected_updated_at 重试
    end
    A->>M: 若有业务拓扑需沉淀 -> kioku_create/update(纯自然语言,不含密码)
    A-->>U: 结尾一句确认已入库 (绝不复述明文)
  else 场景 C：排查代码/服务器偶发撞见 .env 等凭据
    A-->>U: 跳过本地测试噪音，任务结尾轻问一句是否存入凭据库
    U->>A: 确认保存 -> 执行上述 kioku_save_credential 流程
  end

  A->>TB: turn.end 上报 userText / replyText
  TB->>DB: 原文算 turnHash -> LRU 清洗明文 -> 安全落库 turn_buffer
```

### 流程 2：检索与消费凭据（3 招递进查找 + 双轨消费）

```mermaid
sequenceDiagram
  actor U as 用户
  participant A as Agent
  participant K as Kioku 服务端
  participant CLI as kioku run (本地 CLI)
  participant Target as 目标网站 / 服务

  U->>A: 帮我登录某后台查状态 或 连数据库执行只读查询
  opt 缺少地址或账号角色线索
    A->>K: kioku_search / kioku_get 获取服务地址、端口与账号角色
  end
  A->>K: kioku_list_credentials(url / query; 未命中则空参全列兜底)
  K-->>A: 按 3 档 URL / 4 档关键词排序返回非密名片 (slug, label, uris, username, 字段名)

  alt 命令行 / API / DB 脚本 (有 Shell 且命令行可用)
    A->>CLI: kioku run -e SECRET=<slug>[#<field>] -- <command>
    CLI->>K: POST /v1/credentials/resolve (环境变量或本地 profile 鉴权)
    K-->>CLI: 返回字段值 (记 audit_logs + 更新 last_used_at + 登记 LRU)
    CLI->>Target: 注入子进程环境变量并流式打码 stdout/stderr
    CLI-->>A: 返回脱敏命令结果
  else 浏览器自动登录 / 交互表单 / 无 Shell 助理
    A->>K: kioku_reveal_credential(slug, fields, purpose)
    K->>K: 校验 can_reveal + allowed_realms + 10m/20次频控
    K-->>A: text 返回字段值 (记 audit_logs + 更新 last_used_at + 登记 LRU)
    A->>Target: 打开网页核对地址 -> 填入账密完成操作 (回复不复述密码)
  end
```

### 流程 3：终端授权与权限生命周期

```mermaid
flowchart TD
  Start["新终端发起浏览器授权 (/authorize)"] --> Mode{"选择场域范围"}
  Mode -- "仅通用 (allowedRealms=[])" --> Lock["两项凭据开关置灰并提交 false (fail-closed 防呆)"]
  Mode -- "全部场域 / 指定场域" --> Def["UI 默认勾选 can_resolve, 默认不勾 can_reveal"]
  Def --> Choice{"是否为可信主力终端 (需浏览器登录/交互直取)?"}
  Choice -- "否 (常规 Coding / 机器人)" --> SaveInject["批准: 可查目录 + 可保存 + kioku run"]
  Choice -- "是 (个人主力机)" --> SaveReveal["手动勾选 can_reveal, 批准全量能力含受控直取"]
  SaveReveal --> Revoke["后续若关闭 can_resolve_credentials"]
  Revoke --> Cascade["PATCH 自动级联清空 can_reveal, 双字段入 audit_logs"]
```

---

## 决策摘要

| # | 决策 | 采纳 | 可推翻条件 |
|---|---|---|---|
| 1 | 彻底删除 `{{cred:slug}}` 占位符体系（含解析、反查、右轨引用、编辑器插签与整理保留条款），作为首阶段独立减法 PR（K0）；存量记忆既有字面量按普通正文处理，不重写数据库 | 采纳 | 未来明确需要跨模块强引用校验与自动渲染时再另行设计 |
| 2 | Kioku 凭据库完全独立，不与外部密码库绑定，暂不抽 `CredentialProvider` 接口 | 采纳 | 未来明确立项第二个真实外部凭据源并确定隔离方案时再抽接口 |
| 3 | 密文 `fields` 保持唯一事实源，`uris`/`username` 仅作明文派生索引（严格只从 `secret === false` 字段派生）；保留 `credentials.slug` 主键兼容 `kioku run` 与 CLI | 采纳 | 无（防 `database.url` 含口令 DSN 泄露及兼容红线） |
| 4 | 回填作为 `prepareMasterKey` 之后的独立非致命步骤，用 `uris IS NULL` 驱动幂等补算，不改导出包结构 | 采纳 | 无（防单行坏载荷触发全局 `failed` 只读态） |
| 5 | 保留通用多字段 KV 与多行文本（16,384 字符）通吃各类文本凭据，不做 TOTP、6 档正则匹配、二进制附件、SSH 密钥生成及 `kioku run -f` 文件注入 | 采纳 | 未来高频出现命令行文件型凭据盲注需求时再单独追加 `kioku run -f` |
| 6 | MCP 明文直取独立设默认关闭的 `can_reveal_credentials`（复用 `resolveForKey` + `purpose` + 频控）；`can_resolve_credentials` 默认勾选仅改 UI 初始态 | 采纳 | 无（兼顾无 Shell 助理安全边界与既有 API/测试兼容） |
| 7 | `kioku_list_credentials` 原地增强不改名（参数 `url`/`query`/`limit`）；服务端采用 3 档确定 URL 匹配与 4 档关键词排序，支持空参全列兜底 | 采纳 | 引入轻量 PSL 数据集后可视需要补充根域匹配 |
| 8 | `turn_buffer` 入库前采用全局短 TTL LRU 精确回洗（最短长度 ≥ 8 字符），`turnHash` 按原文计算 | 采纳 | 实测存在大量合法 6–7 位密码漏洗且可接受误伤率时再下调阈值 |
| 9 | Agent 行为边界：用户发来与部署生成的凭据直接入库并一句告知；排查偶发撞见 `.env`/配置凭据时任务结尾问一句再存 | 采纳 | 维护者希望运维盘点类终端默认静默收录时在个人指令覆写 |

长期架构约束见 [ADR 0004](../../adr/0004-flat-single-owner-v2.md) 与 [docs/design.md](../../design.md)。

---

## 需要你手动做的事

编号 `U01`–`U02` 只在本计划里用，代码和注释不引用。

### U01　部署 K0–K4 后为主力终端开启 `can_reveal_credentials`（按需）

- **在哪**：自托管管理界面「设置 → 终端与密钥」（`/settings/keys`）。
- **操作**：找到需要执行浏览器自动登录或交互取值的个人主力终端密钥，编辑并勾选「允许助手直读凭据明文」；对群聊或外部消息机器人密钥保持关闭。
- **验证**：在该主力终端刷新 MCP 工具列表（或等待缓存过期）后，可见 `kioku_list_credentials`、`kioku_save_credential`、`kioku_reveal_credential` 3 个工具；非授权终端不出现 `kioku_reveal_credential`。
- **回滚**：在同一页面取消勾选保存，立即失效。
- **告诉 agent**：主力终端直读开关已开启，可以做端到端验收。

### U02　升级并验证跨平台 `kioku-plugins`（P1–P3 发版后）

- **在哪**：日常使用的开发机（按各平台插件升级方式更新 `@kioku-memory/cli` / 对应插件）。
- **操作**：更新后在非 Claude Code 平台终端执行 `kioku run -e TEST=<slug> -- printenv TEST`（或在多平台环境下加 `--platform <name>`），确认无需手动导出 `KIOKU_SERVER_URL` 即可走本地 profile 运行。
- **验证**：命令正常执行且输出值被自动打码为 `***`；OpenClaw 可发现并调用新增凭据工具。
- **回滚**：回退至上一版本 npm 包即可。
- **告诉 agent**：各端插件已更新，跨平台 `kioku run` 与 MCP 验收通过。

---

## 分阶段任务

### 阶段 0 · K0 彻底拆除 `{{cred:slug}}` 耦合（`kioku` PR #0 · 纯减法）

- [x] **K0.1 · Contracts 清理占位符语法与关联类型**：移除 `packages/contracts/src/links.ts` 的 `extractCredentialPlaceholders` / `CREDENTIAL_PLACEHOLDER_RE`、`credentials.ts` 的 `CredentialReference`、`entries.ts` 的 `CredentialRefStatus` / `credentialRefs` 及 `cleanEpisodeSignalItems` 中占位符清理分支、`hygiene.ts` 与 `markdownPatch.ts` 的占位符丢引告警与保护、`transfer.ts` 的 `placeholderRanges`（确认普通字面量不触发明文正则误报），并同步清理对应单测。
- [x] **K0.2 · 服务端彻底解耦 `memory/` 与 `credential/`**：移除 `apps/server/src/credential/service.ts` 的 `placeholderStatuses()`、`references()`、`escapeLikePattern()`；移除 `routes/credentials.ts` 的 `/references` 路由；移除 `memory/service.ts` 对 `credentialService` 的注入与调用及 `hygieneSweep.ts` 中占位符跳过分支；移除 `mcp/format.ts` 的凭据引用区块渲染、`extraction/dreamPrompt.ts` 与 `llmJson.ts` 的占位符保留条款；`transfer/loreParse.ts` 中任何历史占位符字面量按普通正文透传。
- [x] **K0.3 · 前端移除占位符渲染、插签与引用面板**：删除 `apps/web/src/placeholders.ts`；移除 `MemoryInsertPickers.vue` / `MemoryEditor.vue` 中的凭据插入入口；移除 `CredentialReadRail.vue` 的「被引用记忆」面板、`CredentialsPage.vue` 的引用查询与删除弹窗引用后果提示、`api/endpoints.ts` 的 `references` 调用及 `CredentialWorkbench.vue` 透传 props。
- [x] **K0.4 · 同步三语文案与测试**：清理 `apps/server/src/i18n/` 与 `apps/web/src/i18n/` 废弃的占位符/引用文案键（保留提示词中「不写明文密码、凭据归凭据库」边界，完整新引导在 K3 落地），更新并清理对应后端集成测试与前端单测。
- [x] **K0.5 · 收紧行数棘轮与门禁验证**：运行 `scripts/lint/file-size.sh --tighten` 收紧因减法瘦身的白名单文件（`memory/service.ts`、`CredentialWorkbench.vue` 等），全量通过 `scripts/check.sh`。

### 阶段 1 · K1 数据派生索引与非致命回填（`kioku` PR #1）

- [x] **K1.1 · 数据库增量迁移 `0013_credential_index_columns`**：在 `apps/server/src/db/schema.ts`、`apps/server/migrations/0013_credential_index_columns.sql` 与 `_journal.json`（`when: 1797300000000`）中为 `credentials` 表新增可空列 `uris text[]` 与 `username text`（`NULL` 表示尚未回填）。
- [x] **K1.2 · 纯函数派生索引与 `needsDecrypt` 修复**：在 `apps/server/src/credential/payload.ts` 新增 `deriveCredentialIndex(fieldMeta, fields)`，仅从 `secret === false` 的 `url|endpoint|host`（trim/去重/最多 8 条）与 `username`（trim）派生，并在 `PreparedCredentialWrite` 输出 `index`；在 `apps/server/src/credential/service.ts` 将 `input.fieldMeta !== undefined` 并入 `needsDecrypt`，`toMeta` 将 `uris = NULL` 归一为 `[]`。
- [x] **K1.3 · 接入全部 4 处写入点**：将派生索引写入 `CredentialService.create`、`applyUpdateInTx`、`upsertForKey` 插入分支，以及 `apps/server/src/transfer/service.ts` 的凭据导入事务（不修改 `ExportedCredentialRecord` 格式，保持新旧备份双向兼容）。
- [x] **K1.4 · 启动期独立非致命回填**：新增 `backfillCredentialIndex()`，在 `apps/server/src/service.ts` 的 `prepareMasterKey` 之后仅在写模式下执行（`checkMasterKey` / `kioku-ctl status` 不写库）；仅扫 `WHERE uris IS NULL`，逐行 `try/catch` 记 warn 跳过损坏行，绝不抛 `StartupError`。
- [x] **K1.5 · Contracts 兼容扩展与测试**：`packages/contracts/src/credentials.ts` 的 `CredentialMeta` 增加 `uris: z.array(z.string()).default([])` 与 `username: z.string().nullable().default(null)`；补单测与集成测试覆盖 `database` 模板机密 `url` 不派生、`fieldMeta` 明暗翻转重算、导入派生、回填幂等性与单行坏载荷跳过；跑通 `scripts/check.sh`。

### 阶段 2 · K2 权限位拆分与授权页改造（`kioku` PR #2）

- [x] **K2.1 · 数据库增量迁移 `0014_api_key_reveal_permission`**：在 `api_keys`（默认 `false`）与 `device_grants`（可空）新增 `can_reveal_credentials` 列，并添加 DB `CHECK` 约束禁止 `reveal = true && resolve = false`（`device_grants` 使用 `COALESCE`）。
- [x] **K2.2 · Contracts 与服务端三层拦截**：更新 `packages/contracts/src/auth.ts`、`device.ts`、`keys.ts` 的 schema（默认值维持 `false`）并加 `superRefine` 拦截非法组合；`PATCH` 关闭 `canResolveCredentials` 时服务端自动级联清零 `canRevealCredentials` 并同步写入审计 `changedFields`。
- [x] **K2.3 · 鉴权链路、路由与审计白名单**：扩展 `KeyPrincipal`、`apps/server/src/auth/middleware.ts`、`routes/whoami.ts`（仅增量字段兼容插件）、`routes/device.ts`（含审批与惰性签发两处写入）、`routes/keys.ts` 与 `apps/server/src/audit/sanitize.ts`（`key.create`/`key.update`/`device.approve` 白名单补 `canRevealCredentials`）。
- [x] **K2.4 · 测试 fixture 工厂收敛**：在 `apps/server/src/testing/db.ts` 收敛 `KeyPrincipal` / `api_keys` 测试构造工厂，消除约 25 个既有测试文件的类型字面量散落改造，并补齐非法组合 400 / DB CHECK / 级联清除单测。
- [x] **K2.5 · 抽离共享前端权限开关组件并调整 UI 默认值**：新增 `apps/web/src/components/CredentialPermissionSwitches.vue`（避免 `AuthorizePage.vue` 893 行与 `IssueKeyModal.vue` 928 行越过 1,000 行红线），复用至 `AuthorizePage.vue`（含表单初始与重置两处）、`IssueKeyModal.vue` 与 `KeysSettings.vue`；UI 默认勾选 `can_resolve_credentials`、不勾 `can_reveal_credentials`，在 `realmMode === 'generic'` 时置灰两项并提交 `false`，在 `resolve = false` 时置灰 `reveal`。
- [x] **K2.6 · 三语文案与门禁验证**：补齐英/简中/繁中开关标签与说明文案，通过 `copyRules.test.ts`、`i18n.test.ts` 与全量 `scripts/check.sh`。

### 阶段 3 · K3 MCP 存取闭环、提示词与 `turn_buffer` 防漏（`kioku` PR #3）

- [x] **K3.1 · 单一工具判定源与错误详情基础设施**：新增 `credentialToolset(key) -> { list, save, reveal }`，统一驱动 `mcp/server.ts` 工具注册、`lifecycle/lifecycle.ts` 提示词生成与 `routes/mcp.ts` 的 `WRITE_ONLY_TOOLS` / `CREDENTIAL_ONLY_TOOLS` 403 分类；为 `MemoryError` 扩展可选 `details` 并在 `runTool` 中安全透出 409 非密冲突摘要。
- [x] **K3.2 · 原地增强 `kioku_list_credentials` 与检索排序引擎**：新增可选参数 `url`、`query`、`limit`（默认 50，超限附截断提示）；在 `credentialRealmConditionSql` 后做 JS 过滤；实现纯函数 3 档 URL 匹配（`host:port` 精确 → `host` 精确 → 已存 `host` 为父域按 label 边界，IP 仅精确匹配）与 4 档关键词排序（`slug` 精确 > `label` 精确/前缀 > `uris`/`username` > `description`/`tags`，同级按 `lastUsedAt`/`updatedAt` 倒序）；输出含 `uris`、`username` 与字段元信息（绝不含密文）。
- [x] **K3.3 · 新增 `kioku_save_credential`**：提供平铺参数 `label, url?, username?, secret, fields?, description?, realms?, tags?, slug?, expected_updated_at?`（`fields` 与顶层重名报 400；含 `url`/`username` 存 `kind='login'` 否则 `kind='secret'`；空可选字段省略）；从 `upsertForKey` 抽 `saveForKey(mode)` 复用场域校验；撞 `slug` 或可见范围内撞 `(normalizedHost, username)` 返 409 + 既有非密摘要（不可见条目严禁泄密）；更新按 `SELECT ... FOR UPDATE` 后 JS `getTime()` 校验 `expected_updated_at`；自动 `slug` 冲突重试置于事务外或 savepoint；复用 `credential.upsert` 审计动作。
- [x] **K3.4 · 新增 `kioku_reveal_credential`**：参数 `slug + fields?`（默认主字段，最多 8 个，不提供 `all`）+ 必填 `purpose`；复用 `resolveForKey`（严禁调用控制台 `reveal()`）并更新 `last_used_at`；复用 `credential.reveal` 审计动作并在 `sanitize.ts` 白名单补 `purpose/requestId/source/fields`；明文仅进 `text` 不放 `structuredContent`；不标 `readOnlyHint`；加按密钥进程内限频（10 分钟 20 次）。
- [x] **K3.5 · `turn_buffer` 全局 LRU 精确回洗**：新增进程内全局有界短 TTL LRU（15 分钟、最短清洗长度 ≥ 8 字符），由 `save`、CLI `PUT upsert`、`reveal`、`resolve` 登记精确明文；在 `extraction/buffer.ts` 入库前清洗 `userText`/`replyText`，同时保持 `turnHash` 基于原文计算以保重启去重。
- [x] **K3.6 · 三语提示词定稿（完全独立凭据模块 + 宿主感知）**：更新 `zh-CN`/`en`/`zh-TW` 的 `agent/recall.ts` 与 `agent/mcp.ts`：明确「记忆只写自然语言（地址/端口/账号角色），严禁写明文密码；用户发来/部署生成的凭据直接调 `kioku_save_credential` 存入并一句告知（不复述明文），排查偶发撞见 `.env`/配置凭据任务结尾问一句再存；需要登录或认证时调 `kioku_list_credentials`（优先单传 `url` 或 `query`，未命中则空参全列兜底），命令行优先 `kioku run`（按宿主 `runtimeFamily` 适配提示），浏览器登录或交互场景按需调 `kioku_reveal_credential`」。
- [x] **K3.7 · 测试与门禁验证**：覆盖 3 档 URL 匹配（含 `.com.cn` 防误配、IP 精确匹配）、4 档关键词排序、409 冲突与不可见隔离、乐观锁毫秒精度、reveal 限频/审计/不入 `structuredContent`、`turn_buffer` 清洗与 `turnHash` 幂等、以及三语 `i18n.test.ts`；跑通 `scripts/check.sh`。

### 阶段 4 · K4 前端首屏精简与直显（`kioku` PR #4a + PR #4b）

- [x] **K4.1 · [K4a] 抽离新建表单并收紧行数棘轮**：将 `apps/web/src/components/CredentialWorkbench.vue` 的新建表单抽成独立组件 `CredentialCreateForm.vue`（新样式放进新组件，守住 250 行样式上限），运行 `scripts/lint/file-size.sh --tighten` 收紧白名单并通过 `scripts/check.sh`（纯重构 PR，零行为改动）。
- [x] **K4.2 · [K4b] 新建/编辑首屏精简化**：将首屏收敛为直观的「名称 / 网址（可选）/ 用户名（可选）/ 主秘密值」+ 按需添加的「更多字段（支持多行）」，显式提交 `fieldMeta`（确保 `url`/`username` 为 `secret: false`，留空字段省略、编辑态清空走 `removeFields` 而非传 `""`，保留多行值原样不 trim）。
- [x] **K4.3 · [K4b] 列表、详情直显与控制台搜索增强**：凭据列表行直观展示 `label` + `username` / 首个 `uri`；详情阅读态明文直显 `uris`（可点击打开）与 `username`，机密字段维持遮蔽按需显露；`useConsoleSearch.ts` 将 `uris` 与 `username` 纳入前端检索匹配。
- [x] **K4.4 · [K4b] 前端测试与视觉走查**：补单测覆盖留空字段省略、编辑态清空走 `removeFields`、多行 PEM/JSON 保留换行、明文直显且不把机密值写入 TanStack Query 缓存；通过 `scripts/check.sh` 与页面交互走查。

### 阶段 5 · 插件仓 `kioku-plugins` 跨平台闭环（P1–P3）

- [x] **P1 · OpenClaw 工具白名单与各端文档同步**（可先于 K3 独立发版）：同步更新 `plugins/openclaw/kioku.js`、`plugins/openclaw/openclaw.plugin.json` 及 `plugins/openclaw/__tests__/kioku.test.mjs`，加入 `kioku_save_credential` 与 `kioku_reveal_credential`（同时将 `plugins/omp/index.js` `WRITE_TOOLS` 纳入两工具防子代理越权）；各平台 README 工具上限从 9 更新为 11。
- [x] **P2 · `kioku run` 本地 profile 回退与 `--platform`**（K3 上线后发版）：扩展 `packages/core/lib/run.mjs` 与 `config.mjs`，支持无环境变量时按「环境变量 → `KIOKU_PLATFORM` → 默认平台 → 环境标记检测 → 内置插件所属平台 → 唯一已配置平台」回退，新增 `--platform`（多平台非 TTY 直接报错指引）；完整 CLI 接入 `resolveIdentity`（含 Hermes `.env`）；同步全部 10 份 JS 插件副本并补齐单测与 CLI 集成测试。
- [x] **P3 · OpenCode 开箱 `shell.env` 注入与其余宿主核实**：利用 OpenCode 插件 `shell.env` 钩子自动注入内置 `bin/` 至 `PATH`、`KIOKU_SERVER_URL` 与 `KIOKU_PLATFORM=opencode`（不暴露明文密钥）实现开箱即用；核实 Gemini / AGY / ZCode 均无 shell 环境注入钩子并在各自 README 准确说明全局 CLI + 环境标记自动识别 / `--platform` 用法。
- [ ] **P4 · 插件仓发版准备**：按插件仓规范跑全量检查与发版准备（仅在维护者确认版本号后执行发版）。

### 阶段 6 · 文档同步、端到端验收与归档

- [x] **V1 · 设计文档与仓库指引同步**：同步更新 `docs/design.md`（独立凭据模块边界、派生索引、权限位、MCP 11 工具与检索规则、轻量防漏与前端精简交互）与 `AGENTS.md`（托管凭据与已知的坑）。
- [x] **V2 · 端到端全场景验收**：完成隔离实例与真实 Agent 实测（自然语言增查改删、`.env` 排查与 `kioku run` 盲注、全库 `pg_dump` 与日志零明文泄露排查）、无痕 Chrome 管理界面走查以及 `kioku-plugins` 全部 5 平台 E2E 验证。
- [x] **V3 · 归档本计划**：在本文件首行补充归档头，`git mv` 至 `docs/archive/plans/2026-12-11-credentials-closure.md` 并在 [docs/archive/README.md](../README.md) 补登记索引。

---

## 验证记录

| 日期 | 项 | 命令或方法 | 结果 |
|---|---|---|---|
| 2026-12-11 | 首轮独立架构评审 | Claude Opus 5.5 实码评审 | 识别出无需重写底层模型与 TOTP，收敛出「抬两列 + 独立 reveal 开关 + 补插件 `kioku run`」增量路线 |
| 2026-12-11 | 二轮实码雷区排查 | Claude Opus 5.5 实码复核 | 定位 `database.url` 密文、`prepareMasterKey` 回填禁区、控制台 `reveal()` 无鉴权、前端行数棘轮与插件 `config.mjs` 缺口，全部固化为本计划硬约束 |
| 2026-12-11 | K0–K4 全量门禁（`kioku`） | `KIOKU_TEST_DATABASE_URL=... scripts/check.sh`（覆盖提交 `d120d6b4`、`2c2087c6`、`6a0b9b5d`、`f22a724b`、`24ff347e`、`53305a8c`） | 全部通过：typecheck、eslint、prettier、comments、file-size（`CredentialWorkbench.vue` 已移出白名单）、shellcheck、actionlint、contracts/server（94 文件）/web（51 文件 / 355 测试）全过且生产构建成功 |
| 2026-12-11 | P1–P3 全量门禁（`kioku-plugins`） | `node scripts/sync-core.mjs --check && scripts/check.sh && pnpm build`（覆盖提交 `05654ca`、`398cb1f`、`536f5ba`） | 全部通过：全部 12 个 JS 包（CLI 33 文件 / 463 测试、core 8 文件、OpenClaw 28 测试、OMP 25 测试、OpenCode `shell.env` 实跑打码测试等）+ Hermes Python 43 pytest + ruff + 单文件构建通过 |
| 2026-12-11 – 2026-12-12 | 多轮独立审查、实机验收与分 PR 合入 | 3 轮核心审查 + 界面/CLI/整理独立审查 + 真实隔离 Agent / 无痕 Chrome / 5 平台 E2E 实测 + 分 PR CI 门禁 | 全部通过并合入 `main`（`kioku` #306–#308、`kioku-plugins` #71–#72） |

---

## 阻塞项

| 阻塞 | 影响哪些任务 | 等谁、等什么 | 记录日期 |
|---|---|---|---|
| 无（主体已归档） | P4 发版另行发起 | 发版需由维护者明确指定版本号后独立执行 | 2026-12-12 |

---

## 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-11 | 建立完整生命周期计划（收敛 4 路调研与两轮 Opus 实码复核） |
| 2026-12-11 | 按维护者确认修订：新增阶段 0（K0）彻底拆除 `{{cred:slug}}` 耦合（存量正文按普通文本处理），补全 Agent 3 招递进检索与服务端 3 档 URL / 4 档关键词匹配排序规则 |
| 2026-12-11 | 在两仓本地分支 `feat/credentials-closure` 完成 K0–K4、P1–P3 与 V1 文档同步并通过全量门禁，暂不开 PR 待维护者本地测试验收 |
| 2026-12-12 | 完成多轮独立审查、凭据界面重构、整理凭据轻量化、三语用词统一与跨平台 E2E 验证，分 PR 合入两仓 `main` 并归档本计划 |
