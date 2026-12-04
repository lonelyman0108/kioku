> 归档于 2026-12-04（已完成）：初始化模型配置引导与跳过提示功能已合入 main（#284），随 v1.1.0 发布归档。

# 初始化模型配置引导计划（Kioku）

> 一个主题一份计划，覆盖从决策到收尾的全过程，持续勾选。
> 状态：已完成　　开始：2026-12-04　　负责人：agent
> 全部完成后，在文件第 1 行补充归档说明（`> 归档于 YYYY-MM-DD（已完成）：…`），用 `git mv` 移至 `docs/archive/plans/`（保持原文件名不变），并在 [docs/archive/README.md](../README.md) 中补登记索引。

## 状态总览

更新于 2026-12-04：全部阶段已完成，PR #284 已通过 CI 并合并进 `main`（`cc3994ee`），随 `v1.1.0` 发布归档。

| 阶段 | 进度 | 状态 | 结束标志 |
|---|---|---|---|
| 1 · 共享契约与计划 | 2/2 | 已完成 | `packages/contracts` 契约与计划文档就绪 |
| 2 · 后端状态机与跳过接口 | 4/4 | 已完成 | `model_onboarding` 持久化、收敛、跳过端点与集成测试通过 |
| 3 · 前端引导页、快速配置与提示 | 6/6 | 已完成 | `/onboarding`、快速表单、模型库空态复用、分级提示与三语/路由/单测通过 |
| 4 · 文档同步 | 3/3 | 已完成 | `docs/design.md`、`docs/deploy.md`、三语 `README` 与 `AGENTS.md` 同步完成 |
| 5 · 门禁验证、代码审查与归档 | 3/3 | 已完成 | `scripts/check.sh`（含集成测试）全绿、独立审查确认问题归零、已合入并归档 |

## 决策摘要

| # | 决策 | 采纳 | 可推翻条件 |
|---|---|---|---|
| 1 | 模型引导归属阶段 | 作为管理员账号创建后的已登录态第 3 步（独立受保护路由 `/onboarding`），不放入未登录初始化接口 `POST /v1/setup` | 仅当未来允许未登录态探测上游接口且改变初始化安全边界时 |
| 2 | 引导状态持久化与收敛 | `settings` 键 `model_onboarding`（`pending \| completed \| skipped`），零 DDL；`MeResponse.modelOnboardingPending` 派生为 `status === 'pending' && providers.length === 0`，单向不可逆收敛；存量老实例无此键默认 `false` | 需支持多步复杂向导时 |
| 3 | 表单最小化与复用 | 默认单渠道 4 字段 + 可选展开「为嵌入模型单独指定接口」，允许只配其一、不强阻测试连接；复用同一快速表单到「设置 › 模型库」0 渠道空态 | 渠道配置模型发生重构时 |
| 4 | 跳过交互与持续提示 | 引导页内常驻中性影响说明（含对话摘要不留存且无法追补、嵌入补配自动回填事实），点击「稍后配置」直接跳过不弹二次确认窗、不重复弹 Toast；记忆页顶条仅在双模型全缺时展示且可收起，单缺交由上下文就地入口 | 用户反馈需要更强阻断或单缺顶条提醒时 |
| 5 | 路由守卫白名单放行 | `modelOnboardingPending === true` 时白名单放行 `onboarding`、`authorize`、`settings`、`login`、`unavailable`、`database-unavailable`，其余重定向 `/onboarding`，保障脚本初始化后的 CLI 设备授权不被劫持 | 路由架构调整时 |

## 需要你手动做的事

无。本功能零 DDL、零环境变量变动，存量老实例升级平滑无感。

## 分阶段任务

### 阶段 1 · 共享契约与计划

- [x] 新建 `docs/plans/2026-12-04-model-onboarding.md` 完整生命周期计划
- [x] 更新 `packages/contracts/src/auth.ts`（`MeResponse.modelOnboardingPending`）与 `packages/contracts/src/settings.ts`（`UPSTREAM_API_KEY_LABEL`、`ModelOnboardingStatus`、`ModelOnboardingState`）

### 阶段 2 · 后端状态机与跳过接口

- [x] `apps/server/src/models/store.ts`（与 `onboarding.ts`、`settingsJson.ts`）：新增 `model_onboarding` 读写与派生辅助函数；`saveModelCatalog` 同事务内当 `nextProviders.length > 0` 时将 `pending` 收敛为 `completed`；提供幂等 `skipModelOnboarding`（仅 `pending → skipped`）
- [x] `apps/server/src/routes/setup.ts` 与 `apps/server/src/routes/auth.ts`（抽取 `apps/server/src/auth/me.ts`）：共享 `buildMe` 防止漂移；`POST /v1/setup` 同事务确认 `providers.length === 0` 时写入 `model_onboarding = { status: 'pending' }` 并返回 `modelOnboardingPending`
- [x] `apps/server/src/routes/settings.ts`：新增 `POST /v1/console/settings/models/onboarding/skip`（`/v1/console/*` 鉴权与 CSRF，幂等返 `204`，不落 `audit_logs`）
- [x] 补齐服务端单测与集成测试（`onboarding.test.ts`、`modelOnboarding.int.test.ts`，78/78 文件、443/443 用例通过）

