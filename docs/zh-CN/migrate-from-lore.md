<p align="right"><a href="../migrate-from-lore.md">English</a> | 简体中文 | <a href="../zh-TW/migrate-from-lore.md">繁體中文</a></p>

# 从 Lore 迁移到 Kioku

本指南介绍如何将现有的 [Lore](https://github.com/FFatTiger/lore) 实例（`lore-backup-v1` 导出格式）完整迁移至 Kioku——在不覆盖已有数据的前提下导入记忆、核对字段映射与明文敏感信息、完成导入后清理与加固，并将本机各 Coding Agent 客户端平滑切换至 Kioku。

## 准备与前置条件

1. **部署并初始化 Kioku：** 先按 [部署与运维](deploy.md) 启动新的 Kioku 实例并创建管理员账号。若准备保存上游模型 API Key，或将 Lore 记忆正文里的明文密码拆入 Kioku 的 **凭据**，请务必在 `.env` 中配置 `KIOKU_MASTER_KEY`。
2. **决定模型选用（导入前可选）：**
   - 提前配置 1024 维嵌入模型后，Lore 记忆导入完成即会自动触发后台向量补齐。
   - 若希望保持接近 Lore 的低 LLM 调用量（关闭每轮对话的自动会话摘要抽取），可按需配置嵌入模型与 **深度整理** 模型，然后在 **设置 › 功能选用** 中将 **快速任务** 设为 **单独指定模型** 且保持「停用」（并在 **设置 › 定时计划** 关闭定时「规范整理」）。也可完全不配对话模型——启动加载、混合/BM25 全文召回、手动读写、版本历史与零模型 **结构检查** 均可正常使用。
3. **切换完成前保留 Lore：** 在确认导入结果与新会话召回正常前，保持旧 Lore 服务可访问（或先下载一份备份 JSON）。

## 第 1 步：从 Lore 导入记忆

打开 Kioku 管理界面，进入 **设置 › 备份与迁移** → **导入数据** → 选择 **外部导入 · Lore**。

导入固定走 **两步流程（预览 → 应用）**，且 **绝不覆盖已有记忆**。提供两种方式：

### 方式 A：上传导出文件

适合 Lore 部署在公网明文 HTTP、位于鉴权网关后方，或已离线仅保留导出文件的场景。

1. 在 Lore 中导出 JSON 备份文件（`lore-backup-v1` 格式）。
2. 选择 **上传导出文件**，拖入或选取 `.json` 文件。
3. 点击 **预览导入**。

文件上传前，浏览器会自动将其裁剪为 Kioku 所需的 5 张核心表（`nodes`、`memories`、`edges`、`paths`、`glossary_keywords`），并剥离已废弃记录的 `content`；Lore 的 `app_settings`（可能包含模型 API Key）与召回日志绝不会上传。裁剪后的上传体积上限为 **32 MiB**（单表最多 200,000 行）。

### 方式 B：从地址拉取

适合 Kioku 服务端能经 HTTPS 或内网 / 本机直连 Lore 的场景。

1. 选择 **从地址拉取**。
2. 填写 Lore 服务基础地址——例如 `https://lore.example.com` 或 `http://127.0.0.1:18901`（地址中不要包含查询参数、片段或 Basic Auth 账号密码）。
3. 填写 Lore 的 **API Token**（若 Lore 未开启鉴权则留空）。令牌仅用于本次拉取，绝不保存、不进日志。
4. 点击 **预览导入**。

Kioku 服务端直接请求 `GET <基础地址>/api/backup?action=export`（不跟随重定向、超时 120 秒、响应上限 **128 MiB**）。若在非内网地址上使用明文 `http://`，界面会提示 API Token 将明文传输，建议改用 HTTPS 或方式 A 上传文件。

## 第 2 步：核对字段映射、冲突与告警

### Lore 数据如何映射到 Kioku

| Lore 字段 / 概念 | Kioku 导入结果 | 说明 |
|---|---|---|
| 活跃记忆（`deprecated = false`） | 正式记忆（`kind = 'entry'`） | 每个节点仅取最新未废弃版本；已废弃行、空正文或超过 100,000 字符的记录会自动跳过并在预览说明原因 |
| 正文首个 `# H1` 标题或路径末段 | `title` | 自动从 `content` 剥离重复首行 `# H1` 及旧版行内 glossary 行 |
| `edge.priority <= 0` | `bootMode = 'full'` | 会话启动时进入全文常驻预算展开 |
| `edge.priority === 1` | `bootMode = 'index'` | 会话启动时进入独立目录常驻槽 |
| `edge.priority >= 2` | `bootMode = 'none'` | 按需召回 |
| `core://agent/<runtime>` | `runtimes` + `topics` | 合法客户端标识（排除 `generic` 与 `mcp`）归入 `runtimes`；`agent` 与其余路径段归入 `topics` |
| `project://<repo>/...` 或 `projects://<repo>/...` | `projects` + `topics` | 归一化后的仓库名归入 `projects`；其余路径段归入 `topics` |
| 其他域与路径段 | `topics` | 每条记忆最多保留 5 个归一化主题标签 |
| `glossary_keywords` | 不导入 | 仅校验备份格式兼容性，不再灌入 `topics`（Kioku 依靠向量 + `kioku_zh` BM25F + 场景标签召回） |
| `edge.disclosure` | `disclosure` | 最长截断至 500 字符 |
| Lore 内部 URI（`core://...`、`project://...`）与 `[[slug]]` 链接 | `[[m-xxxxxx]]` 双链 | 分配短 ID 后在第二遍自动改写代码块之外的内部引用 |
| `node.created_at` 与最新记忆 `created_at` | `createdAt` 与 `updatedAt` | 保留原始创建与更新时间 |
| 设备环境 / 场域 | `envs = []`、`realms = []` | Lore 无对应的硬隔离维度，导入后按需手动补标 |

### 点击导入前在预览列表重点核对

利用筛选器（**全部**、**可导入**、**冲突或跳过**）逐项检查：

- **排除 Lore 专属启动规则：** `core://agent`、`core://agent/<client>` 等节点常包含 Lore 专属工具名（`lore_get_node`、`lore_create_node`）、URI 树规范、`priority` 配额或 `glossary` 写法。建议在预览时取消勾选（或导入后立即清理），避免与 Kioku 内置使用引导冲突。
- **留意同名冲突：** 与 Kioku 现有记忆同名的条目会标记为 `已有同名 · 跳过`，点击 **全选可导入** 时默认不勾选；确需保留两份时可手动勾选。
- **记下明文密钥告警：** Kioku 会在预览时扫描常见明文前缀（私钥块、AWS、GitHub、Slack、OpenAI、Anthropic、Kioku 访问密钥、数据库连接串、Bearer JWT）并附带非阻断提示，请记下命中条目以便第 3 步拆分。

点击 **导入（N 条记忆）** 执行写入。每条导入记忆会获得不可变 Base30 短 ID（`m-xxxxxx`）、初始 `create` 版本记录；若已启用嵌入模型，后台将自动入队补齐向量索引（`embed-backfill`）。

## 第 3 步：导入后清理与安全加固

切换客户端前，建议完成以下核查：

1. **将明文秘密迁入托管凭据：**
   针对预览标出明文告警的记忆（以及此前写在 Lore 正文中的密码、令牌或私钥），在 **凭据** 页新建托管凭据（单条支持最多 32 个命名字段、明文派生 `uris`/`username` 索引、可选标签 `tags` 与 `allowed_realms`），随后从记忆正文删除明文秘密，仅以自然语言保留服务地址、端口、角色与凭据标识。此后 Agent 通过 `kioku_list_credentials` 检索目录，执行命令时通过 `kioku run -e VAR=<slug>[#<field>] -- <command>` 直接注入子进程环境变量，或在密钥显式允许读取明文时经 `kioku_reveal_credential` 按需受控读取。
2. **复查常驻启动记忆：**
   在 **记忆** 页核查「全文常驻」与「目录常驻」列表。清理残余的 Lore 工具指令或路径树规范，将偏长的参考资料从 `full` 调整为 `index` 或 `none`，确保启动上下文精炼（默认全文常驻预算 7,000 字、目录常驻槽 3,000 字）。
3. **执行一次零模型「结构检查」：**
   打开 **整理** 页点击 **结构检查**。该检查完全确定性、不调用对话模型：会自动将残余且能唯一匹配活跃记忆的旧 Lore URI 改写为 `[[m-xxxxxx]]`，剥离重复标题与旧版 glossary 行，并列出无法自动消解的旧引用与悬空断链供人工处理。
4. **按需补标 `realms` 与 `envs`（多设备 / 工作与个人隔离）：**
   导入后的记忆默认 `realms = []`（视为通用记忆，所有访问密钥均可读取，包括限定场域的密钥）。若准备为工作电脑签发受限密钥（如 `allowed_realms = ['work']`），请在签发前先为纯个人或纯工作记忆标好对应 `realms`。对单机或操作系统专属配置补标 `envs`（如 `mac`、`linux`），避免跨环境启动串场。
5. **可选——用「整理」进一步打磨：**
   若已配置对话模型，可在 **整理** 页运行 **增量整理** 或 **查重与关联**（或在 **记忆** 页勾选一批条目整理），用于补充现行概要（`summary`）、合并重复条目与补全 `[[m-xxxxxx]]` 双链。所有改动均以待确认建议呈现，人工确认后才会写入。

## 第 4 步：切换本机 Agent 客户端

各平台插件与 `@kioku-memory/cli` 维护在 [kioku-plugins](https://github.com/lonelyman0108/kioku-plugins)。在每台终端上按以下顺序切换：

1. **移除冲突的 Lore 客户端插件与钩子：**

   ```bash
   npx @kioku-memory/cli clean --tool lore
   ```

   也可以直接运行 `npx @kioku-memory/cli` 进入交互控制台后按 `x`。`kioku clean` 会按平台清理 Lore 插件、MCP 配置、生命周期钩子、环境变量以及 Lore 托管写入的 `@~/.claude/lore-guidance.md` 导入行，绝不会删除 Lore 服务端数据、`~/.lore/docker` 或 `~/.lore/config.json`。
2. **将各 Coding Agent 接入 Kioku：**

   ```bash
   npx @kioku-memory/cli connect
   ```

   在 Kioku 管理界面的浏览器授权页（`/authorize`）输入确认码批准，按终端设置访问密钥的 `envs`、`allowed_realms`、`focus_realms` 及读写/凭据权限，命令行会自动写入配置并安装插件。
3. **验证切换结果：**

   ```bash
   npx @kioku-memory/cli doctor --all
   ```

   重启各 Agent 并新开会话，确认：
   - 会话启动注入 `<kioku-boot>`，且未同时出现旧 Lore 的启动或召回块；
   - 日常提问能正常返回 `<recall>` 候选，且 `kioku_search` / `kioku_get` 工作正常；
   - 若已拆分托管凭据，`kioku run -e VAR=<slug> -- <command>` 能正确注入且不打印明文。
4. **下线旧 Lore 实例（可选）：**
   所有设备均验证无误后，停掉旧 Lore 容器，并妥善删除本机留存的 Lore 导出 `.json` 文件（尤其是仍包含明文秘密或 `app_settings` API Key 的文件）。

## 常见问题排查

- **上传文件提示超过 32 MiB：** 改用 **从地址拉取**（上限 128 MiB），或先在 Lore 清理废弃/超大节点后再重新导出。
- **从地址拉取报重定向或 `401` / `403`：** 请直接填写最终规范 HTTPS 地址（Kioku 拉取 Lore 时不跟随重定向），并核对 **API Token** 与 Lore 的 `API_TOKEN` 一致。
- **刚导入的记忆在语义召回里搜不到：** 打开顶栏 **后台任务**（或 **设置 › 功能选用**），确认已启用 1024 维嵌入模型且 `embed-backfill` 已完成。向量补齐完成前，`kioku_zh` 中文全文 BM25 召回已可立即生效。
- **限定场域的工作密钥读到了导入的个人记忆：** `realms = []` 的记忆属于通用记忆，对所有密钥可见。为纯个人记忆标上专属场域（如 `personal`）后，限定 `allowed_realms = ['work']` 的密钥即无法读取。
