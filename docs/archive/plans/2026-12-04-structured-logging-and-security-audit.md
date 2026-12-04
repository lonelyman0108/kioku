> 归档于 2026-12-04（已完成）：相关改动已合入主干（PR #271、#272、#274、#279），现行设计见 [docs/design.md](../../design.md)。

# 结构化运行日志与轻量安全审计计划（Kioku）

> 状态：已完成　　开始：2026-12-04　　完成：2026-12-04　　负责人：maintainers / agent
> 核心原则：严格区分「高频调用/排障日志（只走结构化 JSON stdout）」与「低频高危安全/变更审计（同步写单张极简窄表 `audit_logs` + 90 天自动清理）」；不破坏 3+1 主导航、设置 3 组 8 项与 `kioku-plugins` 外部协议，零触碰已顶满行数棘轮的大文件。

## 状态总览

更新于 2026-12-04：全部 3 个阶段（PR #271、#272、#274、#279 与文档归档 PR）均已完成并验收通过，正式归档。

| 阶段 | 进度 | 状态 | 结束标志 |
|---|---|---|---|
| 1 · P1 结构化 JSON stdout 日志层（零 DDL） | 1/1 | 已完成 | `KIOKU_LOG_LEVEL`、零依赖 NDJSON 访问日志与常开 `audit` 通道已随 PR #271 合入 |
| 2 · P2 轻量安全审计（迁移 + 写点 + 内嵌 UI） | 3/3 | 已完成 | `0010_audit_logs.sql`（PR #272）、19 个高危动作与 13 金丝雀零泄露测试（PR #274）及前端内嵌只读视图与三语词典（PR #279）均已合入 |
| 3 · 文档同步与归档收尾 | 1/1 | 已完成 | `AGENTS.md`、`docs/design.md`、`docs/deploy.md`、`docs/README.md`、`ADR 0004` 与三语 README 同步至 15 表口径，本计划归档至 `docs/archive/plans/` |

## 决策摘要

| # | 决策 | 采纳 | 可推翻条件 |
|---|---|---|---|
| 1 | 日志与审计双层分流 | 高频调用/排障/未认证 401/429/非凭据 403 **只走结构化 JSON stdout**；仅低频高危安全与敏感变更同步写 PG `audit_logs`（14→15 表） | 严禁高频只读与未认证 401/429 入 PG（防写放大与 DB DoS） |
| 2 | 持久化动作收敛（19 个） | 聚焦凭据（6）、认证与密钥（7）、设备授权（2）、数据与配置（4）共 19 个核心动作入 PG；`setup.complete`、`auth.logout`、`device.deny`、`model_usage.purge` 走 `stdout-only` 的 `kind: "audit"` 通道 | 后续若确实需要在控制台查某一项，契约白名单新增即可（SQL `action` 仅校验格式正则，无需再发迁移） |
| 3 | `category` 与 `targetId` 规范 | 物理 `category` 采 5 值（`credential \| auth \| key \| data \| config`），查询支持逗号多值映射前端 4 档筛选；`targetId` 统一可读主键（凭据不可变 `slug`、密钥 `prefix`、记忆 `shortId`、会话/授权/账号 `uuid`、设置 `'models'`、迁移 `'export'\|'import'`），不建 FK 级联防删除抹痕 | 迁移合入后不可修改既有列约束（forward-only） |
| 4 | 同步写入与事务时钟兼容 | 写操作走 `recordInTx(tx)` 使用 `sql\`now()\``（兼容 `withTx` 与 `db.transaction()`，避免 `nowOf(tx)` 在裸事务抛错），返回 `emitStdout` 回调于提交后触发；只读敏感操作（`resolve`/`reveal`/`export`）走 `recordFailOpen`（返回前 `await`，DB 异常不阻断业务）；不复用可丢弃的 `ModelCallRecorder` | 若未来有极高并发凭据取值需求再评估队列化 |
| 5 | `credentials.last_used_at` | `0010` 同步给 `credentials` 仅加 1 列 `last_used_at`；仅在 `resolve` 全部成功时直接更新（不做 5 分钟防抖，避免与下方审计列表时间自相矛盾；Web `reveal` 不更新） | 仅 1 列可空时间戳，无迁移负担 |
| 6 | 保留期硬编码 90 天 | `AUDIT_LOG_RETENTION_DAYS = 90` 复用 `cleanup-expired` 的 `ctid` 分批清理（2,000 行 × 最多 5 批）；不新增设置表单或手工清空按钮，列表响应返回 `retentionDays` 留扩展口 | 若未来有明确自定义保留期诉求再加配置项 |
| 7 | 前端零导航侵入与零碰满行文件 | 守住 3+1 主导航与设置 3 组 8 项；独立小组件嵌入 `CredentialReadRail.vue`（默认折叠）与 `AccountDataSettings.vue` 底部；**0 行修改** `CredentialWorkbench.vue`（1503/1503 且禁 `useQuery`）、`KeysSettings.vue`（1000/1000）、`DataTransferPanel.vue`（1217/1217）、`SettingsPage.vue`、`icons.ts` | 除非先拆分对应满行组件腾出棘轮空间 |
| 8 | 导入导出隔离 | `transfer` 导出包**绝不包含** `audit_logs` 与 `credentials.last_used_at`；仅记录执行 `export`/`import` 的审计动作本身 | 不可推翻（审计绑定原实例密钥/IP/会话，整库归档交 `pg_dump`） |
| 9 | 迁移回滚安全红线 | P1 全程零 DDL；P2 增量迁移 `0010_audit_logs.sql` 独立成 PR，在 `pg_dump` 备份后再上线生产 | 不可推翻（`db/migrate.ts` 严格校验迁移哈希） |

