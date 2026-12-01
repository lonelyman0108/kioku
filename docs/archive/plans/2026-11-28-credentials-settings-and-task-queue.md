> 归档于 2026-12-01（已完成）：相关改动已合入主干（#208–#212）。

# 凭据设置重构与后台任务队列计划

在保留 Kioku「纸墨线框（Paper & Ink）+ 零圆角 + 零阴影 + 1px 墨线 + 砖红唯一强调色 + 纯系统字体」视觉底子的前提下，系统升级后台任务队列与异常恢复体验、复合托管凭据底座与多入口捕获闭环，并将凭据页与设置页收口至与记忆/整理一致的工作台语法。

## 1. 目标与核心设计决策

- **后台顺序任务队列与抽屉异常置顶（0 DDL，保持 12 表架构）**：
  - 复用 `pg-boss` `dream` 队列（`policy: 'singleton'`，同一 `singletonKey` 天然支持多条 `created` FIFO 排队且同时仅 1 条 `active`），移除人为内存锁，实现串行顺序队列；
  - 按规范化任务签名 `(mode, scope, limit, all, pinnedFirst, sorted(targetShortIds))` 对运行中与等待队列去重，等待队列上限 **5 项**（不含运行中 1 项），重复或超限时明确拒绝；
  - 将每小时 41 分定时探测解耦至独立轻量队列（`dream-cron`），当存在运行中或等待中的整理任务时自动顺延至下一周期，不插队、不污染手动队列；
  - 前序任务遇错采用分级策略：手动取消、普通失败或部分失败（`partial`）后自动续跑队列下一项；检测到上游致命故障（`auth` 鉴权失效、`not_found` 模型不存在、`quota` 额度熔断）时自动中止并取消剩余等待队列项，防止雪崩；
  - 向量索引补齐维持独立并行通道，与记忆整理互不阻塞，同时修复缺失向量数为 0 时空发任务的问题；
  - 后台任务抽屉彻底降噪并按紧急度排布 4 块：**异常任务置顶**（展示未重试且未忽略的 `failed`/`partial`，支持点击失败短 ID 直达记忆编辑页、描边按钮一键重试全量或失败子集、幽灵按钮忽略）→ **记忆整理**（1px 竖线串联当前项与 `#1/#2…` 等待项，支持单项移出与清空队列）→ **向量索引**（空闲单行折叠、补齐时展开进度卡）→ **近期记录**（默认折叠，已取消项支持低强调重新发起）；修复连续队列吞 Toast 缺陷并解锁整理页排队发起。
- **复合托管凭据安全与字段模型（库内全量密文 + 明文属性受控直出）**：
  - 所有凭据字段值（包括 `url`、`host`、`username` 等非机密属性）在数据库中仍统一经 AES-256-GCM 密文存储，仅非敏感元数据（`kind`、`primary_field`、`field_meta`）明文落库供列表筛选、占位符校验与 MCP 字段目录透出（早期草拟的 `passkey_manual_only` 经复审确认为冗余字段，已通过 `0005_drop_passkey_manual_only.sql` 移除，通行密钥登录可直接写在说明中）；
  - 统一 5 套模板全员具名字段 + 默认字段：`secret`（`value`）、`login`（`url`/`username`/`password`/`recovery_codes`）、`api`（`endpoint`/`token`/`api_secret`）、`database`（`host`/`port`/`database`/`username`/`password`/`url`）、`ssh`（`host`/`username`/`public_key`/`private_key`/`passphrase`）；
  - `POST /v1/console/credentials/:id/reveal`（`Cache-Control: no-store`）支持分层受控返回：`scope: 'plain'` 仅返回 `secret: false` 字段供阅读态直出、绝不向浏览器下发机密值；传 `field` 仅返回单字段供盲拷或单行显露；默认 `scope: 'all'` 兼容旧调用；
  - 严格 `#field` 解析：显式请求不存在的 `#field` 直接 404 拒绝，严禁静默回退主值；`placeholderStatuses` 免解密核对 `field_meta`；新增 `GET /v1/console/credentials/:id/references` 反查活跃记忆引用；MCP `kioku_list_credentials` 仅透出字段名清单与类型元数据，绝不输出值。
- **P0 多入口凭据捕获与整理敏感提醒搭便车**：
  - 共享明文匹配升级为 `findSecretMatches`（覆盖现有高置信前缀、含密码连接串与 `Bearer <JWT>`，自动跳过明显占位示例降低误报），服务于**随手记**与**记忆创建/编辑**两处 P0 捕获入口；
  - 随手记反转安全默认：命中疑似明文时右下角唯一实色主按钮为「转存为凭据」，左下角低存在感「仍以明文发送」须经 `ConsequenceModal` 二次确认；记忆编辑器提供单行缺失凭据补建、选中文本转存与一键替换占位符；
  - LLM 整理（`standard` / `tidy`）在现有调用中零额外开销附带非回显 `secret_warnings`（严禁输出完整明文，解析器清洗截断），透传至整理页供人工核查。
