> 归档于 2026-12-01（已完成）：相关改动已合入主干（#218–#220）。

# 模型库解耦与整理降耗计划

本计划覆盖 Kioku 模型架构解耦、输出上限瘦身、整理链路止血降耗及外侧上下文轻量微调的完整生命周期。坚守 V2 极简边界：维持 12 张扁平表架构（零 DDL 迁移）、单一 OpenAI 兼容协议、启动同步主密钥轮换兼容与纸墨线框视觉体系，剔除低回报代码膨胀。

## 1. 背景与核心设计决策

- **模型库与功能选用解耦（零 DDL，复用 `settings` 表 KV）**：
  - 将原先耦合在 `settings.embedding` / `settings.chat_llm` 的配置拆分为轻量两层：
    - **模型库（`settings.model_providers`）**：渠道承载 `name`、`baseUrl`、加密 `apiKey`、`enabled`，内嵌该渠道下的模型清单（`id`、`kind`、`model`、`label`）；同一网关下的多个模型共享端点与密钥，轮换密钥只改一处。
    - **功能选用（`settings.model_bindings`）**：固定 3 个核心槽位——**嵌入与向量索引（`embedding`）**、**快速任务（`fast`，默认支持 `inherit` 跟随深度整理，负责会话摘要抽取、随手记规划及后续下沉的轻量微任务）**、**深度整理（`organize`，负责增量/规范/跨记忆整理与修订）**；思考等级（`reasoningEffort`）挂在功能槽位上，单模型可按功能分档、多模型可直接分流至轻量模型。
  - **主密钥轮换与老配置零风险迁移**：
    - `SealedJson` 增补可选 `aad?: string`；读取时若尚无 `model_providers` 则从遗留 `embedding`/`chat_llm` 在内存中无副作用合成，保存时原子落盘并清理遗留键，老密文原样保留历史 `aad`（无需主密钥即可幂等迁移）。
    - `crypto/rotation.ts` 重封时原样保留 `item.aad`，`listSealedModelSettings` 同时扫描 `model_providers` 与遗留键，保障启动重封与只读命令 `kioku-ctl status` 永不失解。
  - **安全与副作用边界**：
    - 仅当 `embedding` 槽位解析后的最终 `(baseUrl, model, enabled)` 变化时才清理旧向量并触发补齐；删除仍被功能槽位引用的渠道或模型时明确拦截。
    - 测试接口按 `providerId` 复用已存加密密钥时强制校验请求 `baseUrl` 与渠道已存地址同源（`sameOrigin`），防止误改地址泄露密钥。
    - 保留 `ModelsSettingsResponse` 的 `embedding`/`chatLlm` 派生兼容字段，设置页保留 `/settings/embed`、`/settings/chat` 旧路径映射；改动全在服务端与控制台内部，不影响 `kioku-plugins`。
- **输出上限做减法（废除拍脑袋加码）**：
  - 在 OpenAI 兼容接口下，`max_tokens` / `max_completion_tokens` 同时管辖思考与可见输出总和，且是硬切刀而非节流阀。按思考等级硬加固定常数会跨模型失配、反杀 `16,384` 自动扩容并虚抬轻量任务上限。
  - 删除 `REASONING_MAX_TOKENS_BONUS`、`computeInitialMaxTokens`、16,384 翻倍扩容及 6 处业务调用方的 `compute*MaxTokens` 估算，默认不传 `max_tokens` 让模型使用原生完整输出窗；仅在 `client.ts` 保留极简兜底（遇上游 400 明确缺 `max_tokens` 或不传却命中 `length_limit` 静默小默认时，补发一次宽裕大帽并按 `(baseUrl, model)` 缓存 1h）。
  - 测渠道模型连通性默认走 `default`（不注 `reasoning_effort`）；测功能槽位时才透传对应 `reasoningEffort`（`allowReasoningFallback: false`）；`outputChars === 0` 截断报错明确建议调低思考等级。
- **整理止血与高 ROI 轻量省流**：
  - 阻断 `dream_standard` 纯思考耗尽（`outputChars === 0`）触发的递归二分雪崩，递归子调用计入总上限，连续截断/超时触发熔断，单条失败引入冷却退避避免坏词条常驻队首。
  - 收口 `extract-episode` 两层重试乘积（8 次 → ≤3 次）并过滤极短纯寒暄单轮桶；为 `dream` 队列 3600s 绑定 `AbortSignal` 防僵尸续跑；`tidy` 降并发同步响应 503/过载错误。
  - 低成本省流：`dream_standard` 邻居预算按子批缩放且默认 `summary` 优先、`tidy` 允许正向省略未改 `content`、`reconcile_locate`/`links`/`boot_trim`/`repair_json` 下沉 `fast`、稳定缓存前缀（`frequentTopics` 前置、`nonce` 移出静态 `system`）。