长期有效的架构演进注记在阶段 3 同步补充至 [docs/adr/0004-flat-single-owner-v2.md](../../adr/0004-flat-single-owner-v2.md)。

---

## 核心技术规格（P1 + P2 统一口径）

### A. P1 结构化 JSON stdout 日志规格

- **环境变量**：`KIOKU_LOG_LEVEL`（`debug | info | warn | error | silent`，默认 `info`，非法值启动 fail-fast；`createTestApp` 默认注入 `silent`）。
- **模块划分**：
  - `apps/server/src/http/redact.ts`：从 `models/telemetry.ts` 抽离并扩展 `redactSecrets`（补齐 `passphrase`、`setup_code`、`device_code`、`user_code`、`master_key`、`kioku_session`、`kioku_device`）、`extractBaseUrlHost`、`sanitizeErrorMessage`、`sanitizeAuditPurpose`（去控制字符/CRLF/BiDi → `redactSecrets()` → 按码点安全截断 ≤ 200）。
  - `apps/server/src/http/logger.ts`：零第三方依赖，`createLogger({ level, write })` DI 实例（无全局单例），导出 `requestLogger(logger, trustedProxies)` 与 `annotateRequestLog(c, patch)`，入口生成短 `reqId` 并透传给同请求的 `kind: "audit"` 日志。