- **凭据页与设置页体验收口**：
  - 凭据页升级为 `216px | 336px | 1fr` 纸墨三栏工作台：阅读态与编辑态彻底分离（明文直出、机密行内显示/盲拷/引用、访问范围折叠为 1 行摘要使引用记忆首屏可见），新建页改单层 10 秒复合录入流；
  - 设置页左轨收口为 6 项 + 极简版本尾标，全部子页共享居中同宽容器（`max-width: 820px / 780px`）；`终端与密钥` 单页收口（顶部接入条 + 浏览器授权弹窗 + 密钥清单 + 460px 右滑编辑抽屉）；`模型`（嵌入与索引、对话与整理、定时计划）补齐清除密钥、中文化思考等级与人性化周期；`账号与登录设备` 与 `备份与迁移` 补全静态用户名、浅灰禁用态、下线其他设备与单页自然流迁移。

## 2. 分期清单

### 第 1 期 · 后台顺序任务队列与抽屉异常置顶重试
- [x] 建立本全生命周期计划文档，汇总全部设计决策与分期路线
- [x] 扩展 `packages/contracts/src/dream.ts` 契约：`DreamRunParams`、`retriedByRunId`、`QueuedDreamTask`、`DreamState` 队列字段与 `TriggerDreamResponse` 状态/位次字段，保持完全向后兼容
- [x] 重构 `apps/server/src/jobs/queue.ts`、`apps/server/src/models/store.ts`、`apps/server/src/extraction/dream.ts` 与 `apps/server/src/routes/dream.ts`：实现 FIFO 排队、签名去重、等待上限 5 项、`dream-cron` 定时解耦、启动 `findJobs` 水合、致命上游故障熔断清空剩余队列，新增移出/清空/重试路由并修复向量补齐 `missing = 0` 空发缺陷
- [x] 重构 `apps/web/src/components/BackgroundTasksIndicator.vue`、`apps/web/src/taskCenter.ts`、`apps/web/src/api/endpoints.ts`、`apps/web/src/layouts/ConsoleLayout.vue`、`apps/web/src/pages/InboxPage.vue` 与 `apps/web/src/components/OrganizeIndexRail.vue`：落地异常置顶四段抽屉、失败短 ID 跳转、一键重试/忽略/重新发起、修复连续队列吞 Toast 并解锁整理页排队发起
- [x] 补全前端单测（`taskCenter.test.ts`）与后端 PG 集成测试，通过完整 `scripts/check.sh` 门禁

### 第 2 期 · 复合凭据后端底座、共享明文匹配与整理敏感提醒
- [x] 新增数据库增量迁移（`0004_composite_credentials.sql`），为 `credentials` 增补 `kind`、`primary_field`、`field_meta`、`passkey_manual_only`、`provider`、`external_ref` 与对应约束（全部字段值维持密文存储），并在 `dream_suggestions` 增补可空 `secret_warnings jsonb`
- [x] 在 `packages/contracts` 定义 5 模板凭据工具与升级版 `findSecretMatches`（含连接串与 Bearer JWT 精准识别、跳过占位示例，并由 `apps/web/src/secretHint.ts` 同步导出）
- [x] 实现分层受控 Reveal（`plain` / `all` / 单 `field`）、严格 `#field` 解析与 `placeholderStatuses` 校验、`GET /v1/console/credentials/:id/references` 引用反查、MCP `kioku_list_credentials` 字段目录透出及导入导出兼容
- [x] 在 `tidy` 与 `standard` 整理提示词与解析器中零额外调用接入 `secret_warnings`（非回显脱敏截断清洗），透传至 `/console/inbox` 与单条规范
- [x] 补全契约单测与服务端集成测试，通过完整 `scripts/check.sh` 门禁

### 第 3 期 · 凭据三栏工作台与随手记/记忆 P0 凭据捕获闭环
- [x] 重构 `CredentialsPage.vue` 为三栏纸墨工作台，落地阅读态/编辑态分离、明文直出与机密盲拷/显露、访问范围 1 行摘要、引用记忆直达与 10 秒新建复合凭据流
- [x] 在记忆编辑器与随手记弹窗接入 `findSecretMatches`、`InlineCredentialCaptureModal` 与安全默认反转（随手记主按钮转存、「仍以明文发送」二次确认；记忆页单行缺失补建与选区转存）
- [x] 在整理审校卡片呈现 `secret_warnings` 敏感提醒，更新前端单测与文案红线校验并通过 `scripts/check.sh`