- **明确裁剪（不纳入本计划，防代码膨胀）**：
  - 不做客户端 SSE 双轨护栏（`maxPreContentMs`/`maxReasoningChars`/`maxVisibleChars` 与新错误类），沿用 `timeoutMs` + 45s SSE 空闲超时。
  - 不做 `outputChars === 0` 截断自动降档重试（避免静默复烧与掩盖配置问题）。
  - 不做 `json_schema` Strict Outputs、`tidy` 短词条合批与有状态同会话 `<recall>` 去重缓存。
  - `cross_memory` 负结果版本水位与 `update`/`revise` 全链路局部 patch 延后观察，待实际用量触发再评估。

## 2. 分期清单

### 第 1 期 · 模型库与功能选用解耦 + 输出上限瘦身（已完成）
- [x] 建立本全生命周期计划文档，明确三期范围、安全护栏与反膨胀边界
- [x] 扩展 `packages/contracts/src/settings.ts` 模型库（`ModelProviderConfig`/`ModelProviderInput`）、功能选用（`ModelBindingsConfig`/`UpdateModelBindingsInput`）与 `TestModelRequest.providerId` 契约并补齐契约单测
- [x] 实现服务端 `models/store.ts` 模型库与 3 槽位存储/解析（`loadResolvedModelForSlot`/`loadResolvedChatSlots`）、幂等兼容迁移、`SealedJson.aad` 支持及 `crypto/rotation.ts` 重封保留 `aad`
- [x] 更新 `routes/settings.ts`、`routes/auth.ts`、`routes/setup.ts`、`routes/dream.ts`、`embedding/`、`recall/`、`jobs/queue.ts`、`extraction/buffer.ts` 接入槽位解析、引用删除保护、嵌入变更判定与测连同源校验
- [x] 瘦身 `models/client.ts` 输出上限逻辑：默认不传 `max_tokens`、移除固定思考加码与 6 处业务调用方 `compute*MaxTokens` 估算、保留极简 400/静默小默认大帽兜底并清晰化 0 输出截断提示；全量调用方接入槽位解析
- [x] 重构前端「设置 › 模型与整理」为「模型库 / 功能选用 / 定时计划 / 调用与用量」，保留旧路由兼容、同步命令面板与用量参考单价收集，通过 `copyRules.test.ts` 与纸墨视觉规范
- [x] 补齐单元与 PostgreSQL 集成测试（含主密钥轮换保留 `aad`、旧配置迁移、同源测连校验、同名嵌入换址全清向量与静默小默认防污染缓存），通过完整 `scripts/check.sh` 门禁、独立代码审查与 Chrome 实机验收

### 第 2 期 · 整理止血与高 ROI 轻量省流（已完成）
- [x] 阻断 `dream_standard` `outputChars === 0` 递归二分拆批，增加子调用总数硬上限、连续截断/超时熔断与失败词条退避冷却，避免队首死循环
- [x] 收口 `extract-episode` 两层重试（HTTP `maxRetries: 0` + 队列 `retryLimit: 2`）并跳过极短低信息量单轮桶；为 `dream` worker 绑定 3600s 超时 `AbortSignal`；`dream_tidy` 并发退让同步响应 `server`（503/过载）错误
- [x] 优化 `dream_standard` 邻居上下文：按子批缩放邻居预算，邻居默认优先传 `summary`/大纲（仅高相似或直连双链展开正文），过滤低分 FTS 兜底
- [x] 落地 `dream_tidy` / `single_tidy` 免重写正文元数据快路径（提示词允许省略未改 `content`、仅命中确定性修复时直接生成零 LLM 建议）
- [x] 将 `reconcile_locate`、`links`、`boot_trim` 与全部 `repair_json`（含 `singleTidy`）下沉至 `fast` 槽位
- [x] 稳定 Prompt 前缀以利缓存：`tidy` 将共享 `frequentTopics` 提到正文前；`capture_plan`/`capture_refine`/`revise_suggestion` 将随机 `nonce` 移出静态 `system` 提示词
- [x] 补齐测试并通过完整 `scripts/check.sh` 门禁与代码审查