- **挂接顺序与通道规则**：
  - `requestLogger` 置于 `app.ts` `shell()` 最外层（`try { await next() } finally { emit() }`），覆盖 `createApp` 与 `createSetupApp`，只记录 `c.req.path`（**绝不记 query string**）。
  - **`kind: "audit"` 常开通道**：只要 `level !== 'silent'` 恒定输出，不受 `warn`/`error` 访问日志级别屏蔽。
  - **访问日志降噪（`info` 级别）**：
    - 始终放行：`status >= 500`（`error`）；`400 <= status < 500`、`mcpIsError === true`、`degraded === true` 或慢请求 `ms >= 1000`（`warn`）。
    - 仅 `debug` 输出（当且仅当 `<400 && !slow && !mcpIsError && !degraded`）：`GET /v1/health`、非 `/v1/*` 静态资源与页面、`GET /v1/console/inbox`（2.5s 轮询）、`POST /v1/device/token` 的 `pending` 轮询态。
  - **MCP HTTP 200 隐身报错穿透**：`mcp/server.ts` `runTool` 新增可选回调 `onToolDone`，对单次 JSON-RPC batch 执行 sticky 聚合（`mcpIsError = prev || next`），`routes/mcp.ts` 桥接至 `annotateRequestLog`，业务 400/403/404/409 均升格为 `warn` 输出。
  - **Lifecycle / Recall 观测**：通过可选 `onObserve` 回调标注 `lifecycleEvent`、`skippedReason`、`degraded`、`resultCount`，不改 `LifecycleEventResponse`。

### B. P2 窄表 `audit_logs` 与迁移 `0010_audit_logs.sql`

- `_journal.json` 追加：`idx: 10`、`when: 1797000000000`、`tag: "0010_audit_logs"` + 配套 `meta/0010_snapshot.json`。

```sql
CREATE TABLE "audit_logs" (
  "id" bigserial PRIMARY KEY NOT NULL,
  "category" text NOT NULL,
  "action" text NOT NULL,
  "outcome" text NOT NULL,
  "actor_type" text NOT NULL,
  "actor_id" uuid,
  "actor_key_prefix" text,
  "actor_name" text,
  "actor_runtime" text,
  "target_type" text,
  "target_id" text,
  "client_ip" text,
  "meta" jsonb,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "audit_logs_category_check" CHECK ("audit_logs"."category" in ('credential', 'auth', 'key', 'data', 'config')),
  CONSTRAINT "audit_logs_action_format" CHECK ("audit_logs"."action" ~ '^[a-z][a-z0-9_]{1,31}\.[a-z][a-z0-9_]{1,31}$'),
  CONSTRAINT "audit_logs_outcome_check" CHECK ("audit_logs"."outcome" in ('ok', 'denied', 'error')),
  CONSTRAINT "audit_logs_actor_type_check" CHECK ("audit_logs"."actor_type" in ('console', 'key', 'system', 'anonymous')),
  CONSTRAINT "audit_logs_target_type_check" CHECK ("audit_logs"."target_type" is null or "audit_logs"."target_type" in ('credential', 'api_key', 'device_grant', 'session', 'account', 'entry', 'transfer', 'settings'))
);
--> statement-breakpoint
CREATE INDEX "audit_logs_created_id_idx" ON "audit_logs" USING btree ("created_at" DESC NULLS LAST, "id" DESC NULLS LAST);
--> statement-breakpoint
CREATE INDEX "audit_logs_target_created_idx" ON "audit_logs" USING btree ("target_type", "target_id", "created_at" DESC NULLS LAST, "id" DESC NULLS LAST) WHERE "audit_logs"."target_type" is not null and "audit_logs"."target_id" is not null;
--> statement-breakpoint
CREATE INDEX "audit_logs_actor_key_created_idx" ON "audit_logs" USING btree ("actor_key_prefix", "created_at" DESC NULLS LAST, "id" DESC NULLS LAST) WHERE "audit_logs"."actor_key_prefix" is not null;
--> statement-breakpoint
ALTER TABLE "credentials" ADD COLUMN "last_used_at" timestamp with time zone;
```

### C. 事件分级与 19 个持久化 Action 清单

`audit/sanitize.ts` 强制对 `meta` 执行白名单键过滤（剥离所有未声明键）、单串 ≤ 200 码点（UA ≤ 256）、数组 ≤ 32 项、整段 JSON ≤ 2,048 字节（超限截断并置 `truncated: true`）。

#### 1. `stdout + PG` 持久化白名单（19 个）

