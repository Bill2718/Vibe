# 在 Rancher 管理的 Kubernetes 集群部署 Vibe

本文介绍独立 Node 镜像流程。使用企业 Nginx 时，直接下载 Dist 或[从源码打包](build-dist.md)，再按[一键部署手册](one-click.md)操作。

从 GitHub 克隆代码开始部署时，请使用[逐步操作手册](kubernetes-from-clone.md)和[生产配置示例](../deploy/examples/vibe-prod.example.yaml)。下文介绍离线包安装。

本包使用单副本 Deployment、ClusterIP Service 和 HTTPS Ingress。Vibe 同时提供 Web 和 API。PostgreSQL、NFS、Harbor 和 Ingress 控制器由企业提供。应用升级使用 Recreate，会短暂停机。首次上线前确认目标集群、命名空间和节点架构。

## 一次性准备

1. 在外部 PostgreSQL 创建专用空库和登录角色。允许从集群连接，赋予该角色目标库 CONNECT 和目标 schema 的 USAGE、CREATE 权限。后续继续使用同一角色管理它创建的表和索引。示例使用默认 public，隔离测试使用 PostgreSQL 18。应用不创建数据库、角色或授权。
2. 准备专用 NFS 目录，确保运行身份 UID/GID 1000:1000 可以读写，且其他业务不能读取。不要复用其他实例的目录。可指定同命名空间的现有 NFS PVC，或直接填写服务器及绝对导出路径。限制 Pod 直接使用 NFS 的集群选 PVC。应用挂载点为 `/var/lib/vibe`，保存附件及自动生成的首次凭据。
3. 在 Rancher 的目标命名空间（示例为 vibe）准备 Harbor 拉取 Secret、域名对应的 TLS Secret。配置 DNS 指向 Ingress。保持原始 Host 和 /vibe 路径，保留客户端来源转发头，限制仅由可信网关访问 Service。按实际控制器设置请求体上限，建议至少 110 MiB，以支持 100 MiB 附件。使用 ingress-nginx 时可启用模板中 annotations 下的示例并移除空字典。
4. 管理机使用指向目标集群的 kubeconfig，检查 `kubectl config current-context`。下面以 Helm 3、命名空间 vibe、发布名 vibe 为例。

## 上传应用镜像

在解压目录执行。先替换 Harbor 域名和项目名，确保该项目已存在。随包镜像适用于 Linux AMD64 节点。

```sh
shasum -a 256 -c SHA256SUMS
docker load -i vibe-amd64.tar.gz
docker login harbor.example.com
docker tag vibe:0.5.0-rc.2-admin.1 harbor.example.com/team/vibe:0.5.0-rc.2-admin.1
docker push harbor.example.com/team/vibe:0.5.0-rc.2-admin.1
```

从源代码部署时，可在项目根目录使用下面的命令直接构建并推送，按节点架构调整平台。此方式可直接用 deploy/helm/vibe 代替下面的 tgz 文件，模板位于 deploy/helm/vibe/values.yaml。

```sh
docker buildx build --platform linux/amd64 -f deploy/Dockerfile -t harbor.example.com/team/vibe:0.5.0-rc.2-admin.1 --push .
```

## 填写一份配置

将 values.yaml 复制到项目外的受控目录，命名为 vibe-prod.yaml，限制为仅本人可读写。填写 image.repository（不带协议和标签）、image.pullSecret、ingress.host、ingress.className、ingress.tlsSecret、storage 和 database。域名只写主机名。未填标签时使用 Chart 的应用版本。

数据库配置三选一。

- 分开填写时，地址示例为 `postgresql://db.example.com:5432/vibe?sslmode=disable`，username 和 password 用 YAML 引号包裹，填写原始值。模板自动转义特殊字符并生成 Secret。
- 已有完整连接串时，直接填入 database.url，用户名和密码在 URI 内须已按百分号编码。其余两个字段留空。
- 推荐生产使用 Rancher 已有 Secret。将完整连接串放入同命名空间的 Secret，键名为 `VIBE_DATABASE_URL`，仅填写 database.existingSecret，留空 url、username、password。这样凭据不进入 Helm 配置和发布历史。采用前两种方式时，限制对配置文件、Helm 发布记录和渲染结果的访问。参见 [Helm 存储说明](https://helm.sh/docs/topics/advanced/#storage-backends)。

示例默认使用 `sslmode=disable`，数据库连接未加密，仅用于允许明文的受控内网。需要 TLS 时改用 `sslmode=verify-full` 和与证书匹配的主机名。使用企业 CA 时，将根证书以 ca.crt 为键存入 Secret 并设置 database.caSecret。不要把真实配置放在源码、Chart 或共享包里。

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

## 安装与验证

```sh
helm upgrade --install vibe ./vibe-0.2.0.tgz -n vibe -f "$HOME/vibe-prod.yaml" --wait --timeout 10m
kubectl -n vibe get deployment,service,ingress,pods
curl -fsS https://vibe.example.com/vibe/api/health
# 仅自动生成密码时查看。已指定密码请跳过下一行
kubectl -n vibe exec deployment/vibe -- cat /var/lib/vibe/access.txt
```

首次启动执行 SQL 迁移，用户表为空时创建配置的管理员。健康接口应返回 ok 为 true。访问 https://vibe.example.com/vibe/ 登录并改密，妥善保管或在确认初始化成功后删除初始凭据文件。重启不会重设现有用户密码。试传附件并关联到记录，重建 Pod 后确认登录、记录和附件可读。

失败时用 `kubectl -n vibe describe pods` 检查拉取凭据、卷挂载与探针，用 `kubectl -n vibe logs deployment/vibe` 排查数据库连通性、权限和证书。就绪检查会查询数据库并携带配置的域名。

## 升级与恢复

升级前停止写入，同步备份数据库和 NFS，在隔离环境演练恢复。使用新镜像标签并重复安装命令，已执行的迁移会校验后跳过。单独修改外部数据库 Secret 或 CA 后执行 `kubectl -n vibe rollout restart deployment/vibe`。回退应用不会撤销数据库迁移，必要时恢复配套数据库与附件备份。不要将原有数据目录配给全新空库。
