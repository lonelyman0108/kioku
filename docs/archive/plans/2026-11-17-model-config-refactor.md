> 归档于 2026-12-01（已由 V2 架构取代）：历史阶段计划，现行架构见 [docs/design.md](../../design.md) 与 [ADR 0004](../../adr/0004-flat-single-owner-v2.md)。

# 模型配置重构 计划（Kioku）

> 统一模型服务商与模型条目管理，支持多协议格式、思考强度控制、按用途绑定与 Fallback 故障转移。
> 状态：已完成（等待 PR 与审阅）　　开始：2026-11-17　　负责人：agent（维护者审阅）

## 状态总览

| 期 | 进度 | 状态 | 结束标志 |
|---|---|---|---|
| 0 · 计划与设计 | 1/1 | 已完成 | 完成代码库评估，确定协议矩阵、迁移兼容与安全边界 |
| 1 · 契约与协议适配层 | 4/4 | 已完成 | `@kioku/contracts` 契约定稿；5 种格式适配器（Chat / Embedding / Thinking / Tools）与 Fallback 单测全过 |
| 2 · 存储、迁移与服务端接入 | 5/5 | 已完成 | `model-providers` / `model-bindings`、旧配置幂等迁移、主密钥轮换、抽取/整理/嵌入/隐私/测试台接入并过集成测试 |
| 3 · 管理界面与测试台改造 | 4/4 | 已完成 | `实例 › 模型` 重构（服务商与模型池 + 用途绑定）、测试台模型选择器、`copyRules` 与 `settingsPages` 校验通过 |
| 4 · 全量门禁与文档收尾 | 3/3 | 已完成 | 更新 `docs/design.md`，确认 Python SDK 不受影响，跑通 `scripts/check.sh` 与集成测试 |

## 决策摘要

1. **三层解耦**：
   - **服务商（Provider）**：`id`、`name`、`format`、`baseUrl`、`apiKey`（信封加密 + `sameOrigin` 沿用）。
   - **模型条目（Model Profile）**：挂载在服务商下，按 `kind` 分为 `chat` 与 `embedding`。
     - `chat` 携带 `id`、`label`、`model`、`thinking`（`default` | `off` | `minimal` | `low` | `medium` | `high`）、`thinkingStyle`（仅 `openai-chat` 可选：`auto` | `reasoning_effort` | `enable_thinking` | `none`）、`maxTokens`（可选；仅 `anthropic` 未填时自动补默认值）。
     - `embedding` 仅携带 `id`、`label`、`model`（不带对话专用参数）。
   - **用途绑定（Feature Bindings）**：
     - `extraction`：有序 `chat` 模型条目 ID 列表（Fallback 链）。
     - `dream`：`mode: 'inherit' | 'custom'`，默认沿用 `extraction`，可单独绑定 `chat` 模型链。
     - `privacy`：`off` | `http`（本地 NER `/detect`，保留独立地址与密钥）| `model`（从 `chat` 模型条目选 Fallback 链 + `minScore`）。
     - `embedding`：保留 `active` / `next` 双模型切换机制，各自保留逻辑模型标识 `model` + 有序 `embedding` 模型条目 ID 列表（1～5 个），保持 1024 维（`EMBEDDING_DIMENSIONS`）与余弦相似度 ≥ 0.99 测试校验。
     - `benchAgent`：在测试台从已配置 `chat` 模型条目下拉选择（默认优先用抽取主模型），单次请求不静默跨服务商 Fallback，确保知情同意（`consent`）地址与模型名准确。
2. **支持的 5 种 API 格式**（自研薄 `fetch` 适配器，复用 `withoutKey` / `fetchFailure` / `upstreamJson`）：
   - `openai-chat`：`/chat/completions`、`/embeddings`（支持 `dimensions`）。
   - `openai-responses`：`/responses`（对话专用）。
   - `anthropic`：`/v1/messages`（`x-api-key` + `anthropic-version`，`system` 顶层字段，必填 `max_tokens`，`thinking` 预算与 `signature` 透传；禁止挂载 `embedding`）。
   - `gemini`：`/v1beta/models/{model}:generateContent`（对话）与 `:batchEmbedContents` / `:embedContent`（`outputDimensionality: 1024`），`x-goog-api-key` 头（不拼 query），`thinkingConfig` 与 `thoughtSignature` 透传。
   - `ollama`：`/api/chat` 与 `/api/embed`（支持 `think` 与 `dimensions: 1024`）。