| 域 | `action` | `category` | `outcome` | 写入语义 | `targetType` / `targetId` | `meta` 白名单键 |
|---|---|---|---|---|---|---|
| 凭据 | `credential.resolve` | `credential` | `ok` / `denied` | `fail-open`（`denied` 限频：同 `(keyId, action)` 60s ≤ 10 行） | `credential` / 实际命中 `slug`（整批 403 为 `null`） | `fields`, `requestedIdentifier?`, `purpose?`, `requestId`, `batchSize`, `batchRefCount`, `requestedSlugs?`, `reason?` |
| 凭据 | `credential.reveal` | `credential` | `ok` | `fail-open`（仅 `scope: 'all' \| 'field'`） | `credential` / `slug` | `scope`, `field?`, `fieldNames?` |
| 凭据 | `credential.create` | `credential` | `ok` | `in-tx` | `credential` / `slug` | `fieldCount`, `fieldNames`, `allowedRealms` |
| 凭据 | `credential.update` | `credential` | `ok` | `in-tx` | `credential` / `slug` | `changedFields`, `secretValueChanged`, `prevAllowedRealms?`, `nextAllowedRealms?` |
| 凭据 | `credential.upsert` | `credential` | `ok` / `denied` | `ok`: `in-tx`；`denied`(403): `fail-open`+限频 | `credential` / `slug` | `mode`, `secretValueChanged`, `allowedRealms?`, `reason?` |
| 凭据 | `credential.delete` | `credential` | `ok` | `in-tx` | `credential` / `slug` | `allowedRealms` |
| 认证 | `auth.login` | `auth` | `ok` | `in-tx`（与 `createSession` 同事务） | `session` / `sessionId` | `trustedDevice`, `userAgent` |
| 认证 | `auth.session_revoke` | `auth` | `ok` | `in-tx` | `session` / `revokedId` | `selfRevoke`, `revokedClientAddress` |
| 认证 | `auth.password_change` | `auth` | `ok` / `denied` | `ok`: `in-tx`；`denied`: `fail-open` | `account` / `accountId` | `revokedOtherSessions?`, `reason?` |
| 密钥 | `key.create` | `key` | `ok` | `in-tx` | `api_key` / `prefix` | `keyId`, `name`, `runtimeFamily`, `allowedRealms`, `canWrite`, `canResolveCredentials` |
| 密钥 | `key.update` | `key` | `ok` | `in-tx`（`FOR UPDATE` 算 diff） | `api_key` / `prefix` | `keyId`, `name`, `changedFields`, `prev/nextAllowedRealms?`, `prev/nextCanWrite?`, `prev/nextCanResolveCredentials?` |
| 密钥 | `key.rotate` | `key` | `ok` | `in-tx` | `api_key` / `newPrefix` | `keyId`, `oldKeyId`, `oldPrefix`, `name` |
| 密钥 | `key.revoke` | `key` | `ok` | `in-tx` | `api_key` / `prefix` | `keyId`, `name` |
| 授权 | `device.approve` | `auth` | `ok` | `in-tx` | `device_grant` / `grant.id` | `requestIp`, `clientName`, `platforms`, `keyNames`, `allowedRealms`, `canWrite`, `canResolveCredentials` |
| 授权 | `device.claim` | `auth` | `ok` | `in-tx`（与 `DELETE device_grants` 同事务） | `device_grant` / `grant.id` | `requestIp`, `claimIp`, `ipMismatch`, `issuedKeys`, `skippedPlatforms` |
| 数据 | `transfer.export` | `data` | `ok` | `fail-open` | `transfer` / `'export'` | `format`, `includeCredentials`, `entryCount`, `credentialCount` |
| 数据 | `transfer.import` | `data` | `ok` | `in-tx` | `transfer` / `'import'` | `sourceKind`, `includeCredentials`, `conflictStrategy`, `loreHost?`, `createdEntries`, `reallocatedEntries`, `skippedEntries`, `createdCredentials`, `skippedCredentials` |
| 数据 | `entry.delete_permanent` | `data` | `ok` | `in-tx`（路由/辅助函数落库，0 增 `memory/service.ts`） | `entry` / `shortId` | `entryUuid`, `title`(≤80+脱敏), `kind`, `realms`, `version`（**不含正文**） |
| 配置 | `settings.models_update` | `config` | `ok` | `fail-open` / 回调（在 `routes/settings.ts` 落库，0 增 `models/store.ts`） | `settings` / `'models'` | `addedProviderHosts`, `removedProviderHosts`, `updatedProviderHosts`, `apiKeyRotatedCount`, `changedSlots` |

