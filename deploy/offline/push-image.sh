#!/usr/bin/env bash
# 放入 Vibe Dist 解压目录，填写 vibe.env 后执行 bash push-image.sh。
# 仅构建 Linux AMD64 应用镜像并推送 Harbor，不修改集群。
set +x
set -euo pipefail
umask 077
cd "$(dirname "$0")"
die() { printf '构建或推送中止：%s\n' "$*" >&2; exit 1; }
[[ $# == 0 ]] || die '用法：bash push-image.sh'
command -v docker >/dev/null || die '请先安装 Docker'
for file in vibe.env Dockerfile dist.tar.gz; do
  [[ -f $file && -r $file ]] || die "请检查同目录下的 $file"
done

# 仅读取镜像相关字段。密码中的 $、#、=、空格和命令替换均按原文处理。
seen=' '
while IFS= read -r line || [[ -n $line ]]; do
  line=${line#$'\xef\xbb\xbf'}
  line=${line%$'\r'}
  [[ $line =~ ^[[:space:]]*([A-Z][A-Z0-9_]*)[[:space:]]*=(.*)$ ]] || continue
  key=${BASH_REMATCH[1]}
  value=${BASH_REMATCH[2]}
  case "$key" in
    HARBOR|HARBOR_PROJECT|HARBOR_USERNAME|HARBOR_PASSWORD|NGINX_IMAGE|IMAGE_NAME|IMAGE_TAG) ;;
    *) continue ;;
  esac
  [[ $seen != *" $key "* ]] || die "vibe.env 重复设置 $key"
  seen+="$key "
  value=${value#"${value%%[![:space:]]*}"}
  value=${value%"${value##*[![:space:]]}"}
  first=${value:0:1}
  if [[ ${#value} -ge 2 && $first == "${value: -1}" && ( $first == '"' || $first == "'" ) ]]; then
    value=${value:1:${#value}-2}
  fi
  [[ ! $value =~ [[:cntrl:]] ]] || die "请检查 $key 中的控制字符"
  printf -v "cfg_$key" '%s' "$value"
done < vibe.env

for key in HARBOR HARBOR_PROJECT HARBOR_USERNAME HARBOR_PASSWORD NGINX_IMAGE; do
  var=cfg_$key
  [[ $seen == *" $key "* && -n ${!var} ]] || die "请在 vibe.env 填写 $key"
done
[[ $cfg_HARBOR =~ ^[a-z0-9][a-z0-9.-]*(:[0-9]+)?$ ]] || die 'HARBOR 只填地址和可选端口，不带协议或路径'
[[ $cfg_HARBOR == *.* || $cfg_HARBOR == *:* || $cfg_HARBOR == localhost ]] || die '请使用 Harbor 完整域名、IP 或主机名:端口，避免推到 Docker Hub'
[[ $cfg_HARBOR != harbor.example.com && $cfg_NGINX_IMAGE != harbor.example.com/* ]] || die '请替换示例 Harbor 和 Nginx 地址'
[[ $cfg_NGINX_IMAGE != -* && ! $cfg_NGINX_IMAGE =~ [[:space:]] ]] || die '请检查 NGINX_IMAGE'
name=${cfg_IMAGE_NAME:-vibe}
tag=${cfg_IMAGE_TAG:-}
if [[ -z $tag ]]; then
  [[ -f IMAGE_TAG ]] || die '缺少 IMAGE_TAG 文件，请在 vibe.env 设置 IMAGE_TAG'
  tag=$(<IMAGE_TAG)
  tag=${tag%$'\r'}
fi
[[ $tag =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]] || die '镜像标签格式错误'
[[ $cfg_HARBOR_PROJECT =~ ^[a-z0-9][a-z0-9._-]*$ && $name =~ ^[a-z0-9][a-z0-9._/-]*$ ]] || die '请检查 HARBOR_PROJECT 和 IMAGE_NAME'
image="$cfg_HARBOR/$cfg_HARBOR_PROJECT/$name:$tag"
[[ $cfg_NGINX_IMAGE != "$image" ]] || die '目标镜像不能覆盖 Nginx 基础镜像'

# 使用临时 Docker 登录配置，只将构建所需文件复制到上下文。
publish_image() (
  set -euo pipefail
  local tmp original dir base arch plugin
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/vibe-build.XXXXXXXX")
  trap 'rm -rf -- "$tmp"' EXIT
  original=${DOCKER_CONFIG:-$HOME/.docker}
  if [[ -d $original ]]; then original=$(cd "$original" && pwd); fi
  if [[ -z ${DOCKER_CONTEXT:-} && -z ${DOCKER_HOST:-} ]]; then
    DOCKER_CONTEXT=$(docker context show)
    export DOCKER_CONTEXT
  fi
  plugin=$(docker info --format '{{range .ClientInfo.Plugins}}{{if eq .Name "buildx"}}{{.Path}}{{end}}{{end}}' 2>/dev/null || true)
  export DOCKER_CONFIG="$tmp/client"
  mkdir "$DOCKER_CONFIG" "$tmp/context"
  for dir in contexts cli-plugins; do
    if [[ -d $original/$dir ]]; then ln -s "$original/$dir" "$DOCKER_CONFIG/$dir"; fi
  done
  if [[ -x $plugin && ! -d $DOCKER_CONFIG/cli-plugins ]]; then
    mkdir "$DOCKER_CONFIG/cli-plugins"
    ln -s "$plugin" "$DOCKER_CONFIG/cli-plugins/docker-buildx"
  fi
  printf '%s\n' "$cfg_HARBOR_PASSWORD" | docker login "$cfg_HARBOR" --username "$cfg_HARBOR_USERNAME" \
    --password-stdin >/dev/null 2>&1 || die 'Harbor 登录失败，请检查地址、账号和密码'
  base=$cfg_NGINX_IMAGE
  arch=$(docker image inspect --platform linux/amd64 --format '{{.Os}}/{{.Architecture}}' "$base" 2>/dev/null ||
         docker image inspect --format '{{.Os}}/{{.Architecture}}' "$base" 2>/dev/null || true)
  if [[ $arch != linux/amd64 ]]; then
    [[ $base == "$cfg_HARBOR/"* ]] || die '请先导入 AMD64 基础镜像或使用同一 Harbor 的镜像'
    docker pull --platform linux/amd64 "$base"
  fi
  cp Dockerfile dist.tar.gz "$tmp/context/"
  echo "构建镜像：$image"
  docker build --platform linux/amd64 --network=none --pull=false --build-arg "NGINX_IMAGE=$base" -t "$image" "$tmp/context"
  echo "推送镜像到 Harbor：$image"
  docker push "$image"
)
echo "登录 Harbor：$cfg_HARBOR"
publish_image
echo "推送成功：$image"