3. **思考强度默认策略**：`thinking === 'default'` 时不发送任何思考控制字段，确保普通/中转模型零侵入兼容。
4. **Fallback 触发边界**：仅在网络异常、单次超时、HTTP 错误或响应结构损坏/缺失内容时切换下一候选模型；调用方 `AbortSignal` 取消或业务输出 JSON 解析失败时不重试。区分单次超时与总时限；`extraction_runs.model` / `dream_runs.model` 写入实际命中的模型名；全部失败时聚合各节点经各自 `apiKey` 脱敏后的错误。
5. **存储、锁序、备份与迁移兼容**：
   - 存在 `settings` 表的 `model-providers` 与 `model-bindings`（及保留兼容视图），天然跟随全实例备份与恢复。
   - `SealedJson` 增加可选 `aad?: string` 字段，使旧格式（`settings:embedding`、`settings:extraction`、`settings:privacy_model`）在无主密钥的迁移阶段或从旧备份恢复后仍能正确解密；`crypto/rotation.ts` 同时覆盖 `model-providers`、`model-bindings.privacy.http.apiKey` 及遗留旧键；服务启动（`prepareMasterKey` 前）幂等迁移旧配置。
   - 全局固定加锁顺序：**先 `model-providers`（`FOR SHARE`/`FOR UPDATE`）再 `model-bindings`**，禁止反向加锁防死锁；删除正在被任一用途引用的服务商或模型条目时拦截报错；变更影响嵌入模型时刷新 `EmbedderSource` 缓存并让 `switchJob` 比对展开后的渠道指纹。
6. **测试台与界面合规**：
   - `BenchAgentMessage` 保留标准化字段（`role`/`content`/`tool_calls`/`reasoning_content`）并增加可选 `reasoning_blocks` 透传各家不透明签名，出站仅在 `block.format === target.format` 时还原；归一化各协议 `finishReason`。
   - 设置页保留 `models` 小节，严守 `copyRules.test.ts`（不出现禁用词如「层」，新组件登记 `UPSTREAM_KEYS`）与 `settingsPages.test.ts`（无圆角卡片/徽章、实心按钮与错误按钮约束）。

## 任务清单

### 第 1 期：契约与协议适配层
- [x] 在 `packages/contracts/src/models.ts`（及 `settings.ts`、`bench.ts`、`system.ts`、`sensitive.ts`）定义 Provider、ModelProfile、Bindings、测试结果、Bench 模型列表与跨协议透传字段契约
- [x] 在 `apps/server/src/models/` 实现 5 种格式适配器（`openaiChat`、`openaiResponses`、`anthropic`、`gemini`、`ollama`）及统一 Chat/Embed 请求接口
- [x] 实现 Fallback 执行器（单次超时 + 总时限 + `withoutKey` 聚合报错 + 命中模型追踪）与连通性/相似度测试
- [x] 补全 `@kioku/contracts` 与 `apps/server/src/models/__tests__/` 单元测试（覆盖 5 种协议请求/响应/思考/工具/Fallback）

### 第 2 期：存储、迁移与服务端接入
- [x] 在 `apps/server/src/settings/endpoint.ts` 扩展 `SealedJson.aad` 并实现 `apps/server/src/models/store.ts`（事务锁序、引用保护、旧配置幂等迁移）
- [x] 更新 `apps/server/src/crypto/rotation.ts` 与 `service.ts`，确保启动核对、主密钥轮换与旧备份恢复完整覆盖新旧键
- [x] 改造 `embedding/`（`settings.ts`、`source.ts`、`jobs.ts`、`worker.ts`）、`extraction/`（`settings.ts`、`buffer.ts`、`extract.ts`、`dream.ts`、`worker.ts`）与 `credential/privacy.ts`（含总超时控制）
- [x] 改造 `apps/server/src/bench/agentModel.ts`、`routes/bench.ts`、`routes/settings.ts`、`settings/systemInfo.ts`、`routes/overview.ts`
- [x] 适配并跑通服务端全部单元测试与数据库集成测试

### 第 3 期：管理界面与测试台改造
- [x] 在 `apps/web/src/api/endpoints.ts`、`icons.ts` 新增模型配置接口与图标
- [x] 重构 `apps/web/src/components/ModelSettings.vue` 为「服务商与模型」+「用途绑定（嵌入、抽取与整理、隐私识别）」，保持风格与按钮规范
- [x] 改造 `apps/web/src/components/BenchAgent.vue` 与 `apps/web/src/benchAgent.ts` 支持模型下拉选择、`consent` 同步与跨协议消息展示
- [x] 更新 `SystemInfoSettings.vue`、`DreamSuggestions.vue`、`MyDreamSettings.vue`、`SpaceImport.vue`、`BenchStepView.vue` 等关联文案，同步 `copyRules.test.ts`、`settingsPages.test.ts`、`benchAgent.test.ts`

### 第 4 期：全量门禁与文档收尾
- [x] 更新 `docs/design.md` 记录新的模型配置架构与设计决策
- [x] 核对 `sdks/python` OpenAPI 同步检查
- [x] 运行 `scripts/check.sh`（含数据库集成测试）全量通过
