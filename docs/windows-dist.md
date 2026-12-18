# Windows 本机打包 Linux AMD64 Dist

使用 Windows 10/11 自带的 tar.exe 和 Node.js 24 LTS。请预留 1 GB 临时空间。打包过程不连接 Docker 或 Jenkins。

1. 在已有 Vibe offline.12 源码根目录（含 package.json）解压打包工具包，保留子目录。工具包附带官方基础包。若使用仓库脚本，将 [offline.11 基础包 ZIP](https://github.com/Bill2718/Vibe/releases/download/v0.5.0-rc.2-offline.11/Vibe-dist-v0.5.0-rc.2-offline.11-dist-amd64.zip) 原样放到项目根目录的 `.local` 文件夹，无需解压。
2. 保存代码，双击 `build-dist.cmd`。也可以在项目根目录执行 `node scripts/package-windows.mjs`。脚本会检查基础包 SHA-256、依赖、部署配置和已有迁移。
3. 将 `output/releases/local-时间戳/` 下的 ZIP 和 SHA256SUMS 一并交付。部署端沿用 Linux 离线部署流程，备份数据库并保留原 vibe.env。不要用示例配置覆盖生产设置。

普通 server 和 web 业务改动不需要联网或安装 npm 依赖。只在这些目录放可发布的源码和资源，打包会包含未提交文件。修改 editor 源码后先配置内网 npm 源并执行 `npm.cmd ci`。新增迁移使用新编号，禁止修改已发布的 SQL。依赖、部署模板或基础运行环境变化时需要重新完整构建，不能沿用旧基础包。此工具只生成服务端包，不打包桌面插件。
