# 从源码生成 Dist

已有 `Vibe-dist-…-amd64.zip` 和同版 `SHA256SUMS` 时，直接进入[部署手册](one-click.md)。本页适用于需要审查、修改或自行构建源码的团队。

Windows 开发人员可使用[无 Docker 的本机打包方式](windows-dist.md)，使用 offline.14 基础包，支持成套生成服务端和 DSH 插件。

## 1. 获取源码

在 [Vibe 仓库](https://github.com/Bill2718/Vibe) 选择包含本流程的版本，从 Code → Download ZIP 下载并完整解压，也可使用 Git 检出。同一版本请记录提交号或源码 ZIP 摘要。进入含 `package.json`、`deploy/`、`scripts/` 的根目录，保留隐藏文件。旧版脚本如强制调用 Git，请换用包含新版脚本的完整源码。

## 2. 联网打包

构建机需要 Bash、Docker Buildx（能构建和运行 linux/amd64）、Helm 3、zip、sha256sum 或 shasum。启动 Docker，确保能访问 Node 基础镜像、Debian 和 npm 源。无需本机安装 Node、npm 或 Git。应用依赖和编辑器在 Docker 中根据锁文件构建。使用干净源码，避免把本机配置放入源码树。

```bash
bash scripts/package-offline.sh
```

默认在 `output/releases/<镜像标签>/` 输出一个 Dist ZIP 和一份外层 SHA256SUMS。镜像标签包含 Git 短提交号或 src、UTC 构建时间。要指定版本和输出目录，可改用下列命令，目录须为空或不存在，每次发布使用新标签。

```bash
VIBE_OFFLINE_TAG=team-0.5-001 VIBE_OFFLINE_OUT=output/team-0.5-001 bash scripts/package-offline.sh
```

## 3. 转入内网

仅将本次输出的 ZIP 和 SHA256SUMS 一起带入内网，按[校验、配置和部署](one-click.md)执行。构建脚本只在本机生成文件和构建镜像，不登录 Harbor 或访问集群。成品镜像、旧版补丁和发布验收见[维护者说明](../CONTRIBUTING.md#服务端离线发布)。

## Windows Toolkit

维护方在包含新版工具源码的工作区执行以下命令。先取得与 `scripts/windows-pack/base.json` 对应的官方 Dist ZIP，核对发布方的 SHA-256。首次安装项目依赖后即可生成供已有源码团队使用的工具包。

```bash
npm ci --ignore-scripts
node tests/windows-pack.mjs
node scripts/package-windows-toolkit.mjs /path/to/Vibe-dist-v0.5.0-rc.2-offline.14-dist-amd64.zip
```

将 `output/Vibe-Windows-Toolkit-<基线>/` 下的 ZIP 和 .sha256 一起交接。包内有安装入口、使用手册、打包脚本、工具依赖和 Linux 基础包。开发人员仍需通过 npm 获取应用依赖。GitHub Release 上传是独立操作。

更换基础版本时，用同版源码及完整构建的产物更新基础包清单，核对目标架构、运行时 Node 版本、外层摘要、部署目录指纹、锁文件、编辑器构建命令和已有迁移原始字节摘要。核对 setup.mjs 允许替换的原始脚本摘要。不要只改 ZIP 文件名。此前版本的可执行程序与旧版工具应分开保留。

手动运行 Windows Dist smoke test 工作流，验证解压后的中文路径、依赖变更、命令入口、权限与失败撤销。用 `node tests/windows-pack.mjs <成套交付目录>` 复核文件。维护方另在 Linux AMD64 上运行 `tests/one-click.sh` 和 `tests/offline-nginx.sh`，后者需要从解压目录构建测试镜像并通过 VIBE_IMAGE 指定。Windows 输出中的 linuxRuntimeTest 仅反映打包时的状态。
