> 归档于 2026-12-01（已完成）：相关改动已合入主干（#238）。

# 全局多语言支持（简中 / 繁中 / 英文）与插件同步计划

> 目标：为 Kioku 全栈（共享契约、服务端 API / MCP / 在场引擎 / 后台整理提示词 / `kioku-ctl`、管理界面 Web SPA）及 `kioku-plugins`（`@kioku-memory/core`、`@kioku-memory/cli` 含 TUI 与向导、全部 9 个 JS 平台插件与 Python Hermes 插件）提供一致的 `zh-CN`、`zh-TW`、`en` 三语支持，并将面向用户的仓库 README、文档、包清单与未配置生产默认语言统一为英文（`en`）。

## 架构决策

- **支持语言与默认语言**：支持 `zh-CN`（简体中文）、`zh-TW`（繁體中文）、`en`（English）；面向用户的 README、文档、页面 `<html lang>`、包清单及未配置时的生产默认语言统一为 `en`，由 `@kioku/contracts`（服务端/前端）与 `@kioku-memory/core`（插件/CLI）提供零新增外部依赖的归一化与解析工具。
- **零数据库迁移**：实例默认语言存入既有 `settings` KV 表（键 `locale`），供后台任务（摘要抽取、定时/跨记忆整理、向量嵌入）与无请求头接入使用；HTTP / MCP / 生命周期请求优先按 `Accept-Language` 覆盖，并支持环境变量 `KIOKU_LOCALE` / `KIOKU_LANG` 兜底（生产未配置默认 `en`，Vitest 环境下默认 `zh-CN` 兼容既有中文用例）。
- **Web 控制台**：浏览器偏好（`system | zh-CN | zh-TW | en`）持久化于 `localStorage`，动态绑定 Nuxt UI 4 `@nuxt/ui/locale`（`zh_cn` / `zh_tw` / `en`）、`<html lang>` 与请求头 `Accept-Language`；在初始化/登录/授权/不可用页、用户菜单与「设置 › 账号与登录设备」提供切换入口，并支持调整实例默认语言。
- **插件与 CLI**：零新增运行依赖；优先级 `--lang`/`--locale` > `KIOKU_LANG`/`KIOKU_LOCALE` > `<configDir>/config.json`（由 `kioku lang` 与 TUI `[L]` 切换维护，原子 0600 写入且保留其余字段）> `LC_ALL`/`LC_MESSAGES`/`LANG`（严守 POSIX 第一非空变量优先级）> 系统区域（`Intl` / Python `locale.getlocale`，含 BCP 47 扩展标签与 Windows CRT 区域名）> 生产默认 `en`；全部客户端 HTTP/MCP 请求附带 `Accept-Language`。
- **质量与棘轮守恒**：遵守 `scripts/lint/file-size.sh`（单文件 ≤ 1,000 行、既有白名单只减不增）、`scripts/lint/comments.sh` 与 `copyRules.test.ts` 三语键完整度、占位符一致性和术语门禁。

## 阶段规划与进度

### 阶段 1：底座与基础设施（已完成）
- [x] `kioku` 共享契约 `packages/contracts/src/i18n.ts`（语言枚举、归一化、`Accept-Language` 解析、契约校验与标签/卫生告警/构建信息多语映射、增量 Schema 字段）（`218b0e12`）
- [x] `kioku` 服务端 `apps/server/src/i18n/`（请求语言中间件、实例默认语言读写与 `/v1/console/settings/locale`、`firstIssue` 多语化）（`218b0e12`）
- [x] `kioku` 前端 `apps/web/src/i18n/`（响应式 `useI18n`、Nuxt UI locale 联动、`<html lang>`、`Accept-Language` 注入、分域词典脚手架、多语 `copyRules.test.ts`）（`218b0e12`）
- [x] `kioku-plugins` 核心运行时 `packages/core/lib/i18n.mjs`、核心模块多语化与 `Accept-Language` 透传、`sync-core.mjs` 同步至 9 个 JS 插件、`packages/cli/src/i18n/` 脚手架（`f41b0f6`）