> **`credential.resolve` 原子规则**：必须在全部 `refs` 校验与解密完成后才按命中 `slug` 分组多值写入 `outcome: 'ok'`（同批凭据多字段合并 1 行 `fields: [...]`，旧 `<slug>-<field>` 回退指向实际 `compositeRow.slug`，stdout 仅输出 1 条汇总）并直接更新对应 `credentials.last_used_at`。混合批失败时绝不写 `ok` 行；`row` 存在但无权访问记 `denied` 入库（HTTP 维持防枚举 404）；不存在的 slug 或缺字段 404 仅走 `stdout-only`。

#### 2. `stdout-only` 通道（严禁写 PG）

- **安全通道（`kind: "audit"`, `warn`/`info`）**：`auth.login_failed`、`auth.login_limited`、`auth.logout`、`auth.key_rejected`（仅合法格式取 12 位 `prefix`）、`auth.session_rejected`、`auth.csrf_blocked`、`setup.code_rejected`、`setup.complete`、`device.authorize`、`device.deny`、`device.poll_rejected`、`access.denied`（含 MCP 业务 403/404 穿透）、`credential.resolve` 不存在/缺字段 404、`credential.reveal` `scope: 'plain'`、`model_usage.purge`。
- **排障与运维通道（`kind: "access"` / `kind: "job"`）**：全量 HTTP/MCP/生命周期摘要、`transfer.import_preview`、`settings.models_test`、`cleanup.completed`（含 `auditLogs` 清理计数）。
- **12 类绝对禁记黑名单**：凭据全部字段值、完整 Bearer 与畸形 Authorization、签发/轮换/取走一次性明文密钥、Session/Device Cookie 及哈希、账号密码与哈希、`setupCode`、`deviceCode`/`userCode` 及哈希、导出口令与 Lore token 及备份正文、模型 `apiKey` 与 URL 凭据/query、数据库连接串密码、`prompt`/`query`/对话原文/记忆正文、原始 SQL 异常参数。

### D. 查询接口与前端 UI 规格

