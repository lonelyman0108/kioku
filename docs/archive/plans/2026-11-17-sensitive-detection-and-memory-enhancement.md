> 归档于 2026-12-01（已由 V2 架构取代）：历史阶段计划，现行架构见 [docs/design.md](../../design.md) 与 [ADR 0004](../../adr/0004-flat-single-owner-v2.md)。

# 敏感识别与记忆增强 计划（Kioku）

> 参考 `yetone/magpie` 的脱敏识别引擎与记忆整理机制，结合 Kioku 架构落地。
> 状态：已完成　　开始：2026-11-17　　负责人：agent（维护者审阅）

## 状态总览

| 期 | 进度 | 状态 | 结束标志 |
|---|---|---|---|
| 1 · 敏感识别与脱敏引擎 | 4/4 | 已完成 | 凭据扩充、PII 校验、上下文反误报、自定义规则与白名单在 `@kioku/contracts` 单测全过 |
| 2 · 落库架构、回扫与隐私模型接口 | 5/5 | 已完成 | 迁移、落库命中、空间隐私设置、pg-boss 异步回扫与隐私模型端点/测试接口联调通过 |
| 3 · 抽取脱敏、原话校验与整理晋升 | 3/3 | 已完成 | 抽取送审前不可逆打码、`quote` 校验、`memory_recall_stats` 高频晋升建议集成测试通过 |
| 4 · 管理界面、SDK 同步与全量门禁 | 4/4 | 已完成 | Web UI、文案检查、Python SDK 生成与 `scripts/check.sh` 全部通过 |

## 决策摘要

1. **业务边界**：凭据识别大幅增强（厂商 Token、URL 密码、HTTP Header、钱包私钥/助记词）+ 核心 PII 默认开启（手机号、中国身份证、银行卡、邮箱）+ 低频/易误报 PII 默认关闭按空间开启（公网 IP、MAC、SSN、IBAN、护照）+ 抽取链路送审前不可逆脱敏（`[REDACTED:<KIND>]`）。
2. **落库与查询架构**：放弃实时 SQL `~*` 跑大正则；写入/修改时由完整 JS 引擎计算敏感命中并把结果（`sensitive_credential`、`sensitive_pii`、`sensitive_findings`、`sensitive_revision`）落库，列表筛选与待处理统计直接查库；规则或空间隐私配置变更时通过 pg-boss 后台任务分批异步回扫。
3. **处置策略**：
   - 新增明文凭据仍按原有门禁拦截（400 `MemoryWriteError`，支持显式放行进待处理、转存为 `{{cred:...}}` 或忽略）。
   - 仅检出 PII 时不强制阻断、不强制存密码库，写入后自动进待处理提醒，支持一键打码（`***` 或 `[REDACTED:<KIND>]`）或确认忽略当前版本。
   - 抽取链路：送外部抽取模型前对对话文本做不可逆占位打码，模型输出再做二次敏感扫描；候选事实需附带用户原话 `quote` 并由服务端规范化校验防幻觉。
4. **自定义与模型扩展**：支持空间级自定义规则（前缀/正则）与全局忽略词白名单；实例设置支持配置外部/本地隐私检测模型（HTTP NER 端点或 OpenAI 兼容小模型），空间按需开启。
5. **整理（Dream）高频晋升**：将 `memory_recall_stats` 传给整理模型，提示其优先把高频联系人事实提炼进 `user://` 记忆，并为高频策展记忆新增 `promote` 建议类型（建议设为重要或加入启动加载）。

## 任务清单

### 第 1 期：敏感识别与脱敏引擎（`@kioku/contracts`）
- [x] 在 `packages/contracts/src/sensitive.ts` 实现多类敏感规则（扩充凭据、PII 校验、反误报上下文管道、自定义规则与白名单、不可逆打码）
- [x] 在 `packages/contracts/src/credentials.ts` 保持兼容导出并接入反误报增强
- [x] 在 `packages/contracts/src/settings.ts`、`memories.ts`、`console.ts`、`dream.ts`、`names.ts` 补充隐私设置、敏感命中视图、打码请求、Dream `promote` 契约
- [x] 补全并跑通 `@kioku/contracts` 单元测试

### 第 2 期：落库架构、回扫与隐私模型接口（`@kioku/server`）
- [x] 新增数据库迁移 `0008_sensitive_privacy.sql` 与 `schema.ts`、`spaceExport.ts` / `spaceImport.ts` 适配
- [x] 实现实例级隐私检测模型客户端与设置接口（HTTP NER / OpenAI 兼容 + 测试连接）
- [x] 实现空间隐私设置接口与服务端敏感检测服务（结合空间规则、白名单与可选隐私模型）
- [x] 改造 `MemoryService` 写入/更新/列表/概览/待处理逻辑改查落库字段，新增一键打码接口
- [x] 实现 pg-boss 后台回扫任务 `rescan-sensitive`

### 第 3 期：抽取脱敏、原话校验与整理晋升（`@kioku/server`）
- [x] `extraction/extract.ts` 与 `prompt.ts`：送审前脱敏 + 输出 `quote` 用户原话校验 + 二次敏感过滤
- [x] `extraction/dream.ts` 与 `dreamPrompt.ts`：接入 `memory_recall_stats`，支持高频事实提炼指引与 `promote` 建议
- [x] `memory/suggestions.ts` 与 `memory/service.ts`：支持执行/拒绝 `promote` 建议并写测试

### 第 4 期：管理界面、SDK 同步与全量门禁
- [x] 实例设置新增「隐私识别模型」设置面板；空间设置新增「隐私与脱敏」设置面板
- [x] `InboxPlaintext.vue` 扩展支持凭据/PII 分类显示与一键打码；`DreamSuggestions.vue` 支持 `promote` 建议展示与执行
- [x] 运行 `sdks/python/generate.sh` 同步 Python SDK，更新 `docs/design.md`
- [x] 运行 `scripts/check.sh`（含集成测试与 UI 文案测试）全量验证
