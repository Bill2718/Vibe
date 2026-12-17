# Vibe 服务端与 DSH 插件部署

同一个 Vibe 服务提供网页、管理 API 和附件。普通浏览器直接访问服务。DSH 插件通过本机宿主转发同一套网页和 API 请求，两种入口的系统档案、需求编号、版本和排期来自同一个 PostgreSQL。

## 选择安装包

0.5 候选版请使用同一批次构建的两个本地包。由维护者在 macOS 或 Linux 构建机运行 `npm ci --include=dev` 和 `npm run package:plugin`，需要 pnpm 10 和 zip。插件打包脚本固定 UA 源提交并按锁文件构建。候选版新连接检查服务协议 5，升级时先升级共享服务。正式发布版从 [GitHub Releases](https://github.com/Bill2718/Vibe/releases/latest) 获取同一版本的文件。下载后在解压前核对 SHA256SUMS.txt 中对应的校验值，macOS 可用下列命令计算已下载文件的摘要。

```sh
shasum -a 256 Vibe-*.zip
```

- **Vibe-DSH** 包含服务器、数据库迁移、桌面插件、四个 Skills、依赖锁、测试和文档。部署时进入解压后的项目根目录。
- **Vibe-Plugin** 用于接入现有服务。内含插件、四个 Skills、模板、快照工具、内置 UA 2.10.6 和 TypeScript 依赖。完整解压到本机固定目录。请保留 node_modules 和所有相邻目录。
- **Vibe-Skills** 仅提供技能、规则和脚本。需要工作台入口和对话回写时安装 Vibe-Plugin 即可。

## 本机独立运行

安装依赖后，在项目根目录执行以下命令。默认服务地址为 `http://127.0.0.1:4671/vibe/`。默认随机生成的首次账号信息保存于 `VIBE_HOME/access.txt`，默认数据目录是 `.local`。

```sh
npm ci
npm run start:web
```

启动后用浏览器访问工作台。使用完毕后执行 `npm stop` 停止。已有独立 PostgreSQL 时，可通过 `VIBE_DATABASE_URL` 指向该数据库。自定义端口时设置 `VIBE_PORT`。这些配置在重启时也要保持一致。

## Kubernetes 部署

内网默认使用 [Dist 一键部署](one-click.md)，编辑 [vibe.env](../deploy/offline/vibe.env.example) 后运行 `./deploy.sh`。也可按[手动部署手册](dist-deployment.md)使用[生产配置示例](../deploy/examples/vibe-dist-prod.example.yaml)。

首次从源码部署请按[从克隆代码到上线的操作手册](kubernetes-from-clone.md)执行，并复制[生产配置示例](../deploy/examples/vibe-prod.example.yaml)。

已有 Harbor、NFS、Ingress 和外部 PostgreSQL 时，使用 [Rancher 与 Helm 部署指南](kubernetes.md) 和 [配置模板](../deploy/helm/vibe/values.yaml)。

## 服务器部署

部署机需要 Docker、Compose、指向服务器的域名和可用的 HTTPS 证书。下例的 Caddy 负责 HTTPS。企业已有 HTTPS 网关时，可用该网关转发至应用端口，并保留外部 Host。数据库及 Node 应用通过容器网络访问。

以下为首次部署示例。将域名替换为真实地址，确保可访问 80 和 443 端口。在项目根目录执行，凭据文件保存在当前用户的项目目录之外。已有环境沿用原凭据、Compose 项目名和卷，跳过生成步骤。

```sh
umask 077
mkdir -p "$HOME/.config/vibe"
envfile="$HOME/.config/vibe/server.env"
( set -C
  printf 'VIBE_PUBLIC_ORIGIN=https://vibe.example.com\nVIBE_DB_PASSWORD=%s\n' "$(openssl rand -hex 24)" > "$envfile"
)
```

可在首次启动前编辑 `server.env`，设置 `VIBE_ADMIN_USERNAME` 和 `VIBE_ADMIN_PASSWORD`。例如以下配置会为 `ops.admin` 生成随机密码。如需指定密码，在单引号内填写 8–128 位非全空白的密码。请勿将凭据文件提交到仓库。

```dotenv
VIBE_ADMIN_USERNAME=ops.admin
VIBE_ADMIN_PASSWORD=''
```

用户名默认 `admin`，支持 2–40 位英文字母、数字、点、下划线和连字符。用户表为空时配置才生效。指定密码时不会把它写入 `access.txt`。本机独立启动可使用同名环境变量。Kubernetes 部署请填写 [Helm 初始管理员配置](kubernetes.md#初始管理员)。

部署和后续升级时执行下列命令。应用启动时自动执行数据库迁移。等待数据库就绪和网关签发证书后，检查健康接口返回 `{"ok":true}`，再通过浏览器打开 `https://你的域名/vibe/`。

```sh
envfile="$HOME/.config/vibe/server.env"
docker compose --env-file "$envfile" -f deploy/compose.yaml up -d --build
docker compose --env-file "$envfile" -f deploy/compose.yaml ps
curl -fsS https://vibe.example.com/vibe/api/health
# 仅自动生成密码时，在受控终端读取初始账号
docker compose --env-file "$envfile" -f deploy/compose.yaml exec app cat /var/lib/vibe/access.txt
```

将账号信息保存在受控位置，首次登录后修改初始密码。后续部署继续使用首次设置的数据库密码。数据库和附件分别位于 Compose 的数据库卷与应用卷。升级前备份这两个卷，并验证旧文档、附件与版本链可读。

公开入口 `VIBE_PUBLIC_ORIGIN` 必须与浏览器实际访问地址一致。HTTPS 入口使用 Secure、HttpOnly 的同源会话 Cookie。Compose 内的应用只接受一层网关转发，由网关写入客户端地址。自建代理时，只有确认应用端口限可信网关访问、且网关重写转发头后，才设置 `VIBE_TRUST_GATEWAY=1`。Git 凭据配置在使用 DSH 下载代码的用户电脑上。旧版使用绝对路径的绑定须由管理员更新为 HTTPS 仓库地址。

## 安装 DSH 插件

### 桌面用户

1. 安装或升级插件后，完全退出 DSH，再从图标打开。首次启动会显示「连接 Vibe 工作台」。选择「稍后设置」后可从侧栏「Vibe 工作台」重新进入。
2. 粘贴管理员提供的 HTTPS 地址，如 `https://vibe.example.com` 或 `https://vibe.example.com/vibe/`。仅本机允许 HTTP。证书须受信任。请勿附带账号、密码或查询参数。
3. 点「保存并连接」。插件验证健康接口和工作台页面后才在本机保存地址并打开登录页。以后直接从侧栏进入，无需命令行。
4. 换服务时点工作台旁的「Vibe 服务设置」。验证失败会保留原地址。切换成功后请重新登录并重新进入业务会话，旧会话不能向新服务提交。

### 管理员安装与配置

每位用户在自己的 DSH desktop 配置中安装一次。以下步骤供管理员或安装人员执行。普通用户只需安装带内置 Node.js 24 的 DeepSeek Harness 桌面版和 Vibe 插件。知识库管理员还需配置 DSH 命令行和模型。涉及仓库时还需 Git 和个人仓库访问权限。

1. 将 Vibe-Plugin 完整解压到固定目录，保留所有依赖。
2. 在 DSH「插件 → 添加插件」粘贴解压目录下 `plugin` 子目录的绝对路径，点击「安装 → 立即启用」。不要移动或删除解压目录。详见[安装与自检](plugin-install.md)。
3. 打开「Vibe 工作台」并登录。插件自动注册 vibe-requirement、vibe-design、vibe-development、vibe-testing。系统测试从开发记录进入测试会话，回工作台读取报告，预览并采用后人工确认提交。详见[建库](graph-worker.md)及[交付测试](guide/code-delivery.md)。
4. 验收时使用测试项目，检查浏览器和桌面能看到相同需求。在有需求权限的账号下点「AI 新建需求」，确认新会话带入系统信息，再明确要求提交并到浏览器核对版本。方案和开发还需分别授权目录，首次进入时插件按已有源码权限准备缺失的个人 Git 副本。

升级时先按[迁移指南](migrations.md)备份并升级共享服务，再完全退出 DSH，解压新版到新目录并重新链接。保留旧包以便回退。旧地址会自动沿用。重启前的会话需重新从工作台进入。若登录正常但没有 AI 入口，请检查服务和插件版本、用户角色、模型配置及下列管理员覆盖设置。

桌面优先使用管理员指定的 `VIBE_SERVER_URL`（界面只读），其次读取当前 desktop 配置下的 `.vibe/server-url`，已有地址可沿用。未配置时自动引导，避免连到本机演示数据。

桌面 `VIBE_ANALYSIS`（分析和内置技能）与 `VIBE_SESSIONS`（原生对话工具）独立默认开启。共享服务默认启用 `VIBE_ANALYSIS`。管理员可将相应变量设为 `0` 并重启对应进程来关闭。项目角色、目录及各阶段授权仍需单独配置。

桌面建库推荐配套 CLI 0.2.2-rc.5。使用已保存在 DSH 的模型密钥时，按[凭据兼容说明](graph-worker.md#macos-桌面与命令行凭据兼容)检查 headless 授权。新版本的桌面专项回归可运行 `bash scripts/test-testing-electron.sh`。

### DSH Web 代理

DSH 0.2 启动 Web 时会给出一次登录地址。请先在本机打开该地址，再进入 Vibe。使用项目启动脚本时可从对应 VIBE_HOME 的 web.log 获取。该地址含登录凭据，请勿转发或附在问题截图中。

以下命令供管理员验证 Web 代理。

```sh
export VIBE_SERVER_URL=https://vibe.example.com
dsh plugin --profile web add link:/绝对路径/Vibe/plugin
dsh --profile web --host 127.0.0.1 --port 4670
```

上述 Web 配置用于验证代理和共享页面。个人 Git 下载入口由桌面客户端提供，浏览器和普通 Web 代理均不在宿主执行 Git。

DSH Web 端口如为自定义值，应同时设置 `VIBE_WEB_PORT`。打开 DSH，点击「Vibe 工作台」，使用同一 Vibe 账户登录。插件通过 DSH 实例已注册的同源地址加载服务器页面，保留宿主打开和返回行为。

使用 `npm run test:entry` 验证双入口。测试会先在隔离数据库启动独立服务，随后加载真实 DSH Web 插件，并在两个入口分别创建系统、确认对方可见。

### 桌面原生会话

启用 [需求会话](guide/requirement-session.md) 和 [方案会话](guide/design-session.md) 时，用同一版本的仓库链接插件并保留同级 editor 和 server 目录。需要方案代码上下文时，由管理员针对绑定仓库授权目录并单独勾选方案设计。桌面从各自的本地副本读取，服务端不需要访问桌面套接字或用户代码。

macOS 验收命令为 `npm run test:design-session`。需已安装 DeepSeek Harness 桌面客户端，且隔离测试配置可调用官方 DeepSeek。脚本会使用真实模型，向其提供合成测试数据。使用独立的数据库、个人仓库和 DSH 配置，退出时清理，截图留在 .local/design-session-screens。

### 开发会话

先备份并升级共享服务，确认已完成迁移 014。重启桌面宿主后按[开发会话](guide/development-session.md)授权目录，首次进入时自动准备个人副本。开发会话由桌面调用官方 DeepSeek。自测使用 macOS 的 /usr/bin/sandbox-exec 和 DSH 自带的 Node.js 24。

`npm run test:development-session` 在隔离的 DSH 配置和临时数据库中使用真实模型，创建合成需求、方案和本机 Git 副本。会产生模型用量，测试结束后保留 .local/development-session-screens 下的截图、合成提交补丁和记录。只运行工作区边界测试可执行 `mkdir -p .local && node tests/development-session-guards.mjs`。

## WeKnora 只读连接（可选）

共享服务启动时可指定环境变量 `VIBE_WEKNORA_FILE`，值为服务端 JSON 文件的绝对路径。缺省时没有可选连接，不需要 WeKnora 即可使用工作台。配置文件放在代码、静态目录和附件目录之外，限运行账号读取（例如 0600），容器以只读文件挂载。不要提交真实密钥。启用变量后重启服务，后续文件内容按请求读取，建议原子替换。

```json
[
  {
    "source": "设备运维制度库",
    "origin": "https://knowledge.example.com",
    "tenant": "10001",
    "kb": "replace-with-knowledge-base-id",
    "systems": [1],
    "shared": true,
    "model": false,
    "key": "<replace-with-scoped-retrieve-key>"
  }
]
```

- 每个条目指定一个目标库，连接名称全局唯一。地址只填 HTTPS 源站，不能包含路径、尾斜杠或查询串。本机开发可使用 HTTP 的 127.0.0.1 加端口。服务拒绝重定向。系统 ID 使用当前 Vibe 数据库的数值 ID，迁移或重建数据库后须重新核对授权清单。
- 在 WeKnora 创建仅限该库、仅具 retrieve 权限的密钥。先确认跨库读取被拒绝，再配置到服务。禁止使用全租户密钥。shared 为运维对全员共享范围的声明，Vibe 无法从成功检索推断密钥的实际权限。含个人受限文档的库不要接入。移除配置后应在源端撤销不再使用的密钥。
- 读取库信息与检索共用 10 秒超时，每个响应最多 1 MiB。核对实例的 /api/v1/knowledge-bases/{id} 和其下 /hybrid-search，要求支持 X-API-Key、返回租户与库 ID、命中片段包含 knowledge_base_id 和 content。连接验证仅发送固定词“知识库连接验证”。远端可能记录该词。
- 服务启动自动执行 009-knowledge.sql，旧系统没有默认绑定。运维替换目标后需重新绑定。凭据轮换且目标不变时可直接重新验证。配置文件损坏时可停用或解绑已有连接。

### 需求知识参考

执行 010-requirement-knowledge.sql 后，已绑定且启用的系统在提交需求时需要知识核对记录。升级前先保存编辑内容，同步更新服务、网页和 DSH 插件。旧客户端不支持核对，已绑定系统会拒绝缺少依据的提交。

连接的 model 默认 false，仅支持人工查阅。只有确认文档允许发送给工作台及 DSH 用户所选模型后才可设为 true。此开关控制 Vibe 的自动检索外发，不限制人工复制。模型授权与系统全员共享声明相互独立。模型及会话可能保留已收到的片段。授权收回后不要继续使用已有片段的旧会话。

需求检索会发送业务关键词，远端可能记录。历史来源回查还需要单库只读密钥支持 GET /api/v1/knowledge/{document} 和 GET /api/v1/chunks/by-id/{chunk}。服务使用进程内 30 分钟检索凭证，重启后需重新检索，多实例部署需保证同一任务落在同一进程。服务端凭证不持久化查询和片段原文，用户提交的处理意见与正文仍随成果保存。

### 方案知识参考

迁移 011 将 requirement_knowledge 更名为 record_knowledge，保留需求历史并支持方案记录。安排服务和插件同步升级，数据库变更后旧进程不可继续使用旧表名。已启用的知识库会同时约束需求、方案和开发设计提交。model 授权也适用于方案模型调用。Git 代码仍保存在个人副本，按方案用途单独授权，详见[方案会话](guide/design-session.md)。

### 开发设计知识参考

沿用迁移 011。同步升级服务、网页与桌面插件。使用 AI 开发设计需要连接允许模型参考、开发角色及 Git 的代码开发目录授权。手工编写可单独使用知识库。详见[开发设计会话](guide/development-session.md#核对开发设计知识参考)。

### 编码与自测知识参考

沿用迁移 011，启用的绑定也约束开发记录。服务、网页和桌面插件同步升级。模型查阅要求 model=true，自动读写还需要独立的 Git 开发授权。原生会话绑定基线 SHA，手工登记绑定实际提交 SHA。长任务超过检索凭证有效期需重新核对，详见[编码与自测](guide/development-session.md#编码与自测的知识核对)。

### 系统测试和复测知识参考

沿用迁移 011。启用绑定时网页、服务端和 vibe-testing 技能须同步升级，旧客户端缺少知识核对信息将无法登记。人工检索不要求模型授权。助手复制需要 model=true 并核对外发范围，操作详见[测试指南](guide/testing.md#核对知识参考)。

## 系统知识图谱

升级到迁移 012 后，按[建库说明](graph-worker.md)在管理员电脑配置 Git、UA 和模型。业务人员使用 DSH 当前模型，服务端只负责任务调度、业务图谱存储和查询。反向代理应允许管理员上传至 `/vibe/api/graph-agent/jobs/:id/upload` 的 JSON 请求，应用上限为 12 MiB。无需开放管理员电脑入站端口。普通业务账号不需要 Git。系统图谱与可选 WeKnora 文档库相互独立。