### 第 4 期 · 设置页同构重构与全站体验收口
- [x] 收口设置页左轨为 6 项 + 极简版本尾标，所有设置子页统一居中同宽容器并消除多层边框套娃
- [x] 落地 `终端与密钥` 单页收口（顶部接入条、浏览器授权确认码弹窗、访问密钥清单与 460px 右滑编辑抽屉）；访问密钥列表支持按客户端类型、终端环境、场域、权限与关键字筛选（纯前端即时筛选）
- [x] 打磨 `嵌入与索引`、`对话与整理`、`定时计划`、`账号与登录设备` 与 `备份与迁移` 全部细节，完成全站深浅色与移动端验收并通过 `scripts/check.sh`

### 仓外 P2 · 插件与命令行协同（`kioku-plugins`）
- [x] 在服务端开放 `GET /v1/credentials` 与 `PUT /v1/credentials/:slug`（仅 Bearer 访问密钥、严守 `allowed_realms` fail-closed 边界且不暴露为 MCP 工具），并通过 `0005_drop_passkey_manual_only.sql` 清理冗余 Passkey 标记
- [x] 在 `kioku-plugins` 新增 `kioku cred ls` / `kioku cred set` 命令行查看与录入/更新复合凭据能力
- [x] 核对 `kioku run` 对复合 `#field` 严格 404 报错与新版「设置 → 终端与密钥」文案的交互兼容

## 3. 验证记录

### 第 1 期
- 命令：`KIOKU_TEST_DATABASE_URL=postgres://kioku:kioku@localhost:55432/kioku scripts/check.sh`
- 结果：完整检查通过（注释编号检查、`shellcheck`、`actionlint`、`typecheck`、`lint`、`format:check`、`build` 全绿）
  - `packages/contracts`：5 个测试文件，25 项通过
  - `apps/web`：24 个测试文件，167 项通过（含 `taskCenter.test.ts`、`copyRules.test.ts`、`tokens.test.ts`、`memories.test.ts`）
  - `apps/server`：32 个测试文件，171 项通过（含新增 `dreamQueue.int.test.ts` 6 项 PG 集成测试）

### 第 2 期
- 命令：`KIOKU_TEST_DATABASE_URL=postgres://kioku:kioku@localhost:55432/kioku scripts/check.sh`
- 结果：完整检查通过（注释编号检查、`shellcheck`、`actionlint`、`typecheck`、`lint`、`format:check`、`build` 全绿）
  - `packages/contracts`：6 个测试文件，30 项通过（含新增 `credentials.test.ts` 与 `findSecretMatches` 用例）
  - `apps/web`：24 个测试文件，170 项通过（含 `copyRules.test.ts`、`tokens.test.ts`、`taskCenter.test.ts`）
  - `apps/server`：34 个测试文件，184 项通过（含 `migrations.int.test.ts`、`credentials.int.test.ts`、`transfer.int.test.ts`、`mcp.int.test.ts`、`rotation.int.test.ts`、`dreamQueue.int.test.ts` 及新增 `payload.test.ts`、`dreamSecretWarnings.test.ts`）

### 第 3 期
- 命令：`KIOKU_TEST_DATABASE_URL=postgres://kioku:kioku@localhost:55432/kioku scripts/check.sh`
- 结果：完整检查通过（注释编号检查、`shellcheck`、`actionlint`、`typecheck`、`lint`、`format:check`、`build` 全绿）
  - `packages/contracts`：6 个测试文件，30 项通过
  - `apps/web`：27 个测试文件，189 项通过（含升级后的 `credentials.test.ts`、`memories.test.ts`、`markdown.test.ts`、`secretHint.test.ts` 及 `copyRules.test.ts`、`tokens.test.ts`）
  - `apps/server`：34 个测试文件，184 项通过（全量 PostgreSQL 集成测试通过）

### 第 4 期
- 命令：`KIOKU_TEST_DATABASE_URL=postgres://kioku:kioku@localhost:55432/kioku scripts/check.sh`
- 结果：完整检查通过（注释编号检查、`shellcheck`、`actionlint`、`typecheck`、`lint`、`format:check`、`build` 全绿）
  - `packages/contracts`：6 个测试文件，30 项通过
  - `apps/web`：27 个测试文件，181 项通过（含新增 `keyFilters.test.ts`、`consoleSearch.test.ts`、`settings.test.ts` 及 `copyRules.test.ts`、`tokens.test.ts`、`routes.test.ts`、`authorize.test.ts`、`memories.test.ts`）
  - `apps/server`：34 个测试文件，184 项通过（含全部 PG 集成测试）