### 阶段 3 · 前端引导页、快速配置与提示

- [x] 抽取纯逻辑与可复用组件：`apps/web/src/modelQuickSetup.ts`、`apps/web/src/components/ModelQuickSetupForm.vue`、`apps/web/src/components/SetupSteps.vue`、`apps/web/src/pages/ModelOnboardingPage.vue`；`SetupPage.vue` 改用 3 步步骤条并在已有账号库分支同步标跳过 2、3 步
- [x] 拆分 `ModelLibrarySettings.vue` 纯逻辑至 `apps/web/src/modelLibrary.ts`（降至 997 行并移出 `scripts/lint/file-size.allowlist`），0 渠道空态挂载 `ModelQuickSetupForm`（动态 `:has-save-bar` 避免嵌套 `<form>`）并保留「使用完整模型库」切换入口
- [x] 更新 `apps/web/src/api/endpoints.ts` 与 `apps/web/src/routes.ts`：新增 `/onboarding` 路由与跳过端点；实现 `modelOnboardingPending` 白名单放行守卫、反向跳转 `/memories`、加入 `LOGIN_REDIRECT_BLOCKED_PATHS`、保存/跳过同步更新 `ME_KEY` 缓存、独立页 401 回跳 `login?next=/onboarding`
- [x] 补齐跳过后分层提示：`MemoriesModelsNotice.vue` 挂入 `MemoriesPage.vue`（仅双缺展示且可收起）；`OrganizeModelNotice.vue` 联动 `InboxPage.vue` 等优化跳转目标并补仅缺嵌入提示；`QuickCaptureModal.vue` 与 `MemoryEditor.vue`/`MemoryEpisodeActions.vue` 补直达配置入口
- [x] 补齐 `zh-CN` / `zh-TW` / `en` 三语词典（遵守 `copyRules.test.ts` 与 `{apiKey}` 占位符规则，复用 `UPSTREAM_API_KEY_LABEL`）
- [x] 更新与补齐前端单元测试（`modelQuickSetup.test.ts`、`routes.test.ts` 等，49/49 文件、337/337 用例通过）

### 阶段 4 · 文档同步

- [x] 更新 `docs/design.md`（初始化三步流、`model_onboarding` 状态与快捷配置约定）与 `AGENTS.md`（补充 `/onboarding` 与 `settings.model_onboarding` 约定）
- [x] 更新 `docs/deploy.md`（打通初始化到模型引导路径，修正模型标配化定位，保留脚本化 `POST /v1/setup` 说明）
- [x] 1:1 同步更新 `README.md`、`README.zh-CN.md`、`README.zh-TW.md` 的快速开始与模型 FAQ 口径

### 阶段 5 · 门禁验证、代码审查与归档

- [x] 运行完整门禁 `KIOKU_TEST_DATABASE_URL=postgres://kioku:kioku@localhost:55432/kioku scripts/check.sh`（全绿，含单文件行数棘轮 `--tighten`）
- [x] 完成独立代码审查（逻辑、安全、边界、文案与视觉门禁），修复全部 7 项确认问题（1 P0 / 2 P1 / 4 P2）并复核归零
- [x] 开 PR（#284）通过远端 CI 并合入 `main`（`cc3994ee`），归档本计划至 `docs/archive/plans/2026-12-04-model-onboarding.md` 并登记 `docs/archive/README.md`

## 验证记录

| 日期 | 项 | 命令或方法 | 结果 |
|---|---|---|---|
| 2026-12-04 | 计划建立与分支准备 | `git checkout -b feat/model-onboarding` | 通过 |
| 2026-12-04 | 独立代码审查与复核 | 独立只读全量 diff 审查（1 P0 / 2 P1 / 4 P2）并修复后复核 | 全部闭环归零 |
| 2026-12-04 | 行数棘轮收紧 | `scripts/lint/file-size.sh --tighten`（移除 `ModelLibrarySettings.vue` 并收紧 4 项白名单） | 通过 |
| 2026-12-04 | 全仓完整门禁 | `KIOKU_TEST_DATABASE_URL=postgres://kioku:kioku@localhost:55432/kioku scripts/check.sh`（comments / file-size / shellcheck / actionlint / typecheck / eslint / prettier / build / server 78 文件 445 用例 + web 49 文件 345 用例 + contracts 全测） | 完整检查通过 |

## 阻塞项

| 阻塞 | 影响哪些任务 | 等谁、等什么 | 记录日期 |
|---|---|---|---|
| 无 | — | — | 2026-12-04 |

## 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-04 | 建立初始化模型配置引导完整生命周期计划，完成阶段 1 契约修改 |
| 2026-12-04 | 完成阶段 2–4 前后端与文档落地、独立代码审查 7 项问题修复与全仓 `scripts/check.sh` 完整门禁验证 |
