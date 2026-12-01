> 归档于 2026-11-15：阶段 1–4 全部完成（#142–#150），v0.1.0 与 v0.2.0 已发布并用正式镜像从零部署验证。

# 发布镜像、系统信息与数据库初始化 计划（Kioku）

> 一个主题一份计划，覆盖从决策到收尾的全过程，持续勾选。
> 状态：已完成 2026-11-12　　开始：2026-11-12　　负责人：agent（实施），维护者（审 workflow、配 secrets、打 tag）

## 状态总览

更新于 2026-11-12：阶段 1–4 全部完成（#142–#148、#150），v0.1.0 已发布，GHCR 与 Docker Hub 双架构镜像可匿名拉取，按部署文档用发布的镜像从零部署验证通过（顺带修掉 `edge` 与 `ci` 并行 #148、空库显示「已有 Kioku 的数据」#150，并随 v0.2.0 发布）。

| 阶段 | 进度 | 状态 | 结束标志 |
|---|---|---|---|
| 1 · 系统信息 | 6/6 | 已完成 | 实例设置有「系统信息」小节，版本在构建时写进产物，`KIOKU_VERSION` 不再是配置项 |
| 2 · 镜像发布 | 6/6 | 已完成 | 打 tag 推 GHCR 与 Docker Hub 双架构镜像，main 合并推 edge，有拉镜像的 compose |
| 3 · 数据库初始化 | 7/7 | 已完成 | 不设 `DATABASE_URL` 也能启动，在初始化页填库并当场接上 |
| 4 · 收尾 | 3/3 | 已完成 | 维护者打 v0.1.0，镜像可拉取，文档与实际一致 |

## 决策摘要

| # | 决策 | 采纳 | 可推翻条件 |
|---|---|---|---|
| 1 | 镜像仓库 | GHCR 与 Docker Hub 都推，名字 `lonelyman0108/kioku`、`lonelyman0108/kioku-postgres` | — |
| 2 | 镜像标签 | 正式版 `X.Y.Z`、`X.Y`、`latest`；预发布只打 `X.Y.Z`；main 每次合并推 `edge`（单独的 workflow） | — |
| 3 | 架构 | amd64 与 arm64 | arm64 构建过慢时再议 |
| 4 | compose | 新增拉镜像的 `compose.yaml`，现有的改名为从源码构建的版本 | — |
| 5 | 首个版本 | v0.1.0，tag 由维护者打 | — |
| 6 | 版本信息 | 版本、提交、构建时间在构建时写进产物；本地取自 git，镜像取自构建参数；去掉 `KIOKU_VERSION` 配置项 | — |
| 7 | 系统信息 | 「设置 › 实例 › 系统信息」只给实例管理员，分构建、运行环境、数据库、配置与后台任务四组；账号菜单底部给所有成员显示版本号；有「复制诊断信息」 | — |
| 8 | 检查新版本 | 开关，默认关闭；只比正式版；发现新版本时在系统信息与概览的系统提醒里提示，只给实例管理员 | — |
| 9 | 数据库选填 | 没有 `DATABASE_URL` 时初始化页先填数据库；可填超级用户代建应用角色、库与扩展，超级用户密码不保存 | — |
| 10 | 初始化码 | 启动日志打印一次性初始化码，填数据库与建第一个管理员都要输入；设了 `KIOKU_SETUP_CODE` 时用它 | — |
| 11 | 设了环境变量 | 初始化页始终显示一次回填的值与检查结果，确认后再建账号；环境变量优先，界面上不能改 | — |
| 12 | 保存与生效 | 写进数据目录（`KIOKU_DATA_DIR`，镜像里默认 `/data`）的 `kioku.json`，权限 600；保存后当场接上，不重启；初始化之后界面上不能改 | — |
| 13 | 主密钥 | 仍由环境变量给，初始化页不生成，没配时提醒一句 | — |

## 需要你手动做的事

### U01　配置 Docker Hub 的 secrets

- **在哪**：GitHub 仓库 Settings › Secrets and variables › Actions
- **操作**：新建 `DOCKERHUB_USERNAME`（lonelyman0108）与 `DOCKERHUB_TOKEN`（Docker Hub 的访问令牌，权限 Read & Write）
- **验证**：镜像发布的 workflow 登录 Docker Hub 一步通过
- **回滚**：删掉这两个 secrets
- **告诉 agent**：「Docker Hub 的 secrets 配好了」

### U02　审阅并合并镜像发布的 PR

- **在哪**：镜像发布的 PR（改了 workflow，只开不合）
- **操作**：审阅后合并
- **告诉 agent**：「镜像发布的 PR 合了」

### U03　打 v0.1.0

- **在哪**：本地仓库
- **操作**：合并发布 PR（`🔖 release: v0.1.0`，CHANGELOG 定稿）后 `git tag v0.1.0 && git push origin v0.1.0`
- **验证**：Release 页出现，GHCR 与 Docker Hub 能拉到 `0.1.0` 与 `latest`，系统信息页显示 v0.1.0 与提交
- **告诉 agent**：「v0.1.0 打了」

### U04　镜像包设为公开

- **在哪**：GitHub 个人主页 › Packages › kioku、kioku-postgres › Package settings
- **操作**：第一次推送后把可见性改成 Public（GHCR 新包默认私有）
- **验证**：未登录时 `docker pull ghcr.io/lonelyman0108/kioku:0.1.0` 成功

## 分阶段任务

### 阶段 1 · 系统信息