- **唯一查询接口**：`GET /v1/console/audit-logs`（挂 `/v1/console/*` 统一 `requireConsole`，支持 `category` 逗号多值、`action`、`outcome`、`nonOkOnly`、`targetType`、`targetId`、`actorKeyPrefix`、`limit` 默认 20 最大 100、`cursor` 复用 `db/paging.ts` 时间游标；返回 `{ items, nextCursor, retentionDays }`）。
- **前端拆分（零侵入 3+1 主导航与设置 3×8，零新增图标）**：
  - `apps/web/src/audit.ts`（~140 行）：4 档筛选映射（`all` / `credential` / `auth,key` / `data,config`）、19 动作三语标签与既有 `icons.*` 映射、白名单 `meta` 摘要格式化（不暴露内部 `key:` 前缀）。
  - `apps/web/src/components/AuditEventList.vue`（~220 行，`<style>` ≤ 110 行）：纯展示组件，复用 `ReadFailureNote`、`EmptyState`、`USkeleton`、`UButton`、`.k-tag`（`ok` 不打彩色标、`denied` 砖红、按钮必配图标+文字）。
  - `apps/web/src/components/CredentialAuditSection.vue`（~110 行，`<style>` ≤ 35 行）嵌入 `CredentialReadRail.vue`（默认折叠 + `v-if="auditExpanded"` + 显式传全局 `queryClient`，确保 `metadataAlignmentUi.test.ts` 无 `VueQueryPlugin` SSR 零破坏；同步在 `metaProperties` 补 1 行「最近取值」）。
  - `apps/web/src/components/AccountAuditSection.vue`（~150 行，`<style>` ≤ 45 行）嵌入 `AccountDataSettings.vue` 底部（`SectionHeading` + `SegmentedChoice` 4 档 + `.k-chip`「仅看拒绝与异常」+ 游标「加载更多」+ 90 天说明）。
  - 刷新策略：两处查询均设 `staleTime: 0` + `refetchOnMount: 'always'` + 显式「刷新」按钮；仅在 `AccountDataSettings.vue` 与 `CredentialsPage.vue` 写操作后补 `invalidateQueries({ queryKey: ['audit-logs'] })`（零触碰满行大文件；在已展开凭据右轨时点击「查看明文」后需点「刷新」可见该条 `reveal`，属预期行为）。
  - 三语词典：`apps/web/src/i18n/messages/{zh-CN,zh-TW,en}/settings/audit.ts`（严守 `copyRules.test.ts` 与 `i18n.test.ts`：不用「审计表/明细表/词条/Key/Secret/你/把」，改用「安全与变更记录」「访问与变更记录」「访问密钥」「彻底删除记忆」「条/个/台」）。

---

## 需要你手动做的事

编号 `U01…` 只在本计划里用，代码和注释不引用。

### U01　阶段 2 增量迁移 `0010_audit_logs` 上线前备份数据库

- **在哪**：生产 PostgreSQL 节点
- **操作**：部署包含 `0010_audit_logs.sql` 迁移的镜像前，执行 `pg_dump` 留存完整逻辑备份；可选在 `.env` / Compose 中按需配置 `KIOKU_LOG_LEVEL=info`（默认即为 `info`）
- **验证**：确认备份文件非空且可正常读取
- **回滚**：如升级异常可从备份恢复旧库与旧镜像
- **告诉 agent**：确认已完成备份、可合入或部署阶段 2 迁移 PR

---

## 分阶段任务

### 阶段 1 · P1 结构化 JSON stdout 日志层（零 DDL、零前端改动）

- [x] **PR 1.1（P1 结构化日志与可观测性基础）**：
  - 落盘本计划至 `docs/plans/2026-12-04-structured-logging-and-security-audit.md`
  - 抽离 `apps/server/src/http/redact.ts` 并扩展敏感键脱敏规则；`models/telemetry.ts` 重导出保持零破坏
  - 新增 `apps/server/src/http/logger.ts` 与 `config.ts` 的 `KIOKU_LOG_LEVEL`（含服务端三语错误文案 `config.invalidLogLevel`），`testing/db.ts` 默认注入 `silent` logger
  - 在 `app.ts` `shell()` 最外层挂载 `requestLogger`（含 `reqId` 透传、降噪过滤、仅记 `path` 不记 query），接入 `mcp/server.ts` `onToolDone`（sticky 批处理聚合，穿透 HTTP 200 隐身报错）、`recall`/`lifecycle` 可选 `onObserve`、`sameOriginForCookies` 与 `requireKey` 合法前缀标注
  - 接入全部 `stdout-only` `kind: "audit"` 事件与 `cleanup.completed` 汇总日志；`.env.example` 与 `compose.yaml` 透传 `KIOKU_LOG_LEVEL`
  - 补全单测与集成测试（`http/__tests__/redact.test.ts`、`http/__tests__/logger.test.ts`），运行 `scripts/check.sh` 验证并走代码审查

### 阶段 2 · P2 轻量安全审计（迁移 + 写点 + 内嵌 UI）

