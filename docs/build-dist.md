# 从源码生成 Dist

已有 `Vibe-dist-…-amd64.zip` 和同版 `SHA256SUMS` 时，直接进入[部署手册](one-click.md)。本页适用于需要审查、修改或自行构建源码的团队。

Windows 开发人员可使用[无 Docker 的本机打包方式](windows-dist.md)，复用 offline.11 的 Linux 运行环境。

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
