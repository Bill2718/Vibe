# Vibe 服务端与 DSH 插件部署

同一个 Vibe 服务提供网页、管理 API 和附件。普通浏览器直接访问服务。DSH 插件通过本机宿主转发同一套网页和 API 请求，两种入口的系统档案、需求编号、版本和排期来自同一个 PostgreSQL。

## 选择安装包

在 [GitHub Releases](https://github.com/Bill2718/Vibe/releases) 选择与服务端匹配的版本，按对应校验清单核对下载文件。0.5 候选版插件检查服务协议 5，升级时请先升级共享服务。

- **Vibe-dist** 用于内网 Kubernetes。可以直接下载，也可以[从源码构建](build-dist.md)。按[一键部署手册](one-click.md)验证 SHA256SUMS、配置并安装。
- **Vibe-DSH** 包含服务器、数据库迁移、桌面插件、四个 Skills、依赖锁、测试和文档。部署时进入解压后的项目根目录。
- **Vibe-Plugin** 用于接入现有服务。内含插件、四个 Skills、模板、快照工具、TypeScript 和 YAML 依赖。完整解压到本机固定目录。请保留 node_modules 和所有相邻目录。
- **Vibe-Skills** 仅提供技能、规则和脚本。需要工作台入口和对话回写时安装 Vibe-Plugin 即可。

## 本机独立运行

安装依赖后，在项目根目录执行以下命令。默认服务地址为 `http://127.0.0.1:4671/vibe/`。默认随机生成的首次账号信息保存于 `VIBE_HOME/access.txt`，默认数据目录是 `.local`。

```sh
npm ci
npm run start:web
```

启动后用浏览器访问工作台。使用完毕后执行 `npm stop` 停止。已有独立 PostgreSQL 时，可通过 `VIBE_DATABASE_URL` 指向该数据库。自定义端口时设置 `VIBE_PORT`。这些配置在重启时也要保持一致。

## Kubernetes 部署

1. 获取 Dist。可从 [Releases](https://github.com/Bill2718/Vibe/releases) 直接下载，也可[下载源码自行打包](build-dist.md)。
2. 按[一键部署与升级](one-click.md)校验、配置并运行。需要手动操作时查阅[Dist 手动部署与排障](dist-deployment.md)。

其他环境可参考[联网直接构建 Node 镜像](kubernetes-from-clone.md)或[旧版 K8s 镜像包安装](kubernetes.md)。

## 服务器部署

Compose 内置 PostgreSQL 连接默认使用 `sslmode=disable`，仅适用于允许明文的受控容器网络。网页仍使用 HTTPS。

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

公开入口 `VIBE_PUBLIC_ORIGIN` 必须与浏览器实际访问地址一致。HTTPS 入口使用 Secure、HttpOnly 的同源会话 Cookie。Compose 内的应用只接受一层网关转发，由网关写入客户端地址。自建代理时，只有确认应用端口限可信网关访问、且网关重写转发头后，才设置 `VIBE_TRUST_GATEWAY=1`。Git 凭据配置在使用 DSH 下载代码的用户电脑上。旧版使用绝对路径的绑定须由管理员更新为 HTTP 或 HTTPS 仓库地址。

## 安装 DSH 插件

### 桌面用户

1. 安装或升级插件后，完全退出 DSH，再从图标打开。首次启动会显示「连接 Vibe 工作台」。选择「稍后设置」后可从侧栏「Vibe 工作台」重新进入。
2. 粘贴管理员提供的 HTTP 或 HTTPS 地址，如 `http://vibe.internal:8080/vibe/` 或 `https://vibe.example.com`。HTTP 明文传输登录信息和业务数据，仅限可信内网。HTTPS 证书须受信任。请勿附带账号、密码或查询参数。
3. 点「保存并连接」。插件验证健康接口和工作台页面后才在本机保存地址并打开登录页。以后直接从侧栏进入，无需命令行。
4. 换服务时点工作台旁的「Vibe 服务设置」。验证失败会保留原地址。切换成功后请重新登录并重新进入业务会话，旧会话不能向新服务提交。

### 管理员安装与配置

每位用户在自己的 DSH desktop 配置中安装一次。以下步骤供管理员或安装人员执行。普通用户只需安装带内置 Node.js 24 的 DeepSeek Harness 桌面版和 Vibe 插件。知识库管理员还需本机 Node.js 24 及以上版本和获准处理源码的桌面默认模型。涉及仓库时还需 Git 和个人仓库访问权限。

1. 将 Vibe-Plugin 完整解压到固定目录，保留所有依赖。
2. 在 DSH「插件 → 添加插件」粘贴解压目录下 `plugin` 子目录的绝对路径，点击「安装 → 立即启用」。不要移动或删除解压目录。详见[安装与自检](plugin-install.md)。
3. 打开「Vibe 工作台」并登录。插件自动注册 vibe-requirement、vibe-design、vibe-development、vibe-testing。系统测试从开发记录进入测试会话，回工作台读取报告，预览并采用后人工确认提交。详见[企业知识库与问答](guide/enterprise-knowledge.md)及[交付测试](guide/code-delivery.md)。
4. 验收时使用测试项目，检查浏览器和桌面能看到相同需求。在有需求权限的账号下点「AI 新建需求」，确认新会话带入系统信息，再明确要求提交并到浏览器核对版本。请逐个关联本机目录，验证已有副本不会重复下载。

升级时先按[迁移指南](migrations.md)备份并升级共享服务，再完全退出 DSH，解压新版到新目录并重新链接。保留旧包以便回退。旧地址会自动沿用。重启前的会话需重新从工作台进入。若登录正常但没有 AI 入口，请检查服务和插件版本、用户角色、模型配置及下列管理员覆盖设置。

桌面优先使用管理员指定的 `VIBE_SERVER_URL`（界面只读），其次读取当前 desktop 配置下的 `.vibe/server-url`，已有地址可沿用。未配置时自动引导，避免连到本机演示数据。

桌面 `VIBE_ANALYSIS`（分析和内置技能）与 `VIBE_SESSIONS`（原生对话工具）独立默认开启。共享服务默认启用 `VIBE_ANALYSIS`。管理员可将相应变量设为 `0` 并重启对应进程来关闭。项目角色继续生效，代码副本目录在个人电脑选择。

升级后按[连接说明](guide/enterprise-knowledge.md)配置 WeKnora。新版本的桌面专项回归可运行 `bash scripts/test-testing-electron.sh`。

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

启用 [需求会话](guide/requirement-session.md) 和 [方案会话](guide/design-session.md) 时，用同一版本的仓库链接插件并保留同级 editor 和 server 目录。需要方案代码上下文时，由使用者在本次会话中确认使用代码仓库。桌面从各自的本地副本读取，服务端不需要访问桌面套接字或用户代码。

macOS 验收命令为 `npm run test:design-session`。需已安装 DeepSeek Harness 桌面客户端，且隔离测试配置可调用官方 DeepSeek。脚本会使用真实模型，向其提供合成测试数据。使用独立的数据库、个人仓库和 DSH 配置，退出时清理，截图留在 .local/design-session-screens。

### 开发会话

先备份并升级共享服务，确认已完成迁移 014。重启桌面宿主后按[开发会话](guide/development-session.md)关联各仓库已有副本或下载到空目录。开发会话由桌面调用官方 DeepSeek。自测使用 macOS 的 /usr/bin/sandbox-exec 和 DSH 自带的 Node.js 24。

`npm run test:development-session` 在隔离的 DSH 配置和临时数据库中使用真实模型，创建合成需求、方案和本机 Git 副本。会产生模型用量，测试结束后保留 .local/development-session-screens 下的截图、合成提交补丁和记录。只运行工作区边界测试可执行 `mkdir -p .local && node tests/development-session-guards.mjs`。

## WeKnora 插件（可选）

在使用 Vibe 的 DSH 配置中同时安装 WeKnora 插件，并配置该插件的服务地址及只读凭据。Vibe 服务端无需连接 WeKnora。管理员在 Vibe 中[填写完整库名](guide/enterprise-knowledge.md)。升级前核对[迁移 032 和回滚说明](migrations.md)。