- [x] **PR 2.1（迁移 `0010` + 契约 + 审计服务 + 查询端点 + 90 天清理）**（上线前执行 `U01`）：
  - 新增 `apps/server/migrations/0010_audit_logs.sql`、`_journal.json`（`idx: 10`, `when: 1797000000000`）与 `meta/0010_snapshot.json`；同步 `schema.ts`、`db/paging.ts`（`BIGSERIAL_ID`）、`testing/db.ts`（`resetDatabase` 补 `audit_logs`）与 `migrations.int.test.ts`（14→15 表及净库迁移校验）
  - 新增 `packages/contracts/src/audit.ts`（严守 `copyRules.test.ts` 中文规范）并从 `index.ts` 重导出；`packages/contracts/src/credentials.ts` 为 `CredentialMeta` 增量添加 `lastUsedAt`
  - 新增 `apps/server/src/audit/sanitize.ts`（白名单过滤 + 2KB 上限 + `sanitizeAuditPurpose` + ≤30 行凭据 `denied` 限频 Map）与 `apps/server/src/audit/service.ts`（`recordInTx` 使用 `sql\`now()\`` 并返回 `emitStdout`、`recordFailOpen`、`logOnly`、`list`）
  - 新增 `apps/server/src/routes/audit.ts`（`GET /v1/console/audit-logs`），挂入 `app.ts` `/v1/console/*` 与 `startService`；在 `jobs/cleanup.ts` 加入 `AUDIT_LOG_RETENTION_DAYS = 90` 的 `ctid` 分批清理
  - 补全 `audit/__tests__/sanitize.test.ts` 与路由/清理/迁移集成测试，运行 `scripts/check.sh`
- [x] **PR 2.2（19 个持久化安全动作接入 + 全链路安全测试）**：
  - 凭据 6 动作：`credential/service.ts` 接入 `resolve`（全批成功后再按命中 `slug` 分组写行、共享 `meta.requestId`、直接更新 `last_used_at`、混合批失败原子保护与越权 404 分流）、`reveal`（仅 `all`/`field`）、`create`/`update`/`upsert`/`delete`
  - 认证、密钥与设备授权 9 动作：`auth/session.ts` `createSession` 改返回 `{ token, sessionId }`；`routes/auth.ts`、`routes/keys.ts`、`routes/device.ts` 在同事务写入 `auth.login`/`session_revoke`/`password_change`、`key.create`/`update`/`rotate`/`revoke`、`device.approve`/`claim`（串联 `requestIp`/`claimIp`/`ipMismatch`/`issuedKeys`）
  - 数据与配置 4 动作：`transfer/service.ts` 返回整型计数并在 `routes/transfer.ts` 写入 `transfer.export`/`import`；`routes/memories.ts`（或独立辅助函数，**0 行增加 `memory/service.ts`**）写入 `entry.delete_permanent`；`routes/settings.ts`（**0 行增加 `models/store.ts`**）写入 `settings.models_update`
  - 新增 `audit/__tests__/audit.int.test.ts`：覆盖 **13 金丝雀全链路零泄露断言**、`resolve` 全矩阵、设备授权 3-IP 串联、`in-tx` 回滚零脏行、未认证 401/429 防 DoS、MCP HTTP 200 隐身报错穿透、永久删除防级联抹痕、查询鉴权与导出隔离；验证 `scripts/lint/file-size.sh` 与 `scripts/check.sh`
