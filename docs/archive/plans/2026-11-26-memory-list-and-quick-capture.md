> 归档于 2026-12-01（已完成）：相关改动已合入主干（#173，随 v0.7.0 发布）。

# 记忆列表改版与随手记自动归并计划

聚焦解决 Kioku v0.6.0 管理界面「记忆」页的两个核心痛点：

1. **列表标题可读性（方案 A + 统一线轨图例）**：放弃默认 360px 窄栏 + 75% 空白右栏，改为「默认全宽清单 + 右侧按需抽屉（Side Peek）+ 一键全屏展开」；将 13 个项目与 99% 覆盖率的 `topics`、环境、场域及「无项目归属」收纳至顶栏单行下拉筛选；以「3px 左缘实线（常驻）/ 湖色虚线（摘要）+ 纯标题 100% 左缘对齐 + 副行状态文字 + 顶栏分段图例」彻底解决样式参差问题。
2. **随手记自动归并（方案 3 + 方案 1 降级）**：在记忆页顶栏（及 `⌘J` / `⌘K`）提供单框「随手记」入口，经「混合召回 Top-5 + 通用常驻核心块 → 单次 LLM 局部补丁（不重写全文）→ 原地行级 Diff 一键确认」归并入既有大块记忆；支持候选目标切换、「改为文末追加」「存为新记忆」逃生舱、双链与凭据占位符完整性校验、乐观锁更新与通知条一键回滚；未配置对话模型或模型不可用时无感降级为「检索选目标 + 小节确定性追加」。

不新增数据库表与迁移，不新增顶级导航（保持 3+1），不引入闪念/每日笔记新数据物种。

---

## 全生命周期阶段总览

| 阶段 | 内容 | 状态 |
|---|---|---|
| 阶段 0：调研与交互原型确认 | 线上实例实测诊断、同类产品方案比选、本地 HTML 纸墨交互原型走查与定稿 | ✅ 已完成 |
| 阶段 1：共享契约与纯工具函数 | `packages/contracts` 扩展列表筛选与随手记契约、Markdown 局部补丁与完整性校验纯函数 | ✅ 已完成 |
| 阶段 2：服务端实现与集成测试 | 列表归属筛选与按频次排序主题、`extraction/capture.ts`、`POST /v1/console/entries/capture` 与单测/集成测试 | ✅ 已完成 |
| 阶段 3：管理界面实现与前端测试 | 全宽清单/Side Peek/全屏展开、顶栏收敛筛选、统一线轨图例、`QuickCaptureModal` 与 `⌘K` 联动 | ✅ 已完成 |
| 阶段 4：全量门禁与本地实例走查 | 全量 `scripts/check.sh` 门禁、起本地预览实例、Chrome DevTools 亮暗双主题端到端走查、交付用户确认 | ✅ 已完成 |
| 阶段 5：提交、PR、CI 与审查合并 | 分支规范提交、开 PR、CI 通过、代码审查修复并待维护者确认合并 | 🔄 进行中 |

---

## 任务清单

### 阶段 0：调研与交互原型确认
- [x] 只读核对线上实例（v0.6.0，86 条记忆实测数据）与 `origin/main` 代码根因
- [x] 同类产品布局与随手归并方案调研，确定「方案 A + 方案 3」选型
- [x] 输出本地纸墨 HTML 交互原型并完成统一线轨图例调整，用户确认通过

### 阶段 1：共享契约与纯工具函数
- [x] `EntryListQuery` 新增 `projectScope`（`assigned` / `unassigned`）筛选参数
- [x] `packages/contracts/src/entries.ts` 新增 `CapturePlanRequest`、`CapturePlanResponse` 等随手记契约
- [x] 新增纯函数：`extractMarkdownHeadings`、`applyMarkdownAppend`、`applyCapturePatch`、`checkCaptureIntegrity`
- [x] 补全 `packages/contracts/src/__tests__/entries.test.ts` 单元测试并验证通过（14/14）

### 阶段 2：服务端实现与集成测试
- [x] `EntryService.listConsole` 支持 `projectScope` 筛选，且 `facets.topics` 按使用频次降序返回常用主题
- [x] 新增 `apps/server/src/extraction/capture.ts`：混合召回候选池（含通用常驻核心块补充）、不截断大块正文的局部补丁 Prompt、确定性补丁拼装与安全回退、双链/凭据完整性校验、无模型或失败降级 `manual`
- [x] `apps/server/src/routes/memories.ts` 注册 `POST /v1/console/entries/capture`
- [x] 新增 `capture` 单元测试与 `memories.int.test.ts` 端到端集成测试（涵盖 `insert_under_heading` / `replace` / `append` / `create` / `noop` / 无模型降级 / `projectScope` 筛选）

