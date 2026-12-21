# Windows 本机打包 Vibe

适用于基于 **v0.5.0-rc.2-offline.14** 开发的项目。开发电脑需要 Windows 10/11 x64、Node.js 24.12 至 24.x（含 npm 11）、系统 tar.exe、可用的 npm 源和至少 1 GB 可用空间。推荐把源码放到短路径，如 `D:\Vibe`。无需管理员权限、Git、Docker、Jenkins、Helm、WSL 或额外 zip 命令。

## 第一次安装

1. 向交接人取得 `Vibe-Windows-Toolkit-v0.5.0-rc.2-offline.14.zip` 和同名 `.sha256`。在文件所在目录用 PowerShell 执行 `Get-FileHash .\Vibe-Windows-Toolkit-v0.5.0-rc.2-offline.14.zip`，与可信来源给出的摘要对照。
2. 把工具包完整解压到源码目录**之外**。双击 `setup.cmd`，把含 `package.json`、`server`、`web` 的源码目录拖入窗口，回车。不要拖入 ZIP。安装器检查文件冲突，在 `.local/windows-pack/backups/` 保存被替换的原版脚本。遇到自定义同名脚本时停止，先合并差异。
3. 在源码根目录双击 `build.cmd`，输入 **5** 检查 Node、npm、空间、tar 和基础包。检查不下载项目依赖。若使用企业 npm 源，请在用户级 npm 配置中设置源、证书和认证，确保同一账户能下载项目依赖及 Linux 平台的可选依赖。不要把密码或令牌写进交付物。

已包含新版脚本的源码也可直接将官方 `Vibe-dist-v0.5.0-rc.2-offline.14-dist-amd64.zip` 原样放入 `.local/windows-pack/v0.5.0-rc.2-offline.14/`。工具依赖将按独立锁文件下载。旧 offline.11 工具仅供 offline.12 源码使用，不能混用。

## 每次打包

保存代码。新增、升级或删除依赖后，用 npm 同步更新 `package.json` 和 `package-lock.json`。双击 **build.cmd** 后按回车。工具使用当前已保存文件，包含未提交的业务改动。不要把密钥、真实客户数据和本地调试配置放入业务目录。

| 按键 | 命令行等价入口 | 结果 |
|---|---|---|
| 回车或 1 | `build.cmd all --ci` | 同一份源码生成服务端和 DSH 插件 |
| 2 | `build-dist.cmd --ci` | 仅 Linux AMD64 Dist，含内置 Skills |
| 3 | `build.cmd plugin --ci` | 仅 DSH 插件，无需 Linux 基础包 |
| 4 | `build.cmd skills --ci` | 独立 Skills 合集及单包，无需 Linux 基础包 |
| 5 | `build.cmd check --ci` | 本机及服务端基础包预检，无发布目录 |
| 0 | | 退出 |

`--ci` 跳过暂停和自动打开目录。双击成功后会打开 `output/releases/<构建编号>/`。成套模式交付整个目录，包括 `Vibe-dist-…-amd64.zip`、`Vibe-Plugin-…-universal.zip`、`SHA256SUMS` 和 `release.json`。插件文件名沿用插件版本，批次以目录及清单为准。任一组件失败都不会交付半套文件。不要把 .local、源码或已填写的 vibe.env 一起交付。

## 什么情况需要维护方介入

- 普通 npm 包可自主更新。工具在临时目录按锁文件安装构建依赖，显式编译编辑器。锁文件变化后，另按 Linux x64 glibc 安装生产依赖，检查平台、完整性及安装脚本，重建 Linux 命令链接。不会直接复制开发电脑的 node_modules。
- 新原生库、依赖安装脚本、Git 或本地路径依赖、缺失目标平台包、编辑器构建命令变化、部署模板或 Linux 运行库变化可能阻止打包。请将错误码、依赖名和脱敏日志交给维护方核验。不要跳过检查或自行替换基础包。
- 插件自带运行依赖由 `scripts/package-plugin.mjs` 明确列出。若给插件新增运行依赖，请同步更新该清单，并在独立解压目录验证安装。协议或共享代码调整时请成套交付。

## 数据库与部署

打包不连接数据库。历史迁移不可改写、删除或重用编号。向 `server/migrations/` 追加新编号 SQL，工具在临时目录规范换行。初始核对范围为基础包 001 至 031。内网自行发布过新迁移时，将**实际已部署**版本的 `release.json` 另存为 `.local/windows-pack/deployed.json`，后续同时检查该历史。新增列表表示相对清单的差异，不能代替现场数据库记录。

Windows 校验覆盖归档内容与结构。运维仍需在 Linux AMD64 目标环境验证启动。先校验交付目录，升级前备份 PostgreSQL、附件与私有配置，按源码中 `docs/one-click.md` 部署 Dist。保留原有生产配置，参考模板补齐新增项。服务端启动时在事务中校验并执行未应用迁移，确认健康后再升级插件。旧镜像不会自动撤销数据库迁移，必要时停写并从同一恢复点恢复数据、配置及配套应用。

## 常见错误

| 退出码 | 处理 |
|---|---|
| 10 | 检查 Node、npm、磁盘空间和源码目录权限 |
| 20 | 校验 .local 基础包、tar.exe 和 deploy 文件，确认工具与源码基线一致 |
| 30 | 检查 npm 源、锁文件、目标平台和安装脚本，按提示核对依赖 |
| 40 | 检查源码、迁移、协议和编辑器编译错误 |
| 50 | 检查归档、插件入口、安装验证或 Skills 校验错误 |
| 60 | 检查交付目录文件占用和写权限 |

日志位于 `output/logs/<构建编号>.log`。发送前复查是否含内部路径或业务信息。异常中断后只清理已退出任务对应的 `output/.work/<构建编号>`，不要删除已有发布目录。
