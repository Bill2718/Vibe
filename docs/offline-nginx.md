# Vibe 内网离线部署（Linux AMD64）

K8s 只部署一个应用容器。容器中 Nginx 监听 4671，转发给仅监听 127.0.0.1:4672 的 Vibe 服务。登录、数据库迁移、权限、附件和首页动态安全标记由内置 Node.js 完成。集群无需安装 Node、npm 或单独的后端镜像。不能直接将整个 dist 放到 Nginx 公开网页目录。

## 1. 准备内网资源

- 确认工作节点为 Linux AMD64。管理机需有 Docker、Helm 3、kubectl、curl、shasum 和目标集群 kubeconfig。无需联网安装应用依赖。
- 在 Harbor 准备项目和推送权限。在 Rancher 的目标项目下创建命名空间 vibe，准备拉取凭据 harbor-pull 和 HTTPS 证书 vibe-tls。
- 将业务域名解析到 Ingress，保留原始 Host 和 /vibe 路径。只允许可信 Ingress 访问 Service，入口应重写客户端来源头。检查请求体上限，建议至少 110 MiB。
- 在外部 PostgreSQL 准备专用空库和登录角色，允许集群访问，并授予 CONNECT 以及目标 schema 的 USAGE、CREATE 权限。表结构由 Vibe 启动时自动迁移。
- 分配专用 NFS 目录，确认节点可挂载且 UID/GID 1000:1000 可读写。也可以使用已有的 NFS PVC。数据库和附件应成对备份、恢复。

## 2. 在内网导入镜像或用自有 Nginx 封装

解压 ZIP，进入包含 SHA256SUMS 的目录。以下命令在同一个终端执行。替换 Harbor、项目和业务域名。

```sh
shasum -a 256 -c SHA256SUMS
HARBOR=harbor.example.com
REPO="$HARBOR/team/vibe"
VIBE_HOST=vibe.example.com
TAG=$(cat IMAGE_TAG)
IMAGE="$REPO:$TAG"
docker login "$HARBOR"
```

**方式 A，直接导入成品镜像**。适用于含 vibe-nginx-amd64.tar.gz 的完整包，无需在内网构建。

```sh
docker load -i vibe-nginx-amd64.tar.gz
docker tag "vibe:$TAG" "$IMAGE"
```

**方式 B，使用企业 Nginx 基础镜像**。从内网 Harbor 拉取已批准的 Linux AMD64 Nginx 镜像，或使用已导入的本地镜像。基础镜像需包含 PATH 中的 nginx 命令，支持标准 HTTP 代理模块，允许非 root 进程写 /tmp。验证环境使用 nginx:stable-alpine。请确认企业基础镜像支持覆盖入口和使用自带运行时。

```sh
BASE="$HARBOR/base/nginx:stable-alpine"
docker pull --platform linux/amd64 "$BASE"
docker build --platform linux/amd64 --network=none --pull=false \
  --build-arg NGINX_IMAGE="$BASE" -t "$IMAGE" .
```

本地已有基础镜像时可省略 pull。使用本机 Docker 引擎，确保构建器可见本地镜像。Dockerfile 只有一个 FROM，通过 ADD 解包 dist.tar.gz，没有 RUN、npm、apt 或 apk 步骤。构建上下文保留 Dockerfile、.dockerignore、dist.tar.gz 即可。不要把私有配置放到构建目录中。

两种方式选一种，然后执行：

```sh
docker image inspect "$IMAGE" --format '{{.Os}}/{{.Architecture}}'
docker push "$IMAGE"
```

## 3. 配置服务

```sh
umask 077
VALUES="$HOME/vibe-prod.yaml"
test -e "$VALUES" || cp vibe-prod.example.yaml "$VALUES"
vi "$VALUES"
```

修改 image.repository、image.pullSecret、ingress.host、ingress.className、ingress.tlsSecret、storage.nfs.server 和 storage.nfs.path。示例的上传注解只适用于 ingress-nginx。使用 PVC 时把整个 storage 段替换成 `storage: {existingClaim: "vibe-data"}`。

默认示例引用同命名空间的 Opaque Secret `vibe-postgres`。键为 `VIBE_DATABASE_URL`，值为完整 PostgreSQL URI，用户名和密码中的特殊字符需按 URI 百分号编码。也可将整个 database 段替换为以下配置，直接填写原始密码。

```yaml
database:
  url: "postgresql://pg.example.com:5432/vibe?sslmode=verify-full"
  username: "vibe_app"
  password: "替换为数据库密码"
```

按实际数据库 TLS 配置填写 URI。使用企业 CA 时，将根证书存入键为 ca.crt 的 Secret，设置 database.caSecret 为该 Secret 名称。

工作台管理员在顶层 admin 段配置，只有用户表为空时创建。

```yaml
admin:
  username: "admin"
  password: ""
  existingSecret: ""
```

可直接填 8–128 位非全空白密码，或将 existingSecret 指向含 VIBE_ADMIN_PASSWORD 的 Secret。两项均留空会生成随机密码。生产建议引用 Secret，避免凭据保留在配置文件和 Helm 发布记录中。首次登录请改密。修改初始化配置不会重置已有用户。

## 4. 上线验收

在部署前先确认集群与镜像。使用下列命令显式指定内网镜像，避免误用 Chart 的默认标签。

```sh
kubectl config current-context
kubectl -n vibe get secret harbor-pull vibe-tls
helm lint ./vibe-0.2.0.tgz -f "$VALUES" --set-string image.repository="$REPO" --set-string image.tag="$TAG"
helm upgrade --install vibe ./vibe-0.2.0.tgz -n vibe -f "$VALUES" \
  --set-string image.repository="$REPO" --set-string image.tag="$TAG" --wait --timeout 10m
kubectl -n vibe get pods,service,ingress
curl -fsS "https://$VIBE_HOST/vibe/api/health"
echo "https://$VIBE_HOST/vibe/"
```

确认 Pod 为 1/1，健康接口 ok 为 true。仅使用随机密码时，在受控终端执行 `kubectl -n vibe exec deployment/vibe -- cat /var/lib/vibe/access.txt`。通过上面的网页地址登录，保存记录、上传和下载附件，确认重建 Pod 后数据可读。出现问题时检查 `kubectl -n vibe describe pods` 和 `kubectl -n vibe logs deployment/vibe`。

升级时先备份数据库和 NFS，使用新镜像标签，保持原发布名、存储和数据库。单副本升级会短暂停机。回退镜像不会自动回退数据库迁移。

## 5. 后续版本的外网打包

在能访问基础镜像、Debian 和 npm 软件源的源码构建机上，进入项目根目录，使用 Docker Buildx、Helm 3、Git、shasum 和 zip 执行 `bash scripts/package-offline.sh`。将生成的 dist 离线包带入内网，按方式 B 部署。若需同时生成包含 Nginx 的完整包，执行 `WITH_NGINX=1 bash scripts/package-offline.sh`。可用 NGINX_IMAGE 指定基础镜像，用 VIBE_OFFLINE_TAG 指定唯一的镜像标签。脚本不推送任何镜像。
