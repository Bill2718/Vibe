<h1 align="center"><img src="web/vibe.svg" width="39" alt=""> Vibe</h1>

<p align="center"><strong>把需求版本、设计方案、Git 提交和测试结果放在同一条时间线上。</strong></p>

<p align="center">
  简体中文 · <a href="README.en.md">English</a>
</p>

<p align="center">
  <a href="#桌面插件下载安装">插件下载安装</a> ·
  <a href="#内网离线部署">一键部署</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#跟踪一条需求">功能导览</a> ·
  <a href="docs/README.md">文档</a> ·
  <a href="docs/architecture.md">架构</a> ·
  <a href="CONTRIBUTING.md">参与开发</a>
</p>

Vibe 是可独立部署的研发管理系统。浏览器和 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 插件使用同一套网页、API 和业务数据。打开一条需求，可以查到测试通过的是哪次开发、使用了哪版方案，以及当时约定的交付日期。切换到甘特图，可以对照整个系统的计划和实际进度。

## 桌面插件下载安装

**[直接下载 Vibe 桌面插件 v0.5.0-rc.2（通用版 ZIP，预发布）](https://github.com/Bill2718/Vibe/releases/download/v0.5.0-rc.2/Vibe-Plugin-0.5.0-rc.2-universal.zip)** · [其他版本](https://github.com/Bill2718/Vibe/releases) · [详细安装与升级说明](docs/plugin-install.md)

适用于已部署同版本 Vibe 服务的团队。请先安装 DeepSeek Harness（DSH）桌面版，并向管理员获取服务地址。插件已包含四个 Skills。

1. **完整解压** ZIP 到固定目录。安装后请保留整个解压目录。
2. **添加插件**。打开 DSH 左侧「插件 → 添加插件」，粘贴解压后 `plugin` 子目录的完整路径。选对目录后，应能看到 `package.json`、`host.mjs` 和 `cordis.patch.yml`。
3. **安装并启用**。点击「安装」，确认插件名称为 `@vibe/workbench`，再点「立即启用」。
4. **连接服务**。从侧栏打开「Vibe 工作台」，粘贴管理员提供的 HTTPS 地址，点击「保存并连接」后登录。

## 内网离线部署

### 一键部署

**纯 Bash 部署，无需 Python、pip 或 jq。** 已填好 `vibe.env` 的用户只需下载脚本补丁，替换同目录下的 `deploy.sh`，保留原有配置和应用文件。

**默认使用一键部署包。** 适用于 Linux AMD64、企业 Nginx、Harbor、Rancher / K8s、外部 PostgreSQL 和 NFS。当前版本为预发布版。

| 使用场景 | 下载（任选其一） | 操作 |
| --- | --- | --- |
| 首次部署或升级应用 | **[一键部署完整包（约 67 MiB）](https://github.com/Bill2718/Vibe/releases/download/v0.5.0-rc.2-offline.3/Vibe-dist-nginx-d083a630c30e-1-amd64.zip)** | 已含 Dist、脚本、配置模板和 Helm Chart，解压到新目录。使用企业 Nginx 基础镜像构建 |
| 已有一键部署包和配置 | **[纯 Shell 脚本补丁（约 6 KiB）](https://github.com/Bill2718/Vibe/releases/download/v0.5.0-rc.2-offline.3/Vibe-shell-patch.zip)** | 仅含 `deploy.sh`，解压到旧脚本所在目录，执行 `bash deploy.sh --check` 校验。原来的 `deploy.py` 不再使用 |
| 已有首版 Dist，缺少脚本和配置模板 | **[一键部署补充包（约 12 KiB）](https://github.com/Bill2718/Vibe/releases/download/v0.5.0-rc.2-offline.3/Vibe-one-click-addon.zip)** | 解压到旧包的 Dockerfile 所在目录。保留已有的 `vibe.env`。补充包只增加部署工具，不升级应用 |

1. **准备环境**。管理机需要 Bash、常用系统命令、Docker、kubectl、Helm 3 和 curl。提前准备 Harbor 项目、目标集群访问权限、域名与证书、数据库及可写的 NFS 目录。
2. **只改一个文件**。在解压目录编辑 [vibe.env](deploy/offline/vibe.env.example)，填写 Harbor、Nginx 基础镜像、`VIBE_HOST`、管理员账号密码、数据库、NFS 和集群配置。升级时复用原配置并对照新模板补齐字段。请勿上传填好的文件。
3. **在解压目录运行**以下命令，无需编写 YAML 或手动执行 Helm。

```sh
./deploy.sh
```

脚本自动校验配置、准备命名空间与凭据、构建并推送镜像、安装或升级应用，最后检查 HTTPS 并输出访问地址。只校验配置可运行 `./deploy.sh --check`。若解压后没有执行权限，使用 `bash deploy.sh`。

[一键部署手册](docs/one-click.md) · [配置模板](deploy/offline/vibe.env.example) · [SHA256SUMS](https://github.com/Bill2718/Vibe/releases/download/v0.5.0-rc.2-offline.3/SHA256SUMS) · [版本说明](https://github.com/Bill2718/Vibe/releases/tag/v0.5.0-rc.2-offline.3) · [手动部署与排障](docs/dist-deployment.md) · [维护者发布流程](CONTRIBUTING.md#服务端离线发布)

![设备运维系统甘特图，按需求展开分析、设计、开发和测试四个阶段](docs/acceptance/screens/gantt.png)

<p align="center"><a href="docs/acceptance/screens/gantt-detail.png">查看改期前后</a> · <a href="docs/acceptance/screens/gantt-week.png">按周总览</a> · <a href="docs/acceptance/README.md">更多实测截图</a></p>

## 下载和安装

从 [GitHub Releases](https://github.com/Bill2718/Vibe/releases) 下载与服务端版本匹配的文件。团队只需部署一套共享服务。

| 使用场景 | 下载文件 | 安装说明 |
| --- | --- | --- |
| 服务器部署、二次开发 | Vibe-DSH 完整包 | [部署应用和 PostgreSQL](docs/deployment.md#服务器部署) |
| 员工电脑接入已有服务 | Vibe-Plugin 桌面包，已包含四个 Skills | [下载插件并登录](#桌面插件下载安装) |
| 阅读或复用技能 | Vibe-Skills 精简包 | [技能清单和依赖](plugin/skills/README.md) |

升级时请先备份并更新共享服务，再按[升级说明](docs/plugin-install.md)更新桌面插件。

## 快速开始

**独立 Web** 需要 Node.js 24.12 至 24.x、npm、PostgreSQL 命令行工具和 curl。项目根目录执行以下命令。

```sh
npm ci
npm run start:web
```

打开 [浏览器工作台](http://127.0.0.1:4671/vibe/)，首次账号见 `.local/access.txt`。执行 `npm stop` 停止。从源码上线请看[从 GitHub 克隆到 Rancher 上线](docs/kubernetes-from-clone.md)和[配置示例](deploy/examples/vibe-prod.example.yaml)。

服务器可使用 [Kubernetes / Rancher](docs/kubernetes.md) 或 Docker Compose，详见[服务端与 DSH 插件部署](docs/deployment.md)。升级旧库前先[备份和验证迁移](docs/migrations.md)。

**DSH 联合体验** 另需 pnpm 和 DSH。首次安装请看[环境准备](docs/getting-started.md)。

在项目根目录执行以下命令启动示例。

```sh
npm ci
npm run demo
```

打开 [示例工作台](http://127.0.0.1:4691/vibe/)，用本机 `.local/demo/access.txt` 中的初始账号登录。选择 **设备运维系统 · 示例 → 需求管理 → 甘特图**，点击一条时间条查看计划、实际和偏差。

| 用途 | 启动 | 访问 | 停止 |
| --- | --- | --- | --- |
| 体验两套示例系统 | `npm run demo` | [Web](http://127.0.0.1:4691/vibe/) · [DSH](http://127.0.0.1:4690/?vibe=1) | `npm run demo:stop` |
| 建立自己的系统 | `npm start` | [Web](http://127.0.0.1:4671/vibe/) · [DSH](http://127.0.0.1:4670/?vibe=1) | `npm stop` |

使用 DSH Web 0.2 时，请先在本机按[启动登录说明](docs/deployment.md#dsh-web-代理)完成宿主登录。两个环境分别保存账号、数据库和附件。DSH 使用本机 Git 下载个人副本。空白环境的初始账号在 `.local/access.txt`。停止服务会保留数据。

> [!NOTE]
> [桌面实测](docs/acceptance/desktop-pilot.md) · [0.5 候选版验收](docs/acceptance/first-delivery.md) · [插件内置 UA 建库](docs/graph-worker.md) · [开发交付](docs/guide/code-delivery.md) · [测试会话](docs/guide/testing.md)

> Vibe 0.5 候选版 面向桌面浏览器和 DSH，手动登记无需模型密钥。开发人员登记真实提交，测试人员记录执行结果。

## 跟踪一条需求

初始账号 `admin` 是超级管理员，可创建系统并在所有系统中操作全部阶段。其他成员按系统[分配角色](docs/guide/administration.md)。

示例中的 **EAM-0001** 要求工单列表默认只显示未完成工单。第一轮测试发现刷新后丢失了筛选条件。开发人员提交修复后，第二轮测试通过。点击看板上的「通过」，仍可回看第一次的失败记录。

| 阶段 | 可以做什么 | 实际界面 |
| --- | --- | --- |
| 系统初始化 | 建立系统，分配多角色并配置仓库与分支。成员在 DSH 下载个人副本 | [成员与角色](docs/acceptance/screens/roles.png) |
| 需求分析 | 用 BlockNote 编写需求，粘贴截图，按章节对比版本 | [需求对比](docs/acceptance/screens/compare.png) |
| 方案设计 | 对照选定需求版本维护同号方案，可选用[方案设计助手](docs/guide/design-analysis.md) | [双栏编辑](docs/acceptance/screens/design.png) |
| 代码开发 | [编写或上传开发设计](docs/guide/workflow.md#开发设计与开发记录)，也可用[代码开发助手](docs/guide/development.md)准备技术设计，登记 Git 提交和自测说明 | [登记开发](docs/acceptance/screens/dev-form.png) |
| 系统测试 | 用[系统测试助手](docs/guide/testing.md)设计测试项、执行测试并生成报告，保存每轮报告和结论 | [测试报告](docs/acceptance/screens/report.png) |

**需求变化时**，当前维护人可以直接提交新版本。看板提示哪些下游成果仍基于旧版，已有方案、提交和测试报告保持原样。各阶段人员自行决定何时更新。

## 文档

| 想做的事 | 从这里开始 |
| --- | --- |
| 第一次上手 | [安装与示例](docs/getting-started.md) · [系统、角色与 Git](docs/guide/administration.md) |
| 使用工作台 | [版本与交付](docs/guide/workflow.md) · [富文本和附件](docs/guide/editor.md) · [排期与甘特图](docs/guide/scheduling.md) |
| 阅读或修改代码 | [系统架构](docs/architecture.md) · [管理 API](docs/management.md) · [开发与测试](CONTRIBUTING.md) |
| 维护本机实例 | [配置与故障排查](docs/operations.md) · [数据与安全](SECURITY.md) |

[完整文档目录](docs/README.md) · [测试结果与截图](docs/acceptance/management-0.4.md)

## 桌面 DSH 首次连接

安装插件后，从图标打开 DSH。在「连接 Vibe 工作台」中粘贴管理员提供的 HTTPS 地址，点「保存并连接」，再登录。桌面分析和原生会话默认开启。换地址可点侧栏「Vibe 工作台」旁的「Vibe 服务设置」。详见[部署指南](docs/deployment.md#安装-dsh-插件)。

[在 DSH 中完成开发设计、编码、自测和登记](docs/guide/development-session.md)。

[在 DSH 中用需求和授权代码生成、修订与提交方案](docs/guide/design-session.md)。

[在 DSH 原生会话中新建、编辑、查询与提交需求](docs/guide/requirement-session.md)。

[使用系统业务图谱进行 AI 需求分析](docs/guide/requirement-analysis.md)。手工编辑仍可独立使用。
