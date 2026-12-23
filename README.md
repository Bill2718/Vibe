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

Web 和桌面插件按相同角色权限显示需求、方案、开发和测试入口。Web 可手工办理业务和配置企业知识库。使用 DSH 原生会话或本机 Git 时，按页面提示在桌面插件中打开同一系统继续。

## 桌面插件下载安装

**[下载桌面插件 28.9 ZIP](https://github.com/Bill2718/Vibe/releases/download/v0.5.0-rc.2-plugin.28.9/Vibe-Plugin-0.5.0-rc.2.enterprise.28.9-universal.zip)** · [插件 SHA-256](https://github.com/Bill2718/Vibe/releases/download/v0.5.0-rc.2-plugin.28.9/Vibe-Plugin-0.5.0-rc.2.enterprise.28.9-universal.zip.sha256) · [详细安装与升级说明](docs/plugin-install.md)

28.9 支持在同一台电脑上恢复业务会话和已保存的草稿。升级插件无需改动服务端。登录和受管运行仍受服务端有效期限制。

适用于已部署 [v0.5.0-rc.2-offline.16](https://github.com/Bill2718/Vibe/releases/tag/v0.5.0-rc.2-offline.16) 服务的团队。请先安装 DeepSeek Harness（DSH）桌面版，并向管理员获取服务地址。插件已包含五个技能入口。GIE Harness 和原版 DSH 使用同一个 ZIP，无需修改快捷方式起始位置。

1. 启动一次 DSH，再完全退出。将新版插件解压到独立目录，保留整个目录。
2. Windows 双击 `install.cmd`，macOS 双击 `install.command`，Linux 执行 `sh install.command`。手动添加方式见[插件安装指南](docs/plugin-install.md)。
3. 重新打开 DSH，进入「Vibe 工作台」，填写管理员提供的服务地址，点击「保存并连接」后登录。

**offline.16 默认技能**　新安装使用优化后的需求、方案、详细设计、开发和测试五个默认技能。桌面插件同步更新内置规则。[下载五阶段合集](https://github.com/Bill2718/Vibe/releases/download/v0.5.0-rc.2-offline.16/Vibe-Skills.zip) · [分阶段 ZIP](https://github.com/Bill2718/Vibe/releases/tag/v0.5.0-rc.2-offline.16)

**从 offline.15 升级**　无新增数据库迁移。先备份数据库、附件和配置，再升级服务端和插件并重开会话。已有平台选择、系统专属版本和试点开关保留。要更新受管默认版，在「Skills 管理 → 平台默认」先下载旧版，再按阶段上传对应的单个 ZIP。需要回退时恢复旧包与原技能选择。

**从 offline.14 升级**　先保存工作并停写，备份 PostgreSQL、附件和私有配置，保留旧版安装包。把原 `vibe.env` 复制到新目录并核对模板。服务端首次启动自动执行[迁移 032](docs/migrations.md)。更新插件后重开会话，重新确认原知识库绑定，核对登录、历史成果和附件。如需回滚，停写后配套恢复旧版程序、数据库、附件和配置。

**多 Skill 试点**　[配置单项文件、阶段顺序和必选项](docs/guide/skills.md)。本版支持 `VIBE_COMPOSITIONS=1` 或 Helm `skillPilots.compositions=true`，默认关闭，需同时开启相应受管阶段。请配套使用本版插件和服务端。

**五阶段 Skills**　在「Skills 管理」按阶段查看、下载或上传。需求、方案、详细设计、开发和测试的受管试点默认关闭。Compose 中分别用 `VIBE_REQUIREMENT_PILOT=1` 和 `VIBE_STAGE_PILOT=1` 启用需求和后续阶段。Helm 对应 `skillPilots.requirement`、`skillPilots.stages`。启用前核对[系统配置和 AI 权限](docs/guide/skills.md)。

使用[企业知识库](docs/guide/enterprise-knowledge.md)时，在同一 DSH 配置中启用 WeKnora 和 Vibe 插件。在「系统管理 → 企业知识库」仅填写库名。升级前阅读[迁移 032](docs/migrations.md)，该迁移会删除原连接凭据并停止绑定知识库的未完成受管运行。

每个系统可绑定多个 HTTP 或 HTTPS 仓库。成员为每个仓库选择本机目录，已有副本直接关联，空目录才下载。详情见[代码仓库配置](docs/git-operations.md)。HTTP 仅限可信内网。

## Windows 一键打包服务端和插件

**[下载 Windows 打包工具 ZIP（67 MB）](https://github.com/Bill2718/Vibe/releases/download/v0.5.0-rc.2-offline.14/Vibe-Windows-Toolkit-v0.5.0-rc.2-offline.14.zip)** · [工具 SHA-256](https://github.com/Bill2718/Vibe/releases/download/v0.5.0-rc.2-offline.14/Vibe-Windows-Toolkit-v0.5.0-rc.2-offline.14.zip.sha256) · [配套 offline.14 源码](https://github.com/Bill2718/Vibe/archive/refs/tags/v0.5.0-rc.2-offline.14.zip)

适用于 Windows 10/11 x64。安装 Node.js 24.12 至 24.x（含 npm 11），确认系统有 `tar.exe`、可访问 npm 源并预留至少 1 GB 空间。开发电脑无需 Docker、Jenkins、Helm 或 WSL。

1. **首次安装**　已有 offline.14 源码的团队只需下载工具和校验文件。用 PowerShell 的 `Get-FileHash` 核对 ZIP 摘要后，解压到源码目录之外。双击 `setup.cmd`，将包含 `package.json` 的源码根目录拖入窗口并回车。工具已附带 Linux AMD64 基础包。
2. **日常打包**　保存代码，双击源码根目录的 `build.cmd`，按回车同时生成服务端和 DSH 插件。输入 2、3、4 可分别打包服务端、插件、Skills，输入 5 检查环境。
3. **交付**　将自动打开的 `output/releases/<构建编号>/` 中的两个 ZIP、`release.json` 和 `SHA256SUMS` 一起交付。服务端按下方 Linux 流程部署。

新增普通 npm 依赖时同步更新锁文件。涉及原生模块、部署模板或运行库的改动需要另行验证。[兼容范围、迁移与排障](docs/windows-dist.md) · [维护方制作工具包](docs/build-dist.md#windows-toolkit)

历史 [offline.11 工具](https://github.com/Bill2718/Vibe/releases/download/v0.5.0-rc.2-offline.11/Vibe-Windows-Dist-Toolkit.zip) 仅兼容 offline.12 源码。

## 内网离线部署

面向 Linux AMD64 的 Kubernetes / Rancher。准备好 Harbor、企业 Nginx 基础镜像、外置 PostgreSQL、NFS 和 HTTPS Ingress。当前为预发布版。

| 选择 | 获取部署包 |
| --- | --- |
| **直接部署 Dist** | [下载服务端离线包 ZIP（Linux AMD64）](https://github.com/Bill2718/Vibe/releases/download/v0.5.0-rc.2-offline.16/Vibe-dist-v0.5.0-rc.2-offline.16-dist-amd64.zip) · [SHA256SUMS](https://github.com/Bill2718/Vibe/releases/download/v0.5.0-rc.2-offline.16/SHA256SUMS) |
| **下载源码，自行打包** | [下载同版源码 ZIP](https://github.com/Bill2718/Vibe/archive/refs/tags/v0.5.0-rc.2-offline.16.zip) 或选择指定版本。在联网构建机解压后进入源码根目录，执行 `bash scripts/package-offline.sh`，取 `output/releases/<标签>/` 中的 ZIP 和校验文件。详见[源码打包](docs/build-dist.md) |

**两种方式共用以下步骤。** 将 ZIP 和校验文件带到内网，按[部署手册](docs/one-click.md)校验并解压到新目录。编辑包内的 [vibe.env](deploy/offline/vibe.env.example)，确认目标集群后在解压目录执行。

```bash
bash deploy.sh --check
bash deploy.sh
```

数据库连接默认使用 `sslmode=disable`，仅适用于允许明文的受控内网。要求 TLS 时使用 `sslmode=verify-full`。已有配置和外部 Secret 需单独核对。

第一条只做离线检查。第二条按需封装镜像并推送 Harbor，通过 Helm 安装或升级，最后验证 HTTPS。升级前备份数据库、附件和私有配置，将原 `vibe.env` 复制到新目录并对照模板检查。

[手动部署与排障](docs/dist-deployment.md) · [其他部署方式](docs/README.md#部署和升级) · [发布与旧版补丁](CONTRIBUTING.md#服务端离线发布)

![设备运维系统甘特图，按需求展开分析、设计、开发和测试四个阶段](docs/acceptance/screens/gantt.png)

<p align="center"><a href="docs/acceptance/screens/gantt-detail.png">查看改期前后</a> · <a href="docs/acceptance/screens/gantt-week.png">按周总览</a> · <a href="docs/acceptance/README.md">更多实测截图</a></p>

## 下载和安装

精简版 [v0.5.0-rc.2-offline.16](https://github.com/Bill2718/Vibe/releases/tag/v0.5.0-rc.2-offline.16) 包含配套的服务端和桌面插件。团队只需部署一套共享服务。

| 使用场景 | 下载文件 | 安装说明 |
| --- | --- | --- |
| 内网 Kubernetes 服务 | [服务端离线包](https://github.com/Bill2718/Vibe/releases/download/v0.5.0-rc.2-offline.16/Vibe-dist-v0.5.0-rc.2-offline.16-dist-amd64.zip) | [内网离线部署](#内网离线部署) |
| Docker Compose、二次开发 | [同版源码 ZIP](https://github.com/Bill2718/Vibe/archive/refs/tags/v0.5.0-rc.2-offline.16.zip) | [部署应用和 PostgreSQL](docs/deployment.md#服务器部署) |
| 员工电脑接入已有服务 | [桌面插件 28.9](https://github.com/Bill2718/Vibe/releases/download/v0.5.0-rc.2-plugin.28.9/Vibe-Plugin-0.5.0-rc.2.enterprise.28.9-universal.zip)，已包含五个技能入口 | [下载插件并登录](#桌面插件下载安装) |
| 阅读或复用技能 | [源码](skills/) | [查看、下载与上传](docs/guide/skills.md) |

升级时请先备份并更新共享服务，再按[升级说明](docs/plugin-install.md)更新桌面插件。

## 快速开始

**独立 Web** 需要 Node.js 24.12 至 24.x、npm、PostgreSQL 命令行工具和 curl。项目根目录执行以下命令。

```sh
npm ci
npm run start:web
```

打开 [浏览器工作台](http://127.0.0.1:4671/vibe/)，首次账号见 `.local/access.txt`。执行 `npm stop` 停止。正式部署见[部署和升级](docs/README.md#部署和升级)。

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
> [桌面实测](docs/acceptance/desktop-pilot.md) · [0.5 候选版验收](docs/acceptance/first-delivery.md) · [企业知识库与问答](docs/guide/enterprise-knowledge.md) · [开发交付](docs/guide/code-delivery.md) · [测试会话](docs/guide/testing.md)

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

安装插件后，从图标打开 DSH。在「连接 Vibe 工作台」中粘贴管理员提供的 HTTP 或 HTTPS 地址，点「保存并连接」，再登录。桌面分析和原生会话默认开启。换地址可点侧栏「Vibe 工作台」旁的「Vibe 服务设置」。详见[部署指南](docs/deployment.md#安装-dsh-插件)。

[在 DSH 中完成开发设计、编码、自测和登记](docs/guide/development-session.md)。

[在 DSH 中用需求和授权代码生成、修订与提交方案](docs/guide/design-session.md)。

[在 DSH 原生会话中新建、编辑、查询与提交需求](docs/guide/requirement-session.md)。

[使用企业知识库进行 AI 需求分析](docs/guide/requirement-analysis.md)。手工编辑仍可独立使用。
