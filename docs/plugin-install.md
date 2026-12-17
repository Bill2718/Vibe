# Vibe 桌面插件安装

普通用户安装 DeepSeek Harness 桌面版和本插件即可。知识库管理员还需要本机 Node.js 24 或以上版本、获准处理代码的桌面默认模型和 Git。无需另装 npm、pnpm 或 UA。设计、开发、测试人员访问仓库时也需要 Git。维护插件所用的构建工具不需要在用户电脑上安装。

内置建库引擎只使用 PATH 中可加载 UA 的本机 Node.js 24 或以上版本，跳过 DSH 自带的运行时。Windows 可在 CMD 执行 `where node` 及 `node -v`。调整 PATH 后须完全重启 DSH。确认建库时可查看实际使用的 Node.js 来源和版本。

## 在 DSH 里安装

1. 把 ZIP 完整解压到固定目录，保留所有子目录。Windows 建议使用短路径。
2. 打开 DSH 左侧「插件 → 添加插件」，在输入框粘贴解压目录里 **plugin 子目录的完整路径**。例如 Windows 的 `C:\Vibe\plugin` 或 macOS 的 `/Users/你的用户名/Vibe/plugin`。这个目录里应能看到 `package.json`、`host.mjs` 和 `cordis.patch.yml`。
3. 点击「安装」，确认显示 `@vibe/workbench` 后点击「立即启用」。从侧栏打开「Vibe 工作台」并连接服务。

DSH 会链接这个本地目录，安装后请保留整个解压目录。已安装的用户无需重复安装。升级前先在 DSH 卸载旧版，再添加新版目录。管理员首次建库时确认模型获准处理源码。访问服务、Git 远端及模型仍需要相应网络和权限。

## 查看建库进度

在执行建库的电脑上，确认建库后点击工作台右下角「建库进度」。可以查看 Git 传输、模型和工具活动、耗时及发布结果，收起面板不影响后台任务。黄色提示表示未观察到新活动或连接异常，失败时请查看具体步骤和处理建议。

## 建库失败诊断

Windows 建库自动为当前 Git 命令启用长路径支持。升级后重试建库，在执行任务的桌面端查看失败步骤和处理建议，详见安装包内 `docs/graph-worker.md` 的「下载或检出代码失败」。

## 连接服务与配置仓库

首次连接或点击侧栏「Vibe 服务设置」，输入 `http://vibe.internal:8080` 或 `https://vibe.example.com/vibe/`，点击「保存并连接」。不要填写账号、密码或查询参数。管理员通过 VIBE_SERVER_URL 预设地址时也支持这两种协议。HTTP 会明文传输登录信息和业务数据，仅限可信内网。

「系统管理 → 代码仓库」的页面由连接的 Vibe 服务提供。请同步更新服务和插件。可分别添加 HTTP 或 HTTPS 的前端、后端和模块仓库，选择目标仓库后下载或同步。系统知识库联合建库，AI 方案和开发设计按各仓库授权目录联合检索。

## Windows 首次保存地址失败

旧版显示「当前配置不可修改」时，请先更新插件并完全退出 DSH 后重启。若仍提示未识别到桌面会话，请完全退出 DSH，双击解压目录中的 `set-server.cmd`，输入管理员提供的完整服务地址，验证通过后重新启动 DSH。此工具仅创建首次配置，不覆盖已有地址，也不会修改管理员预设的 `VIBE_SERVER_URL`。若提示找不到运行时，请将 `VIBE_DSH_DIR` 指向 DSH 安装目录。

## 备用安装与自检

仅当 DSH 没有本地目录安装入口时使用备用安装器。先启动 DSH 进入工作区，再完全退出。Windows 双击 `install.cmd`，macOS 双击 `install.command`，Linux 运行 `sh install.command`。非默认安装位置可设置 `VIBE_DSH_DIR` 指向应用目录。

运行 `./install.command --check`（Windows PowerShell 使用 `.\install.cmd --check`） 需要本机 Node.js 24 或以上版本，可在临时配置中测试安装、升级、加载 UA 的 WebAssembly 解析器和扫描，不更改日常 DSH 配置。自检不覆盖 DSH 图形界面、账号或模型调用。

通用包包含 Windows x64、Windows ARM64、macOS Intel、macOS Apple 芯片和 Linux x64 的解析器。内置建库使用桌面原生会话，无需独立 DSH CLI。确认前核对默认模型和提供方，企业版请确认使用获准的 AIHub 路由。旧式 Unix 套接字分析服务不适用于 Windows。开发自测和系统测试的内置自动执行依赖 macOS 沙箱，其他平台不执行未隔离的项目代码。需要自动自测并登记开发时请在 macOS 端完成开发会话。系统测试可以在获准环境运行后手工登记结果。