### 阶段 2：全栈并行多语化（已完成）
- [x] `web-core-auth`：前端公共工具、布局、通用原语、登录/初始化/浏览器授权/不可用页与语言切换入口（`38c6c416`）
- [x] `web-memories`：记忆页及编辑、列表、历史抽屉、启动预览、随手记、单条规范与场景选择器（`57f2e3f7`）
- [x] `web-organize-creds`：整理页、建议审校台、结构检查、后台任务条及托管凭据工作台（`478b05eb`）
- [x] `web-settings`：设置页、终端密钥、模型库/路由/用量、账号与实例语言配置、备份与迁移（`547b75a4`）
- [x] `server-api`：服务端路由错误、认证/权限/凭据/导入导出/模型错误、`kioku-ctl` 运维命令（`745c0eff`）
- [x] `server-agent-llm`：MCP 工具与输出、启动加载与召回包裹、生命周期引导与繁中寒暄过滤、抽取/整理/随手记/规范 LLM 提示词（`8433a6e8`）
- [x] `plugins-cli-ui`：CLI 主入口（`--lang`、`kioku lang`）、全屏 TUI 与 `[L]` 语言切换、向导与各子命令（`4623204`）
- [x] `plugins-adapters`：10 个平台 CLI 适配器、9 个 JS 插件钩子/入口、Python Hermes 插件（`i18n.py` + pytest/ruff）（`e0a5c0c`）
- [x] `docs-kioku`：`kioku` 仓库 README / `docs/README.md` / `docs/deploy.md` / `docs/setup.md` / `index.html` / `package.json` 默认英文，新增 `README.zh-CN.md` 与 `README.zh-TW.md`（`1dea23c1`）
- [x] `docs-plugins`：`kioku-plugins` 仓库 README / CLI 与全部 10 个插件 README / `package.json` 与插件清单默认英文，新增 `README.zh-CN.md` 与 `README.zh-TW.md`（`4d09303`）
- [x] 服务端生产默认兜底语言对齐英文（`en`），测试环境保持 `zh-CN` 兼容既有中文用例并新增默认英文回归测试（`7e5f9ef0`）

### 阶段 3：集成合并、门禁验证、视觉走查与审查（已完成）
- [x] 合并全部工作分支至 `kioku` 与 `kioku-plugins` 的 `feat/global-i18n`
- [x] 补全三语键完整性、占位符一致性与防回退静态门禁测试
- [x] 更新 `docs/design.md`（新增 8.2 节）与 `docs/deploy.md`
- [x] 运行两仓完整 `scripts/check.sh`（含 19 个 PostgreSQL 集成测试、文件行数棘轮、sync-core 校验与 Hermes Python 门禁）
- [x] 浏览器三语（简中 / 繁中 / 英文）视觉走查（`/setup`、`/memories`、`/settings/account`、`/credentials`、`/organize` 与用户菜单实时切换）
- [x] 两仓只读代码审查与全部 P1/P2/P3 缺陷收敛

## 验证记录

- `kioku`（`feat/global-i18n`）：`KIOKU_TEST_DATABASE_URL=postgres://kioku:kioku@localhost:55432/kioku scripts/check.sh` 全部通过（注释流程编号检查、单文件/样式行数棘轮、shellcheck、actionlint、typecheck、eslint、prettier、contracts 50/50、web 39/39 文件 305/305、server 单测 + 19/19 PG 集成测试套件、tsdown + Vite 构建）。
- `kioku-plugins`（`feat/global-i18n`）：`node scripts/sync-core.mjs --check && scripts/check.sh` 全部通过（shellcheck、actionlint、typecheck、eslint、prettier、CLI 27/27 文件、core 与 9 个 JS 插件、Hermes ruff check/format + pytest）。
- 浏览器走查（本地构建产物 `127.0.0.1:18920`）：`/setup`（en）、`/memories`（en）、`/settings/account`（en 与零刷新切换 zh-TW）、`/credentials`（zh-TW）、`/organize`（en 与用户菜单语言区），零控制台错误、零横向溢出，并已收紧英文设置左侧栏标签避免截断。

## 阻塞与待确认项

- 当前无阻塞；待维护者确认是否开 PR（`scripts/pr.sh --no-merge`）及更新 GitHub 仓库英文 About 描述。
