# Vibe 服务端与 DSH 插件部署

同一个 Vibe 服务提供网页、管理 API 和附件。普通浏览器直接访问服务。DSH 插件通过本机宿主转发同一套网页和 API 请求，两种入口的系统档案、需求编号、版本和排期来自同一个 PostgreSQL。

## 本机独立运行

安装依赖后，在项目根目录执行以下命令。默认服务地址为 `http://127.0.0.1:4671/vibe/`。首次账号信息保存于 `VIBE_HOME/access.txt`，默认数据目录是 `.local`。

```sh
npm ci
npm run start:web
npm stop
```

启动后用浏览器访问工作台。已有独立 PostgreSQL 时，可通过 `VIBE_DATABASE_URL` 指向该数据库。自定义端口时设置 `VIBE_PORT`。这些配置在重启时也要保持一致。

## 服务器部署

部署机需要 Docker、Compose、指向服务器的域名和可用的 HTTPS 证书。下例的 Caddy 负责 HTTPS。企业已有 HTTPS 网关时，可用该网关转发至应用端口，并保留外部 Host。数据库及 Node 应用通过容器网络访问。

从项目根目录设置以下变量并运行 Compose。数据库密码示例可用 `openssl rand -hex 24` 生成。现有数据库密码含 URI 保留字符时，配置连接字符串前需要正确编码。

```sh
export VIBE_PUBLIC_ORIGIN=https://vibe.example.com
export VIBE_DB_PASSWORD="$(openssl rand -hex 24)"
docker compose -f deploy/compose.yaml up -d --build
docker compose -f deploy/compose.yaml ps
docker compose -f deploy/compose.yaml exec app cat /var/lib/vibe/access.txt
```

将账号信息保存在受控位置，首次登录后修改初始密码。后续部署继续使用首次设置的数据库密码。数据库和附件分别位于 Compose 的数据库卷与应用卷。升级前备份这两个卷，并验证旧文档、附件与版本链可读。

公开入口 `VIBE_PUBLIC_ORIGIN` 必须与浏览器实际访问地址一致。HTTPS 入口使用 Secure、HttpOnly 的同源会话 Cookie。Compose 内的应用只接受一层网关转发，由网关写入客户端地址。自建代理时，只有确认应用端口限可信网关访问、且网关重写转发头后，才设置 `VIBE_TRUST_GATEWAY=1`。Git 凭据配置在使用 DSH 下载代码的用户电脑上。旧版使用绝对路径的绑定须由管理员更新为 HTTPS 仓库地址。

## 安装 DSH 插件

在插件所在机器安装 `plugin/`。以下命令以本地源码路径为例。

```sh
export VIBE_SERVER_URL=https://vibe.example.com
dsh plugin --profile web add link:/绝对路径/Vibe/plugin
dsh --profile web --host 127.0.0.1 --port 4670
```

上述 Web 配置用于验证代理和共享页面。个人 Git 下载入口由桌面客户端提供，浏览器和普通 Web 代理均不在宿主执行 Git。

DSH Web 端口如为自定义值，应同时设置 `VIBE_WEB_PORT`。打开 DSH，点击「Vibe 工作台」，使用同一 Vibe 账户登录。插件通过 DSH 实例已注册的同源地址加载服务器页面，保留宿主打开和返回行为。

将插件安装到桌面客户端时，在本机运行 `dsh plugin --profile desktop add link:/绝对路径/Vibe/plugin`，将路径替换为实际目录。DSH 桌面配置使用同一个 `VIBE_SERVER_URL`。图形界面启动时也可在 `~/.dsh/profiles/desktop/.vibe/server-url` 写入一行服务器源地址，然后重启 DSH。服务器证书需要加入运行 DSH 的系统信任链。

使用 `npm run test:entry` 验证双入口。测试会先在隔离数据库启动独立服务，随后加载真实 DSH Web 插件，并在两个入口分别创建系统、确认对方可见。