- [x] **PR 2.3（P2 前端内嵌 UI + 三语词典 + 门禁验证）**：
  - `apps/web/src/api/endpoints.ts` 新增 `api.auditLogs(query)`；新增 `apps/web/src/audit.ts`
  - 新增 `AuditEventList.vue`、`CredentialAuditSection.vue`、`AccountAuditSection.vue`（均远低于 1,000 行 / 250 行样式上限，复用既有 `icons.ts` 与 `components/ui/` 原语）
  - 最小化接入 `CredentialReadRail.vue`（折叠面板 + `lastUsedAt` 一行，0 新增样式）、`AccountDataSettings.vue`（底部区块 + 3 处 `invalidateQueries`）与 `CredentialsPage.vue`（写操作后 `invalidateQueries`），**0 行修改** `CredentialWorkbench.vue`、`KeysSettings.vue`、`DataTransferPanel.vue`、`SettingsPage.vue`
  - 新增三语词典 `apps/web/src/i18n/messages/{zh-CN,zh-TW,en}/settings/audit.ts` 并在各自 `settings.ts` 展开
  - 新增 `apps/web/src/__tests__/audit.test.ts`（纯函数 + SSR 渲染，禁用 `?raw`）；全量通过 `metadataAlignmentUi.test.ts`、`copyRules.test.ts`、`i18n.test.ts`、`securityGuards.test.ts`、`styleConsistency.test.ts`、`tokens.test.ts`、`file-size.sh` 与 `scripts/check.sh`

### 阶段 3 · 文档同步与归档收尾

- [x] **PR 3.1（文档同步与计划归档）**：
  - 更新 `AGENTS.md`（14→15 表说明、`audit_logs`、`KIOKU_LOG_LEVEL`）、`docs/design.md`、`docs/deploy.md`、`docs/README.md`、`docs/adr/0004-flat-single-owner-v2.md`（演进注记）及三语 `README`
  - 验证全部 Markdown 相对链接与 `scripts/check.sh --quick`；在计划首行补归档说明，`git mv` 至 `docs/archive/plans/2026-12-04-structured-logging-and-security-audit.md` 并在 `docs/archive/README.md` 补登记索引

---

## 验证记录

| 日期 | 项 | 命令或方法 | 结果 |
|---|---|---|---|
| 2026-12-04 | 方案评审与全仓核验 | 四视角代码审计与红队交叉核对（迁移/棘轮/门禁/脱敏/插件兼容） | 全部冲突已收口，已立项开工 |
| 2026-12-04 | PR 1.1 门禁验证 | `KIOKU_TEST_DATABASE_URL=... scripts/check.sh` + CI + 代码审查 | 通过并合入 `main`（PR #271，审查修复 MCP 批处理防绕过、未知用户名 CWE-532、凭据 `slug` 统一与脱敏细节） |
| 2026-12-04 | PR 2.1 门禁验证 | `KIOKU_TEST_DATABASE_URL=... scripts/check.sh` + CI + 代码审查 | 通过并合入 `main`（PR #272，审查修复游标安全整型边界、PG 行值比较、`loggableError`、`Cache-Control: no-store` 与限频 Map 淘汰顺序） |
| 2026-12-04 | PR 2.2 门禁验证 | `KIOKU_TEST_DATABASE_URL=... scripts/check.sh` + CI + 代码审查 | 通过并合入 `main`（PR #274，审查修复改密拒绝限频与按真实前后值 diff 计算 `changedFields`） |
| 2026-12-04 | PR 2.3 门禁验证 | `KIOKU_TEST_DATABASE_URL=... scripts/check.sh` + CI + 代码审查 | 通过并合入 `main`（PR #279，审查收口 `device.approve` 客户端名称本地化、三语模型通道术语、窄栏断行与等宽边界、`no_resolve_permission` 请求标识与 `queryFn` 参数解构） |
| 2026-12-04 | PR 3.1 文档与归档验证 | Markdown 相对链接校验 + `scripts/check.sh --quick` | 全仓文档口径已对齐至 15 表与 `KIOKU_LOG_LEVEL`，计划已归档 |

## 阻塞项

无。

## 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-04 | 建立 P1 + P2 完整生命周期计划并启动阶段 1（PR 1.1） |
| 2026-12-04 | 完成 PR 1.1（#271）与 PR 2.1（#272，获维护者确认 `U01` 后合入），推进 PR 2.2 写点接入 |
| 2026-12-04 | 完成 PR 2.2（#274）与 PR 2.3（#279），同步全仓文档并归档本计划 |
