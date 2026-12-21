# Vibe 桌面插件安装

> offline.14 需配套 enterprise.10 插件和迁移 031，升级将停止未完成的受管详细设计与代码开发运行。请先阅读[升级与回滚说明](migrations.md)。

普通用户安装 DSH 桌面版和本插件即可。管理员在「系统管理 → 企业知识库」连接 WeKnora。问答和需求无需 Git。访问代码时仍需 Git 和仓库授权。

请同时升级服务端，将插件解压到新目录。既有企业知识库绑定保留。参阅[企业知识库与问答](guide/enterprise-knowledge.md)。

工作台顶部的「← 返回 DSH」可回到原生会话，保留 DSH 窗口。macOS 左上角和 Windows 右上角的窗口按钮仍由系统管理。

## 桌面启动与内外网连接

GIE Harness 和原版 DeepSeek Harness 使用同一个插件包。无需更改快捷方式的起始位置、配置固定端口或新增系统环境变量。升级后完全退出宿主（包括托盘进程），再从桌面、开始菜单或应用程序启动。服务地址保存在当前桌面配置目录的 `.vibe/server-url` 中。切换网络不会自动更换服务端，请在「Vibe 服务设置」中核对地址。

插件在加载时识别 Electron 工具进程或原版桌面宿主入口。工具进程通过宿主的 `desktopRuntime` 和 `profileContext.dir` 确认桌面配置，旧版本仍可通过桌面工作目录识别。若提示无法确认桌面运行环境，请记录宿主版本和报错，避免将应用安装目录作为配置目录。独立 Web 模式继续使用配置的 Web 端口。

## 在 DSH 里安装

1. 把 ZIP 完整解压到固定目录，保留所有子目录。Windows 建议使用短路径。
2. 打开 DSH 左侧「插件 → 添加插件」，在输入框粘贴解压目录里 **plugin 子目录的完整路径**。例如 Windows 的 `C:\Vibe\plugin` 或 macOS 的 `/Users/你的用户名/Vibe/plugin`。这个目录里应能看到 `package.json`、`host.mjs` 和 `cordis.patch.yml`。
3. 点击「安装」，确认显示 `@vibe/workbench` 后点击「立即启用」。从侧栏打开「Vibe 工作台」并连接服务。

DSH 会链接这个本地目录，安装后请保留整个解压目录。已安装的用户无需重复安装。升级前先在 DSH 卸载旧版，再添加新版目录。访问服务、Git 远端及模型仍需要相应网络和权限。

## 连接服务与配置仓库

首次连接或点击侧栏「Vibe 服务设置」，输入 `http://vibe.internal:8080` 或 `https://vibe.example.com/vibe/`，点击「保存并连接」。不要填写账号、密码或查询参数。管理员通过 VIBE_SERVER_URL 预设地址时也支持这两种协议。HTTP 会明文传输登录信息和业务数据，仅限可信内网。

「系统管理 → 代码仓库」的页面由连接的 Vibe 服务提供。请同步更新服务和插件。可分别添加 HTTP 或 HTTPS 的前端、后端和模块仓库，分别选择本机目录后关联已有代码或下载到空目录。详见[个人副本](git-operations.md)。

## Windows 首次保存地址失败

旧版显示「当前配置不可修改」时，请先更新插件并完全退出 DSH 后重启。若仍提示未识别到桌面会话，请完全退出 DSH，双击解压目录中的 `set-server.cmd`，输入管理员提供的完整服务地址，验证通过后重新启动 DSH。此工具仅创建首次配置，不覆盖已有地址，也不会修改管理员预设的 `VIBE_SERVER_URL`。若提示找不到运行时，请将 `VIBE_DSH_DIR` 指向 DSH 安装目录。

## 备用安装与自检

仅当 DSH 没有本地目录安装入口时使用备用安装器。先启动 DSH 进入工作区，再完全退出。Windows 双击 `install.cmd`，macOS 双击 `install.command`，Linux 运行 `sh install.command`。非默认安装位置可设置 `VIBE_DSH_DIR` 指向应用目录。

运行 `./install.command --check`（Windows PowerShell 使用 `.\install.cmd --check`） 需要本机 Node.js 24 或以上版本，可在临时配置中测试安装、升级、校验插件文件完整性，不更改日常 DSH 配置。自检不覆盖 DSH 图形界面、账号或模型调用。

开发自测和系统测试的内置自动执行依赖 macOS 沙箱。其他平台可在获准环境运行后手工登记结果。

### 多 Skill 试点

使用本版配套服务端和插件时，服务端可设置 `VIBE_COMPOSITIONS=1`，并开启相应的受管阶段。工作台在「Skills 管理」提供文件和阶段组合配置。配置后请新建会话。旧插件收到升级提示时，请先更新插件再进入。专业方法从 Vibe 按需读取，无需将第三方包安装到 DSH 全局目录。失败时由本人在原登录会话的「Skill 执行记录」确认是否跳过。
