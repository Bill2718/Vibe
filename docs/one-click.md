# Vibe 内网一键部署

当前脚本由 Bash 独立运行，部署机无需 Python、pip 或 jq。已填好旧版配置时，只替换与 `vibe.env` 同目录的 `deploy.sh`，保留原配置、`vibe.env.example` 和应用文件。旧的 `deploy.py` 不再使用。旧包内的 SHA256SUMS 记录的是旧启动器的摘要，请在替换前校验原包，替换后用 `bash deploy.sh --check` 核验应用文件和配置。

**解压 → 填写 `vibe.env` → 运行 `./deploy.sh`。** 不需要创建配置目录、修改 YAML、手工拼镜像标签或执行 Helm 命令。使用企业 Nginx 基础镜像时选 Dist 包。首次发布的旧版 67 MiB ZIP 可把一键部署补充包解压到同一目录，确保 deploy.sh、IMAGE_TAG、dist.tar.gz 和 Chart 在同一层。

## 1. 填写 vibe.env

在 Linux 管理机上用文本编辑器打开解压目录的 `vibe.env`。保留等号左侧名称。每行只填一项，密码可包含 #、$、= 和空格，不需要 URL 编码。不要在值后加注释。不要执行 source。文件中的示例地址要替换为真实地址。

| 配置 | 填什么 |
|---|---|
| HARBOR、HARBOR_PROJECT | 内网仓库地址和已建项目名，例如 harbor.company.cn 和 team |
| HARBOR_USERNAME、HARBOR_PASSWORD | 有基础镜像拉取和应用推送权限的账号、密码 |
| NGINX_IMAGE | 企业 Nginx 基础镜像完整地址，含版本 |
| VIBE_HOST | 员工访问的域名，例如 vibe.company.cn，不带 https:// 和路径。脚本会同时设置 Ingress、服务端和健康检查 |
| INGRESS_CLASS、TLS_SECRET | 集群实际入口类名、同命名空间 HTTPS 证书名称。也可以填写 TLS_CERT_FILE、TLS_KEY_FILE，自动创建该证书 Secret |
| DB_URL、DB_USERNAME、DB_PASSWORD | 外部 PostgreSQL 连接地址、用户名和原始密码。URL 含库名，TLS 参数按 DBA 提供的填写 |
| NFS_SERVER、NFS_PATH | NFS 地址和已导出的专用绝对路径，分开填写，例如 10.0.0.20 和 /exports/vibe。已有 PVC 可只填 NFS_PVC |
| ADMIN_USERNAME、ADMIN_PASSWORD | Vibe 首次登录账号和密码。账号默认 admin，密码 8–128 位，留空自动生成。仅在用户表为空时生效 |
| KUBECONFIG、KUBE_CONTEXT | 可填 Rancher 下载的配置文件路径与上下文。留空使用操作机当前集群，执行前确认目标正确 |
| NAMESPACE、RELEASE | 默认均为 vibe。命名空间不存在时脚本会创建，已有业务项目建议使用项目下的现有命名空间 |

生产建议填写已有的 PULL_SECRET 或专用只读 PULL_USERNAME、PULL_PASSWORD。都留空时脚本会把 Harbor 登录凭据作为集群拉取 Secret 保存。可以填写 DB_SECRET、ADMIN_SECRET 引用已有 Secret，分别使用键 VIBE_DATABASE_URL（完整 URI）和 VIBE_ADMIN_PASSWORD。直接填数据库及管理员密码时，Helm 会将它们保存在发布历史中。保护好本地 vibe.env、集群 Secret 和 Helm 记录，不要分享填好的目录。不要将生产配置传入镜像。

## 2. 执行

进入解压目录后运行：

```sh
./deploy.sh
```

若解压工具未保留执行权限，可直接运行 `bash deploy.sh`。只想检查配置和包内容可执行 `./deploy.sh --check`，不会推送镜像或访问集群。

脚本校验离线包和配置，准备命名空间及凭据，登录 Harbor，用企业 Nginx 禁网构建并推送，执行 Helm 安装或升级，等待 Pod 就绪后检查 HTTPS。看到“部署成功”后打开输出的地址，使用配置的管理员登录。若选择自动生成，请在 Rancher 的 Vibe 容器 Shell 中执行 `cat /var/lib/vibe/access.txt`，仅首次初始化时有效。首次登录后改密，保存测试记录并验证附件上传和下载。

## 环境条件与升级

- 管理机需要 Bash、常用系统命令（含 base64、sha256sum 或 shasum）、Docker、kubectl、Helm 3 和 curl。应用依赖都在包内。目标为 Linux AMD64 节点，企业 Nginx 需支持覆盖入口和非 root 用户写 /tmp。
- 提前准备有权限的 kubeconfig、Harbor 项目、Ingress、域名解析和证书、可连接的独立 PostgreSQL 库及建表权限、供 UID/GID 1000:1000 读写的 NFS 导出目录。脚本不会创建外部数据库实例、开通 NFS 服务或修改企业 DNS。应用启动时自动建表并迁移。
- 失败时按输出的步骤排查。若日志提示 Helm 已完成但外部访问未通过，先检查域名解析、入口和证书。私有 CA 可填 HEALTH_CA_FILE。Pod 排查见包内 dist-deployment.md。
- 重复运行默认复用已在目标 Deployment 中使用的同名镜像。若推送已成功但尚未部署，确认 Harbor 内镜像正确后可设 IMAGE_MODE=reuse。更换基础镜像时请给 IMAGE_TAG 设置新标签再构建。
- 升级前备份数据库、NFS 和私有配置。将新版解压到新目录，复制原 vibe.env 并对照 vibe.env.example 补齐新增字段。IMAGE_TAG 通常保持空白。再运行同一条命令。单副本升级会短暂停机，回退镜像不会回退数据库。
