# Vibe Dist 离线包生产部署手册

**优先使用[一键部署](one-click.md)。** 含 deploy.sh 的包只需编辑 vibe.env 并执行 `./deploy.sh`。下文保留给需要手动操作或排查故障的人员。

适用于 Linux AMD64、企业 Nginx 基础镜像、Harbor、Rancher 管理的 Kubernetes 集群、外置 PostgreSQL 和 NFS。全程使用同一版包内文件。

**发布流程**　外网下载并校验 → 内网用企业 Nginx 镜像封装 → 推送 Harbor → 填写独立生产配置 → Helm 安装 → 验收。

Dist 已内置前端、Node.js 运行时、API、依赖和 SQL 迁移。Nginx 在 4671 端口接入请求，转发到同一容器内的 127.0.0.1:4672。无需在内网克隆代码、安装 npm 依赖或运行 Compose。不要把 dist 解压到公开的静态网站目录。

## 1. 下载并转入内网

从 [Vibe Releases](https://github.com/Bill2718/Vibe/releases) 获取同版 Dist ZIP 和 SHA256SUMS，或使用自行构建的这两个文件。按[部署前准备](one-click.md)校验并解压，进入 release 目录，确认有 IMAGE_TAG、Dockerfile、.dockerignore、dist.tar.gz、vibe-dist-prod.example.yaml 和一个 vibe-*.tgz。以下步骤在同一 Bash 终端执行，失败时先排查。

## 2. 准备集群及外部资源

从 Rancher 下载目标集群 KubeConfig，保存为 `~/vibe-cluster.yaml`，不要覆盖其他集群配置。以下示例名称均可替换。

```bash
export KUBECONFIG="$HOME/vibe-cluster.yaml"
chmod 600 "$KUBECONFIG"
kubectl config current-context
kubectl get nodes -L kubernetes.io/arch
kubectl get ingressclass
docker version
helm version --short
```

确认目标集群和节点架构。混合集群需确保 Pod 调度到 AMD64 节点。没有查看权限时由平台管理员核实。

| 位置 | 首次上线准备 | 验收条件 |
| --- | --- | --- |
| Harbor | 创建 team 项目，确认基础镜像地址 | 构建账号可拉基础镜像、推应用镜像。集群节点信任 Harbor 证书 |
| Rancher | 在目标项目下创建命名空间 vibe | 在同一命名空间创建 Registry Secret `harbor-pull` 和 TLS Secret `vibe-tls` |
| Ingress | 将业务域名解析到入口 | 证书匹配，保留原 Host 和 /vibe 前缀，可信网关重写客户端来源头，限制其他来源直连 Service |
| NFS | 分配专用导出目录 /exports/vibe | 节点可挂载，容器 UID/GID 1000:1000 可读写。不要给新库挂旧附件目录 |
| PostgreSQL | 创建专用库和登录账号 | 集群可连接，角色有 CONNECT 及目标 schema 的 USAGE、CREATE 权限 |

已有专用数据库可跳过建库。首次由 DBA 在 psql 中逐行执行以下示例，交互设置密码。后续使用同一角色管理它创建的对象。

```sql
CREATE ROLE vibe_app LOGIN;
\password vibe_app
CREATE DATABASE vibe OWNER vibe_app;
\connect vibe
GRANT USAGE, CREATE ON SCHEMA public TO vibe_app;
```

Vibe 启动时自动建表、执行迁移。无需导入初始化 SQL。

## 3. 用企业 Nginx 构建并推送 Harbor

替换下面的 Harbor、基础镜像、项目和业务域名。基础镜像应包含 PATH 内的 nginx 命令、标准代理模块，允许覆盖入口并以非 root 身份写 /tmp。已验证 nginx:stable-alpine。企业定制镜像请先在测试环境验证。

```bash
HARBOR=harbor.example.com
BASE="$HARBOR/base/nginx:stable-alpine"
REPO="$HARBOR/team/vibe"
VIBE_HOST=vibe.example.com
TAG=$(cat IMAGE_TAG)
IMAGE="$REPO:$TAG"
CHART=$(ls ./vibe-*.tgz)
VALUES="$HOME/vibe-config/vibe-prod.yaml"
echo "$IMAGE"
docker login "$HARBOR"
# 本机已有对应基础镜像时可跳过下一行
docker pull --platform linux/amd64 "$BASE"
docker build --platform linux/amd64 --network=none --pull=false \
  --build-arg NGINX_IMAGE="$BASE" -t "$IMAGE" .
docker image inspect "$IMAGE" --format '{{.Os}}/{{.Architecture}}'
docker push "$IMAGE"
```

最后的点代表当前解压目录。确认输出为 linux/amd64，并在 Harbor 中核对镜像标签和推送摘要。应用依赖已包含在包里。Docker 登录用于构建机推送，集群拉取依赖独立的 `harbor-pull`。

## 4. 填写生产配置

将配置保存到发布目录之外。已有配置先备份并对照新版示例检查差异，避免覆盖密码、数据库及存储信息。

```bash
umask 077
mkdir -p "$HOME/vibe-config"
EXAMPLE=vibe-dist-prod.example.yaml
test -e "$VALUES" || cp "$EXAMPLE" "$VALUES"
chmod 600 "$VALUES"
vi "$VALUES"
```

| 字段 | 如何填写 |
| --- | --- |
| image.repository | 与第 3 步 REPO 完全一致，不带协议和标签。部署命令从 IMAGE_TAG 传入标签 |
| image.pullSecret | Rancher 中的 Harbor 拉取凭据名称 |
| ingress.host / className / tlsSecret | host 仅填主机名，className 填 `kubectl get ingressclass` 的 NAME，tlsSecret 填证书 Secret 名称 |
| ingress.annotations | 示例仅适用于 ingress-nginx。其他控制器按平台要求设置请求体上限，建议至少 110 MiB 以支持 100 MiB 附件 |
| admin | 工作台首次管理员。账号默认 admin，支持 2–40 位英文字母、数字、点、下划线和连字符 |
| database | 外部 PostgreSQL 的数据库连接信息，独立于工作台账号 |
| storage.nfs | NFS 服务器和绝对导出路径。已有绑定 NFS 的 PVC 时将整个 storage 段替换为 `storage: {existingClaim: "vibe-data"}` |
| resources | 示例申请 500m CPU、512 MiB 内存，上限为 2 核和 2 GiB。按实测负载和集群配额调整 |

**直接填入私有配置文件**时，下面两段与 image、ingress、storage 同级。必须替换数据库密码。示例默认使用 `sslmode=disable`，数据库连接未加密，仅用于允许明文的受控内网。需要 TLS 时改用 `sslmode=verify-full` 和与证书匹配的主机名。内部 CA 可将根证书以 ca.crt 为键存入 Secret 并设置 database.caSecret。

```yaml
admin:
  username: "admin"
  password: ""
  existingSecret: ""
database:
  url: "postgresql://pg.example.com:5432/vibe?sslmode=disable"
  username: "vibe_app"
  password: "" # 必填，填写原始密码，由模板转义
  existingSecret: ""
```

**生产推荐使用 Rancher Secret**，避免明文密码留在配置文件和 Helm 发布历史中。可用以下两段整体替换上例。提前在 vibe 命名空间创建 Opaque Secret。vibe-postgres 的键为 `VIBE_DATABASE_URL`，值为含凭据的完整 PostgreSQL URI，账号和密码中的特殊字符按 URI 百分号编码。vibe-admin-init 的键为 `VIBE_ADMIN_PASSWORD`，值为初始密码。

```yaml
admin:
  username: "admin"
  existingSecret: "vibe-admin-init"
database:
  existingSecret: "vibe-postgres"
```

管理员密码可指定 8–128 位非全空白密码，也可将密码和 Secret 名都留空，由系统随机生成。仅用户表为空时初始化。修改配置、升级和重启不会重设已有账号。请勿将私有配置提交到 Git、打入镜像或发到群聊。

## 5. 发布前检查与安装

```bash
kubectl config current-context
kubectl -n vibe get secret harbor-pull vibe-tls
# 采用上述两个外部 Secret 时，再检查它们
# kubectl -n vibe get secret vibe-postgres vibe-admin-init
helm lint "$CHART" -f "$VALUES" --set-string image.tag="$TAG"
helm template vibe "$CHART" -n vibe -f "$VALUES" --set-string image.tag="$TAG" | grep 'image:'
echo "$IMAGE"
```

确认 lint 显示 0 chart(s) failed，渲染出的镜像和 IMAGE 完全相同。确认目标集群后执行：

```bash
helm upgrade --install vibe "$CHART" -n vibe -f "$VALUES" \
  --set-string image.tag="$TAG" --wait --timeout 10m
```

Helm 创建 Deployment、Service 和 Ingress。Pod 拉取镜像、挂载 NFS、连接外部数据库并自动初始化。单副本使用 Recreate，升级会短暂停机。

## 6. 上线验收

```bash
helm -n vibe status vibe
kubectl -n vibe get deployment,service,ingress,pods
kubectl -n vibe logs deployment/vibe --tail=80
curl -fsS "https://$VIBE_HOST/vibe/api/health"
echo "https://$VIBE_HOST/vibe/"
```

确认 Pod 为 1/1 Running，健康接口返回 ok 为 true。仅自动生成密码时，在受控终端执行 `kubectl -n vibe exec deployment/vibe -- cat /var/lib/vibe/access.txt`。指定密码时直接登录，跳过此命令。

登录后改密，创建记录并上传附件，保存后重新打开并下载。首次开放给用户前可在维护窗口执行以下命令，重建后确认仍能用新密码登录并读取原记录和附件。

```bash
kubectl -n vibe rollout restart deployment/vibe
kubectl -n vibe rollout status deployment/vibe --timeout=10m
```

| 异常 | 排查入口 |
| --- | --- |
| ImagePullBackOff | `kubectl -n vibe describe pods`，检查标签、拉取凭据和 Harbor 证书 |
| FailedMount、EACCES | 检查 NFS 导出、节点挂载权限、UID 1000 写权限和 PVC 状态 |
| The server does not support SSL connections | 检查实际生效的 database.url 或外部 Secret 中的 VIBE_DATABASE_URL。确认允许明文后改为 `sslmode=disable`。外部 Secret 更新后重启工作负载 |
| CrashLoopBackOff | `kubectl -n vibe logs deployment/vibe --previous`，检查数据库连通性、证书、权限和 Nginx 兼容性 |
| 403、404、413 | 核对域名、原始 Host、路径前缀和上传限制 |

## 7. 后续升级

1. 保留前一版 ZIP、镜像标签、生产配置和 Helm 发布记录。停止写入，同步备份数据库和 NFS，验证可恢复。
2. 在新空目录重复第 1 步。恢复第 2 步的 KUBECONFIG，重复第 3 步，从新包读取 TAG 和 CHART，核对 Harbor 中的新镜像。
3. 对照新配置示例复核原 `~/vibe-config/vibe-prod.yaml`，继续使用原命名空间、发布名、数据库、角色和 NFS 目录。重复第 5、6 步。
4. 出现异常时先停写，执行 `helm -n vibe history vibe` 并检查日志。回退镜像不会撤销数据库迁移。确认数据库结构与旧版兼容后才能回退应用，否则需按恢复方案同时还原匹配的数据库和附件，保留升级后新增数据。