### 第 3 期 · 外侧常驻与召回无状态微调（已完成）
- [x] 精简 `lifecycle/lifecycle.ts` 静态 `GUIDANCE` 引导文案，消除与 MCP 工具描述的重复
- [x] 截断 `recall/boot.ts` 中 `formatSummaryBlock` 最近 3 条会话摘要单条长度，并在项目相关记忆已满时适度收缩近期列表
- [x] 在 `lifecycle/handlers.ts` `prompt.submit` 跳过极短纯确认句，避免无意义嵌入请求与召回注入
- [x] 为 `RecallCandidate` 与 `formatRecallBlock` 增补 `charCount`（`char_length(content)`），对长记忆标注字数提示引导优先按大纲读取
- [x] 补齐测试并通过完整 `scripts/check.sh` 门禁与代码审查

## 3. 验证记录

### 第 1 期
- 命令：`KIOKU_TEST_DATABASE_URL=postgres://kioku:kioku@localhost:55432/kioku scripts/check.sh`
- 结果：完整检查通过（注释编号检查、`shellcheck`、`actionlint`、`typecheck`、`lint`、`format:check`、`build` 全绿）
  - `packages/contracts`：7 个测试文件，33 项通过（含新增 `settings.test.ts`）
  - `apps/web`：30 个测试文件，206 项通过（含 `copyRules.test.ts`、`tokens.test.ts`、`styleConsistency.test.ts`、`routes.test.ts`、`settings.test.ts`、`consoleSearch.test.ts`、`modelUsage.test.ts`）
  - `apps/server`：39 个测试文件，231 项通过（含新增 `store.test.ts`、`store.int.test.ts` 与更新后的 `client.test.ts`、`rotation.int.test.ts`、`settingsAndExport.int.test.ts`）
- 浏览器实机验收：独立隔离库启动构建产物，在 Chrome 桌面 `1440×900`（浅色/深色）与移动 `390×844` 验证初始化、模型库增改存、三槽位功能选用、旧路由兼容、删除引用拦截、用量参考价与命令面板，0 CSP 违规、0 控制台错误、0 横向溢出。

### 第 2 期
- 命令：`KIOKU_TEST_DATABASE_URL=postgres://kioku:kioku@localhost:55432/kioku scripts/check.sh`
- 结果：完整检查通过（注释编号检查、`shellcheck`、`actionlint`、`typecheck`、`lint`、`format:check`、`build` 全绿）
  - `packages/contracts`：7 个测试文件，33 项通过
  - `apps/web`：30 个测试文件，206 项通过
  - `apps/server`：40 个测试文件，248 项通过（含新增 `dreamPrompt.test.ts` 与扩展后的 `dreamResilience.test.ts`、`limitsAndBatching.test.ts`、`reconcile.test.ts`、`extract.test.ts`、`capture.test.ts`、`captureRefine.test.ts`、`reviseSuggestion.test.ts`、`extractionAndDream.int.test.ts`）
- 独立代码审查：识别并闭环修复 1 项 P0（`topics` 静态边界标签转义）、5 项 P1（`crossMemory` 超时状态归类、确定性 `tidy` 不预推进检查水位与明文密钥告警、瞬时错误不写冷却、收紧单轮寒暄过滤防误杀）与 6 项 P2（数据库时钟对齐、可清理超时定时器、单条子批邻居展开保底预算与高相似优先、5xx 退避及 `outputChars=0` 簇降级拦截、空改正文清空 `archivedNotes` 与预清洗摘要文案、零宽格式字符边界转义与草稿单行折叠），复核通过 LGTM。

### 第 3 期
- 命令：`KIOKU_TEST_DATABASE_URL=postgres://kioku:kioku@localhost:55432/kioku scripts/check.sh`
- 结果：完整检查通过（注释编号检查、`shellcheck`、`actionlint`、`typecheck`、`lint`、`format:check`、`build` 全绿）
  - `packages/contracts`：7 个测试文件，33 项通过
  - `apps/web`：30 个测试文件，206 项通过
  - `apps/server`：40 个测试文件，251 项通过（含更新后的 `scopeDisplay.test.ts`、`lifecycle.int.test.ts`、`presence.int.test.ts`）
- 独立代码审查：通过 LGTM（0 项 P0、0 项 P1），同步落地 3 项 P2 建议（`isTrivialRecallPrompt` 补齐 `\p{Cf}\ufe0e\ufe0f` 过滤 emoji 变体与零宽字符、`GUIDANCE` 在 420 字内保留 `kioku run -e VAR=<标识> -- <命令>` 注入写法、补齐边界测试断言）。