- [x] 构建时写入版本、提交、构建时间（本地取 git，镜像取构建参数），去掉 `KIOKU_VERSION` 配置项
- [x] 系统信息接口（只给实例管理员）：构建、运行环境、数据库、配置与后台任务
- [x] 「设置 › 实例 › 系统信息」小节与「复制诊断信息」
- [x] 账号菜单底部的版本号
- [x] 检查新版本的开关（默认关闭，每天最多一次），系统信息与概览的系统提醒
- [x] 测试与文档

阶段 1 的接口与约定（给阶段 2、3）：

- 镜像构建参数 `KIOKU_VERSION`、`KIOKU_COMMIT`（完整 sha）、`KIOKU_BUILD_TIME`（ISO 时间）在 Dockerfile 的构建阶段声明，打包时写进产物；都没传时版本是 `dev`。最后一段不再设 `ENV KIOKU_VERSION`，运行时设它也不生效。
- 系统信息接口 `GET /v1/instance/system`，检查新版本的开关 `PUT /v1/instance/update-check`（返回整份系统信息），都只给实例管理员，不进 Python SDK。
- 服务端的 build 脚本改成 `tsdown --config-loader tsx`（构建信息引用 contracts 的源码），镜像构建阶段照旧装 devDependencies，不受影响。
- 系统信息从 `Deps` 取配置（`cookieSecure`、`trustedProxies`、`webDir`、`masterKey`、`jobs`），库名与主机从连接池的设置取，没有动 `config.ts` 与 `index.ts`。

### 阶段 2 · 镜像发布

- [x] 发布流程：门禁之后构建并推送两个镜像（双架构、双仓库、按版本打标签），传入版本构建参数
- [x] main 合并后推 edge 的 workflow
- [x] 拉镜像的 `compose.yaml` 与 `.env.example`；源码构建的 compose 改名
- [x] 部署文档：用镜像安装、升级、指定版本
- [x] CONTRIBUTING 的发布一节补上镜像
- [x] README 快速开始改成拉镜像

### 阶段 3 · 数据库初始化

- [x] 配置分两段：没有可用数据库时只提供初始化接口，其余返回 503
- [x] 数据目录的 `kioku.json`（权限 600）与读取顺序：环境变量优先
- [x] 初始化码：启动日志打印，`KIOKU_SETUP_CODE` 可指定
- [x] 连接检查：连通、角色不是超级用户且无 BYPASSRLS、扩展、库是否为空或旧结构
- [x] 超级用户代建应用角色、库与扩展，超级用户密码不保存
- [x] 保存后当场接上：迁移、主密钥核对、后台任务，再进入建管理员
- [x] 初始化页界面；备份、恢复、导入命令行读配置文件；文档与测试

### 阶段 4 · 收尾

- [x] U01 Docker Hub 的 secrets、U02 镜像发布的 PR、U04 包设为公开（edge 已能匿名拉取）
- [x] U03 打 v0.1.0（#147，tag `eefd366`）
- [x] 用发布的镜像按文档从零部署一遍
- [x] 计划归档

## 验证记录

| 日期 | 项 | 命令或方法 | 结果 |
|---|---|---|---|
| 2026-11-12 | 阶段 1 · 构建信息 | `pnpm build` 后看 `dist/` 里写进的版本；带 `KIOKU_VERSION=0.1.0 KIOKU_COMMIT=…` 再打一次 | 本地是 git describe 的结果与完整 sha，带参数时是参数的值；产物里不再有读 git 的代码 |
| 2026-11-12 | 阶段 1 · 门禁 | `scripts/check.sh`（集成测试用独立的库） | 通过 |
| 2026-11-12 | 阶段 1 · 审查意见 10 条 | 改完后 `scripts/check.sh`；`system.int.test.ts` 覆盖后台检查、关了再开、失败一小时重试、没完成按失败显示、超时与连不上、预发布不抹掉已知的正式版 | 见 PR 的「验证」节 |
| 2026-11-12 | 阶段 3 · 门禁与两轮审查 | `scripts/check.sh`（含超级用户连接）；两轮审查共 19 条全部修完 | 通过 |
| 2026-11-12 | 阶段 3 · 真实容器 | 本地构建镜像，不设 `DATABASE_URL`、挂命名卷到 `/data`：日志出初始化码 → 检查 → 接入 → 建管理员 → 删容器后用同一个卷重建 | `/data/kioku.json` 权限 600、属 node；重建后直接进入正常服务，不再打印初始化码 |
| 2026-11-12 | 阶段 2 · 第一次 edge | 合并 #142 后的 edge 运行 | 失败：服务端镜像的合并清单取到了 kioku-postgres 的摘要（模式 `digests-kioku-*`）；#145 改成 `digests-<镜像>--*` |
| 2026-11-12 | 阶段 2 · edge | 合并 #145 后的 edge 运行；匿名请求两个仓库的 `edge` 清单 | 成功；GHCR 与 Docker Hub 的 kioku、kioku-postgres 都能匿名拉取，含 amd64 与 arm64 |
| 2026-11-12 | 阶段 4 · 发布 v0.1.0 与从零部署 | 合并 #147 后打 `v0.1.0`；新建空目录按 `docs/deploy.md` 下载 `compose.yaml` 与 `.env.example`、生成密码与主密钥、`docker compose up -d`，取启动日志里的初始化码在浏览器走完初始化并查看系统信息 | Release 页与 GHCR、Docker Hub 的 `0.1.0`、`0.1`、`latest` 双架构清单就绪；系统信息显示版本 `0.1.0`、提交 `eefd366`、容器运行环境。顺带发现并修掉三处：`edge` 改为等 `main` 的 CI 通过后再跑（#148）、构建关掉 `provenance` 与 `sbom` 去掉包页面的 `unknown/unknown`（#149）、只跑过迁移的空库在初始化页显示「空的 Kioku 库」（#150），均随 v0.2.0（#152）发布 |