### 阶段 3：管理界面实现与前端测试
- [x] `apps/web/src/icons.ts` 注册新增 Lucide 图标（筛选、全屏展开/收起、随手记）
- [x] `apps/web/src/api/endpoints.ts` 接入 `capturePlan`
- [x] 重构 `MemoriesPage.vue`、`MemoryList.vue`、`MemoryEditor.vue`：默认全宽清单、按需 Side Peek 抽屉、一键全屏展开、键盘导航（`↑/↓/j/k/Esc/⌘J`）、顶栏收敛筛选 Popover（含归属范围与主题）、五分段视图（`全部` / `┃ 常驻` / `按需` / `┊ 近期摘要` / `回收站`）与 3px 实线/虚线统一图例、纯标题左对齐
- [x] 新增 `QuickCaptureModal.vue`（单框输入、敏感明文前缀提醒、候选切换、行级 Diff 预览、微调编辑、逃生舱、无模型小节追加、确认后通知条查看与一键回滚）
- [x] `useConsoleSearch.ts` / `routes.ts` 在 `⌘K` 面板补充「随手记」直达入口
- [x] 更新 `apps/web/src/__tests__/memories.test.ts` 并确认 `copyRules.test.ts`、`tokens.test.ts`、`typecheck`、`build` 全通过

### 阶段 4：全量门禁、审查修复与本地实例走查
- [x] 运行首轮完整门禁 `KIOKU_TEST_DATABASE_URL=... scripts/check.sh` 与本地预览初版走查
- [x] 完成「按需」分组补充及全量独立代码/UI 审查修复（搜索框与工具栏 30px/13px 统一样式、Side Peek 顶栏 36px 对齐、表单无障碍与暗色对比度、冷启动/同页 `⌘K` 随手记体验、撤销乐观锁防覆盖、CRLF 归一化、合并超长/零变更兜底、请求取消静默处理、BM25 常驻槽位保留、随机分隔符防提示注入与状态机 JSON 提取）
- [x] 重跑全量门禁 `scripts/check.sh` 并以最新版本重启本地预览实例完成 Chrome DevTools 像素级与端到端复测（工具栏 6 项控件全部 30px / 13px 齐平、Side Peek 顶栏 36px 精确对齐、表单无障碍零缺项、搜索清空尾缀 `pe-9` 避让、亮/暗双主题与随手记局部替换全通过，零控制台错误与 CSP 违规）
- [x] 交付更新后的本地预览实例与改动清单给用户实机走查确认（已确认）

### 阶段 5：提交、PR、CI 与审查合并
- [x] 清理临时预览实例与预览库
- [x] 按规范提交并通过 `scripts/pr.sh --no-merge` 开启 PR #173
- [x] 完成首轮 CI 绿灯与独立只读代码审查（无阻塞项），顺手收口 5 项前端边界体验（跨页点击通知条查看记忆跳转、`Ctrl+Shift+J` 不误拦 DevTools、`listbox` ARIA `role="none"`、小节切换防覆盖微调草稿、`textarea` `fixed: true` 一致性）
- [ ] 复跑 CI 全绿并完成合并

---

## 验证记录

- 阶段 0：本地交互原型在 Chrome DevTools 1440×900 亮/暗双主题走查通过，零报错。
- 阶段 1：`pnpm --filter @kioku/contracts typecheck && test` 通过（4 个测试文件 / 15 条用例）。
- 阶段 2：`@kioku/server` 单元测试与数据库集成测试通过（19 个测试文件 / 60 条用例，涵盖 `projectScope`、`facets.topics` 频次排序、`restore` 乐观锁与 `capture` 全路径加固）。
- 阶段 3：`@kioku/web` `build` / `typecheck` / `test`（17 个测试文件 / 108 条用例，含 `copyRules.test.ts`、`tokens.test.ts`、`diff.test.ts`、`routes.test.ts`、`memories.test.ts`）通过。
- 阶段 4：`KIOKU_TEST_DATABASE_URL=postgres://kioku:kioku@localhost:55432/kioku scripts/check.sh` 完整门禁全绿通过（40 个测试文件 / 183 条用例全过）；本地预览实例 `http://127.0.0.1:18931` 在 Chrome DevTools 隔离上下文复测通过（工具栏 30px / 13px 统一、Side Peek 36px 齐平、暗色对比度、表单无障碍与随手记局部替换链路全部验证，零控制台错误与 CSP 违规）。

## 阻塞项

- 无。
