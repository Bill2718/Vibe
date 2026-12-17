# Vibe 从 GitHub 源码到 Rancher 上线

本文介绍独立 Node 镜像流程。使用企业 Nginx 时，直接下载 Dist 或[从源码打包](build-dist.md)，再按[一键部署手册](one-click.md)操作。

适用于已有 Harbor、Ingress、NFS 和外置 PostgreSQL 的环境。以下命令在同一台能访问 GitHub、Harbor 和集群的管理机上，用同一个 Bash 或 Zsh 终端按顺序执行。示例使用 Linux AMD64 节点。命令失败先处理，不继续上线。

## 1. 准备工具和目标集群

先安装 Git、Docker（带 Buildx）、kubectl 和 Helm 3。启动 Docker。构建时需要从 Docker Hub 拉取 Node 基础镜像，访问 Debian 和 npm 软件源，或使用企业配置的镜像源。无需在宿主机安装 Node、npm、PostgreSQL。

从 Rancher 的 Cluster Management 找到目标集群，在操作菜单中选择 Download KubeConfig。将文件保存到个人目录 ~/vibe-cluster.yaml。界面因版本而异，见 [Rancher 说明](https://ranchermanager.docs.rancher.com/how-to-guides/new-user-guides/manage-clusters/access-clusters/use-kubectl-and-kubeconfig)。

```sh
git --version
docker version
docker buildx version
kubectl version --client
helm version --short
export KUBECONFIG="$HOME/vibe-cluster.yaml"
chmod 600 "$KUBECONFIG"
kubectl config current-context
kubectl get nodes -L kubernetes.io/arch
kubectl get ingressclass
```

确认集群名称、可调度节点架构和 IngressClass 的 NAME。如果没有查看权限，向平台管理员核实。混合架构需发布多架构镜像或限制调度，下文仅覆盖单一架构。

## 2. 克隆仓库

在没有同名 Vibe 子目录的工作目录执行。

```sh
git clone --depth 1 https://github.com/Bill2718/Vibe.git
cd Vibe
git log -1 --oneline
ls deploy/Dockerfile deploy/helm/vibe/Chart.yaml
```

以下操作始终位于 Vibe 根目录。自定义初始管理员需使用包含该功能的服务端镜像和 Chart 0.2.0 或更新版本，请勿复用旧版 0.5.0-rc.2 镜像。把下面的示例替换成实际值。Harbor 先建好 team 项目。HARBOR 只写主机名和可选端口，不带 https://。

```sh
HARBOR=harbor.example.com
PROJECT=team
VIBE_HOST=vibe.example.com
PLATFORM=linux/amd64
TAG=$(git rev-parse --short=12 HEAD)
REPO="$HARBOR/$PROJECT/vibe"
IMAGE="$REPO:$TAG"
VALUES="$HOME/vibe-prod.yaml"
echo "$IMAGE"
```

## 3. 构建镜像并推送 Harbor

```sh
docker buildx build --platform "$PLATFORM" --load -f deploy/Dockerfile -t "$IMAGE" .
docker image inspect "$IMAGE" --format '{{.Os}}/{{.Architecture}}'
docker login "$HARBOR"
docker push "$IMAGE"
```

最后的点代表项目根目录，不可省略。构建输出包含 Web、API、编辑器和 SQL 迁移。ARM64 节点将 PLATFORM 改为 linux/arm64。使用有推送权限的账号登录，在 Harbor 的 team 项目下确认 vibe 仓库出现对应 TAG。无需手工复制代码到节点，也无需运行 Compose。

## 4. 准备外部依赖（首次上线一次）

- **PostgreSQL**。DBA 准备空库 vibe 和登录角色 vibe_app，允许集群访问。若没有专用库，可由 DBA 在 psql 中逐行执行以下示例，已有库不要重复创建。使用交互式密码提示。

```sql
CREATE ROLE vibe_app LOGIN;
\password vibe_app
CREATE DATABASE vibe OWNER vibe_app;
\connect vibe
GRANT USAGE, CREATE ON SCHEMA public TO vibe_app;
```

- **NFS**。为 Vibe 独占一个导出目录，例如 /exports/vibe。让集群节点可挂载，容器 UID/GID 1000:1000 可读写，限制其他用户读取。若已有绑定到 NFS 的 PVC，记录名称即可。不要把旧附件目录配给新库。
- **Rancher**。在目标集群的业务项目中创建或选择命名空间 vibe。以下三个 Secret 都放在此命名空间，可由管理员在 Rancher 的 Secrets 页面创建。名称可改，需与配置一致。

| 名称 | 类型 | 填写内容 |
|---|---|---|
| harbor-pull | Registry / dockerconfigjson | Harbor 主机和端口，与 HARBOR 相同。使用有项目拉取权限的只读账号 |
| vibe-tls | TLS | 业务域名对应证书链及私钥 |
| vibe-postgres | Opaque | 键 VIBE_DATABASE_URL，值为完整 PostgreSQL URI |

数据库 URI 示例为 `postgresql://vibe_app:ENCODED_PASSWORD@pg.example.com:5432/vibe?sslmode=disable`。替换密码、主机、端口和数据库名，密码中的 @、#、/ 等特殊字符须按 URI 百分号编码。示例默认使用 `sslmode=disable`，数据库连接未加密，仅用于允许明文的受控内网。需要 TLS 时改用 `sslmode=verify-full` 和与证书匹配的主机名。内部 CA 可另外创建 Secret，键 ca.crt，配置 database.caSecret 为其名称。数据库连接参数向 DBA 确认。

- **域名**。将 VIBE_HOST 解析到现有 Ingress 入口。保留 Host 和 /vibe 前缀，不设置路径重写。按控制器配置至少 110 MiB 请求体以容纳 100 MiB 附件。确保集群节点信任 Harbor 的证书。
- **检查**。构建机执行 docker login 仅供推送。集群拉取私有镜像依赖自己的 harbor-pull。

```sh
kubectl -n vibe get secret harbor-pull vibe-tls vibe-postgres
```

## 5. 填写部署配置

首次使用时将[生产配置示例](../deploy/examples/vibe-prod.example.yaml)复制到仓库外。若文件已存在，直接编辑，防止覆盖。

```sh
umask 077
test -e "$VALUES" || cp deploy/examples/vibe-prod.example.yaml "$VALUES"
echo "$REPO"
echo "$VIBE_HOST"
vi "$VALUES"
```

可以用任意文本编辑器。对照下面的示例，替换仓库、域名、IngressClass、NFS 地址和路径。镜像标签由下一步的命令传入。

```yaml
image:
  repository: "harbor.example.com/team/vibe"
  pullSecret: "harbor-pull"
ingress:
  host: "vibe.example.com"
  className: "nginx"
  tlsSecret: "vibe-tls"
  annotations:
    nginx.ingress.kubernetes.io/proxy-body-size: "110m"
admin:
  username: "admin"
  password: ""
  existingSecret: ""
database:
  existingSecret: "vibe-postgres"
storage:
  nfs:
    server: "nfs.example.com"
    path: "/exports/vibe"
```

上面注解只适用于 ingress-nginx，其他控制器按平台配置替换。若使用已有 PVC，将整个 storage 段替换为 `storage: {existingClaim: "vibe-data"}`。

如果希望在一个文件中分别填写数据库三项，可跳过创建和检查 vibe-postgres，将整个 database 段替换如下。此时填原始密码，模板处理转义。文件仅本人可读写，不提交 Git，不分享渲染结果。Helm 发布历史会记录配置，生产优先选已有 Secret。参见 [Helm 存储说明](https://helm.sh/docs/topics/advanced/#storage-backends)。

```yaml
database:
  url: "postgresql://pg.example.com:5432/vibe?sslmode=disable"
  username: "vibe_app"
  password: '替换成实际密码'
```

### 初始管理员

在私有配置文件中填写顶层 `admin`，与 `database` 同级。这里设置的是 Vibe 工作台登录账号，数据库连接账号另行配置。

```yaml
admin:
  username: "ops.admin"
  password: ""
  existingSecret: ""
```

账号默认 `admin`，长度 2–40 位，可用英文字母、数字、点、下划线和连字符。密码有三种设置方式。

- **指定密码**。在 `password` 的引号内填入 8–128 位初始密码，不能全为空白。建议使用随机生成的长密码。Chart 将密码写入独立的 Kubernetes Secret。明文会保留在私有配置和 Helm 发布历史中。
- **引用现有 Secret**。在目标命名空间创建 Opaque Secret，例如 `vibe-admin-init`，键名为 `VIBE_ADMIN_PASSWORD`，值为非空初始密码。将 `existingSecret` 填为该名称，`password` 保持空字符串。生产环境推荐此方式。
- **自动生成**。密码和 Secret 名称都留空时，系统生成 20 位随机密码，将实际账号和密码写入 `/var/lib/vibe/access.txt`。指定密码时不会将其写入该文件。

只有用户表为空时才会创建首个管理员。已有用户时，重启、升级或修改初始配置都不会重置密码或新增管理员。首次登录后请改密，之后可在下次部署时清空 `password` 和 `existingSecret`，待 Pod 不再引用外部 Secret 后再删除专用的初始 Secret。不要将真实凭据提交到 Git。

## 6. 检查并部署

```sh
helm lint ./deploy/helm/vibe -f "$VALUES" --set-string image.tag="$TAG"
helm template vibe ./deploy/helm/vibe -n vibe -f "$VALUES" --set-string image.tag="$TAG" | grep 'image:'
kubectl config current-context
```

核对镜像与第 3 步的 IMAGE 完全一致，确认目标集群。Helm 可以直接读取源码中的 Chart，无需打包。

```sh
helm upgrade --install vibe ./deploy/helm/vibe -n vibe \
  -f "$VALUES" --set-string image.tag="$TAG" --wait --timeout 10m
```

Helm 创建 Deployment、Service 和 Ingress。应用自动迁移表结构，用户表为空时按第 5 步的配置创建管理员。无需手动执行 SQL 迁移。

## 7. 验收

```sh
kubectl -n vibe get deployment,service,ingress,pods
kubectl -n vibe logs deployment/vibe --tail=80
curl -fsS "https://$VIBE_HOST/vibe/api/health"
echo "https://$VIBE_HOST/vibe/"
```

确认 Deployment 和 Pod 均 1/1，接口返回 ok 为 true。指定密码时直接使用配置的账号和密码登录，跳过下方命令。仅自动生成密码时，在受控终端执行下方命令查看首次凭据。

```sh
kubectl -n vibe exec deployment/vibe -- cat /var/lib/vibe/access.txt
```

打开上面的 /vibe/ 地址，登录后改密并妥善处理初始凭据文件。创建测试记录，上传附件并保存，重新打开确认能下载。首次开放给用户前可重建 Pod 再验一次，单副本会短暂中断。

```sh
kubectl -n vibe rollout restart deployment/vibe
kubectl -n vibe rollout status deployment/vibe --timeout=10m
```

确认原密码修改有效、记录和附件仍可访问，再通知用户使用同一 HTTPS 地址。

## 常见问题与升级

| 现象 | 先检查 |
|---|---|
| ImagePullBackOff | Harbor 标签、拉取凭据、节点信任的 CA、镜像架构 |
| FailedMount 或 EACCES | NFS 导出、节点访问、UID 1000 写权限、PVC 是否 Bound |
| The server does not support SSL connections | 检查实际生效的 database.url 或外部 Secret 中的 VIBE_DATABASE_URL。确认允许明文后改为 `sslmode=disable`。外部 Secret 更新后重启工作负载 |
| CrashLoopBackOff | kubectl -n vibe logs deployment/vibe --previous，核对数据库地址、权限、TLS |
| 403 或 404 | 域名、IngressClass、原始 Host、/vibe 前缀 |
| 上传 413 | Ingress 和前置网关请求体上限 |

查看事件可执行 `kubectl -n vibe describe pods`。后续升级前同步备份数据库和 NFS，并验证恢复。在原终端执行下列命令更新源码和标签，然后重复第 3、6、7 步。新终端需先恢复第 1、2 步的环境变量。保留原有 Secret、数据库、存储和发布名。升级会短暂停机，回退镜像不会自动回退数据库迁移。

```sh
git pull --ff-only
TAG=$(git rev-parse --short=12 HEAD)
IMAGE="$REPO:$TAG"
echo "$IMAGE"
```
