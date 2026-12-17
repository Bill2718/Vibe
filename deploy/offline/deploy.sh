#!/usr/bin/env bash
# Vibe offline installer. Treat vibe.env as data, never as executable shell code.
set +x
set -euo pipefail
umask 077
cd "$(dirname "$0")"
die() { printf '部署中止：%s\n' "$*" >&2; exit 1; }
need_cmd() { command -v "$1" >/dev/null || die "部署机缺少 $1"; }
case "$#" in
  0) check=no ;;
  1) case "$1" in
       --check) check=yes ;;
       --help|-h) echo 'bash deploy.sh [--check]  # 读取同目录的 vibe.env'; exit 0 ;;
       *) die '用法：bash deploy.sh [--check]' ;;
     esac ;;
  *) die '用法：bash deploy.sh [--check]' ;;
esac

echo '[1/6] 校验离线包和 vibe.env'
[[ -f vibe.env.example ]] || die '请将脚本与 vibe.env.example 放在同一个 Dist 目录'
if [[ ! -f vibe.env ]]; then
  cp vibe.env.example vibe.env
  chmod 600 vibe.env
  die '已创建 vibe.env，请填写后重新运行'
fi
chmod 600 vibe.env

# Prefix variables and allow only template keys. No source, eval or expansion of passwords.
read_settings() {
  local file=$1 line key value first last seen=' ' n=0
  while IFS= read -r line || [[ -n $line ]]; do
    n=$((n+1))
    line=${line#$'\xef\xbb\xbf'}
    line=${line%$'\r'}
    [[ $line =~ ^[[:space:]]*(#|$) ]] && continue
    [[ $line =~ ^[[:space:]]*([A-Z][A-Z0-9_]*)[[:space:]]*=(.*)$ ]] || die "$file 第 $n 行格式错误"
    key=${BASH_REMATCH[1]}
    value=${BASH_REMATCH[2]}
    [[ $seen != *" $key "* ]] || die "$file 第 $n 行重复设置 $key"
    seen+="$key "
    if [[ $file == vibe.env.example ]]; then
      known+="$key "
      [[ $value != *example.com* ]] || value=''
    else
      [[ $known == *" $key "* ]] || die "$file 第 $n 行未知配置 $key"
    fi
    value=${value#"${value%%[![:space:]]*}"}
    value=${value%"${value##*[![:space:]]}"}
    first=${value:0:1}
    last=${value: -1}
    if [[ ${#value} -ge 2 && $first == "$last" && ( $first == '"' || $first == "'" ) ]]; then
      value=${value:1:${#value}-2}
    fi
    [[ ! $value =~ [[:cntrl:]] ]] || die "$key 含控制字符，请检查"
    printf -v "cfg_$key" '%s' "$value"
  done < "$file"
}
known=' '
read_settings vibe.env.example
read_settings vibe.env
required() {
  local key var
  for key in "$@"; do
    var=cfg_$key
    [[ -n ${!var} ]] || die "请填写 $key"
    case "$key" in
      HARBOR|VIBE_HOST|DB_URL|NFS_SERVER|NGINX_IMAGE)
        [[ ${!var} != *example.com* ]] || die "请替换 $key 的示例地址" ;;
    esac
  done
}
required VIBE_HOST HARBOR HARBOR_PROJECT IMAGE_NAME NAMESPACE RELEASE TLS_SECRET
case "$cfg_IMAGE_MODE" in
  reuse) ;;
  auto|build) required NGINX_IMAGE HARBOR_USERNAME HARBOR_PASSWORD ;;
  *) die 'IMAGE_MODE 应为 auto、build 或 reuse' ;;
esac
if [[ -z $cfg_PULL_SECRET ]]; then
  if [[ -n $cfg_PULL_USERNAME || -n $cfg_PULL_PASSWORD ]]; then
    required PULL_USERNAME PULL_PASSWORD
  else
    required HARBOR_USERNAME HARBOR_PASSWORD
  fi
fi
[[ -n $cfg_NFS_PVC ]] || required NFS_SERVER NFS_PATH
[[ -n $cfg_DB_SECRET ]] || required DB_URL DB_USERNAME DB_PASSWORD
if [[ -n $cfg_TLS_CERT_FILE || -n $cfg_TLS_KEY_FILE ]]; then required TLS_CERT_FILE TLS_KEY_FILE; fi
for key in KUBECONFIG TLS_CERT_FILE TLS_KEY_FILE HEALTH_CA_FILE; do
  var=cfg_$key
  val=${!var}
  [[ -n $val ]] || continue
  if [[ $val == "~/"* ]]; then val="$HOME/${val:2}"; fi
  [[ -r $val && -f $val ]] || die "$key 指定的文件不可读"
  printf -v "$var" '%s' "$val"
done
[[ $cfg_HARBOR =~ ^[a-z0-9][a-z0-9.-]*(:[0-9]+)?$ ]] || die 'HARBOR 只填主机名和可选端口'
for key in RELEASE NAMESPACE TLS_SECRET PULL_SECRET DB_SECRET ADMIN_SECRET DB_CA_SECRET NFS_PVC VIBE_HOST INGRESS_CLASS HARBOR_PROJECT IMAGE_NAME; do
  var=cfg_$key
  [[ -z ${!var} || ${!var} =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || die "$key 名称格式错误"
done
[[ ${#cfg_RELEASE} -le 53 && $cfg_RELEASE != *.* && $cfg_NAMESPACE != *.* ]] || die '检查 RELEASE 和 NAMESPACE'
[[ $cfg_TIMEOUT =~ ^[1-9][0-9]*[smh]$ ]] || die 'TIMEOUT 示例为 10m'
[[ $cfg_NGINX_IMAGE != -* && ! $cfg_NGINX_IMAGE =~ [[:space:]] ]] || die 'NGINX_IMAGE 格式错误'
[[ $cfg_ADMIN_USERNAME =~ ^[A-Za-z0-9_.-]{2,40}$ ]] || die 'ADMIN_USERNAME 格式错误'
if [[ -n $cfg_ADMIN_PASSWORD ]]; then
  [[ -z $cfg_ADMIN_SECRET ]] || die 'ADMIN_PASSWORD 和 ADMIN_SECRET 只能填写一项'
  [[ ${#cfg_ADMIN_PASSWORD} -ge 8 && ${#cfg_ADMIN_PASSWORD} -le 128 && $cfg_ADMIN_PASSWORD =~ [^[:space:]] ]] || die '管理员密码应为 8–128 位且不能全为空白'
fi

charts=(vibe-*.tgz)
[[ ${#charts[@]} == 1 && -f ${charts[0]} && -f SHA256SUMS ]] || die '请检查 Dist 目录，需包含一个 Chart 和 SHA256SUMS'
chart=${charts[0]}
if command -v sha256sum >/dev/null; then hash=(sha256sum); else need_cmd shasum; hash=(shasum -a 256); fi
for file in Dockerfile .dockerignore dist.tar.gz IMAGE_TAG "$chart"; do
  expected=''
  while read -r digest name; do
    if [[ $name == "$file" ]]; then expected=$digest; break; fi
  done < SHA256SUMS
  [[ -f $file && -n $expected ]] || die "离线包或清单缺少 $file"
  actual=$("${hash[@]}" "$file")
  [[ ${actual%% *} == "$expected" ]] || die "$file 校验失败"
done
tag=${cfg_IMAGE_TAG:-$(<IMAGE_TAG)}
[[ $tag =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]] || die '镜像标签格式错误'
release=$cfg_RELEASE
ns=$cfg_NAMESPACE
repo="$cfg_HARBOR/$cfg_HARBOR_PROJECT/$cfg_IMAGE_NAME"
image="$repo:$tag"
pull=${cfg_PULL_SECRET:-$release-harbor}

# JSON is also valid Helm values input. Only pass data over stdin.
quote_json() {
  local escaped=${1//\\/\\\\}
  escaped=${escaped//\"/\\\"}
  printf '"%s"' "$escaped"
}
annotations=$cfg_INGRESS_ANNOTATIONS
if [[ -z $annotations ]]; then
  annotations='{}'
  if [[ $cfg_INGRESS_CLASS == nginx ]]; then
    annotations='{"nginx.ingress.kubernetes.io/proxy-body-size":"110m"}'
  fi
else
  # Limit this raw JSON fragment to an object of string pairs.
  str='"([^"\\]|\\.)*"'
  ws='[[:space:]]*'
  pair="$str$ws:$ws$str"
  pattern="^\\{$ws($pair($ws,$ws$pair)*)?$ws\\}$"
  [[ $annotations =~ $pattern ]] || die 'INGRESS_ANNOTATIONS 需要 JSON 字符串键值对'
fi
values() {
  printf '{"image":{"repository":"%s","tag":"%s","pullSecret":"%s"},' "$repo" "$tag" "$pull"
  printf '"ingress":{"host":"%s","className":"%s","tlsSecret":"%s","annotations":%s},' \
    "$cfg_VIBE_HOST" "$cfg_INGRESS_CLASS" "$cfg_TLS_SECRET" "$annotations"
  printf '"database":{"caSecret":"%s",' "$cfg_DB_CA_SECRET"
  if [[ -n $cfg_DB_SECRET ]]; then
    printf '"existingSecret":"%s"},' "$cfg_DB_SECRET"
  else
    printf '"url":%s,"username":%s,"password":%s},' "$(quote_json "$cfg_DB_URL")" \
      "$(quote_json "$cfg_DB_USERNAME")" "$(quote_json "$cfg_DB_PASSWORD")"
  fi
  if [[ -n $cfg_NFS_PVC ]]; then
    printf '"storage":{"existingClaim":"%s"},' "$cfg_NFS_PVC"
  else
    printf '"storage":{"nfs":{"server":%s,"path":%s}},' "$(quote_json "$cfg_NFS_SERVER")" "$(quote_json "$cfg_NFS_PATH")"
  fi
  printf '"admin":{"username":"%s","password":%s,"existingSecret":"%s"},' \
    "$cfg_ADMIN_USERNAME" "$(quote_json "$cfg_ADMIN_PASSWORD")" "$cfg_ADMIN_SECRET"
  printf '"resources":{"requests":{"cpu":%s,"memory":%s},"limits":{"cpu":%s,"memory":%s}}}\n' \
    "$(quote_json "$cfg_CPU_REQUEST")" "$(quote_json "$cfg_MEMORY_REQUEST")" \
    "$(quote_json "$cfg_CPU_LIMIT")" "$(quote_json "$cfg_MEMORY_LIMIT")"
}
need_cmd helm
values | helm lint "./$chart" -f - >/dev/null 2>&1 || die 'Helm 配置无效，请检查数据库地址、NFS 路径和管理员配置'
values | helm template "$release" "./$chart" -n "$ns" -f - >/dev/null 2>&1 || die 'Helm 模板渲染失败'
echo "配置校验通过：$image"
if [[ $check == yes ]]; then echo '仅完成离线检查，未访问集群或推送镜像。'; exit 0; fi

for tool in kubectl curl base64 tr; do need_cmd "$tool"; done
[[ $cfg_IMAGE_MODE == reuse ]] || need_cmd docker
if [[ -n $cfg_KUBECONFIG ]]; then export KUBECONFIG="$cfg_KUBECONFIG"; fi
context=${cfg_KUBE_CONTEXT:-$(kubectl config current-context)}
[[ -n $context ]] || die '请填写 KUBECONFIG 和 KUBE_CONTEXT'
cluster() { kubectl --context "$context" "$@"; }
kube() { cluster -n "$ns" "$@"; }
echo "[2/6] 集群 ${context}，命名空间 ${ns}，应用 $release"
existing=$(cluster get namespace "$ns" --ignore-not-found -o name)
if [[ -z $existing ]]; then
  project=''
  if [[ -n $cfg_RANCHER_PROJECT_ID ]]; then
    project=',"annotations":{"field.cattle.io/projectId":'$(quote_json "$cfg_RANCHER_PROJECT_ID")'}'
  fi
  printf '{"apiVersion":"v1","kind":"Namespace","metadata":{"name":"%s"%s}}\n' "$ns" "$project" |
    cluster create -f -
fi
for key in PULL_SECRET DB_SECRET ADMIN_SECRET DB_CA_SECRET TLS_SECRET; do
  var=cfg_$key
  [[ -n ${!var} ]] || continue
  if [[ $key == TLS_SECRET && -n $cfg_TLS_CERT_FILE ]]; then continue; fi
  kube get secret "${!var}" -o name
done
if [[ -n $cfg_NFS_PVC ]]; then kube get pvc "$cfg_NFS_PVC" -o name; fi
if [[ -n $cfg_INGRESS_CLASS ]]; then cluster get ingressclass "$cfg_INGRESS_CLASS" -o name; fi

# The API's resourceVersion guards against replacing a concurrently changed Secret.
manage_secret() {
  local name=$1 kind=$2 data=$3 old owner type revision first second verb=create rv='' fmt
  fmt='{{index .metadata.labels "app.kubernetes.io/managed-by"}}|{{.type}}|{{.metadata.resourceVersion}}|'
  if [[ $kind == kubernetes.io/tls ]]; then
    fmt+='{{index .data "tls.crt"}}|{{index .data "tls.key"}}'
  else
    fmt+='{{index .data ".dockerconfigjson"}}'
  fi
  old=$(kube get secret "$name" --ignore-not-found -o "go-template=$fmt")
  if [[ -n $old ]]; then
    IFS='|' read -r owner type revision first second <<< "$old"
    [[ $owner == "vibe-$release" && $type == "$kind" && -n $revision ]] || die "拒绝覆盖非本应用管理的 Secret：$name"
    if [[ $kind == kubernetes.io/tls ]]; then
      [[ $data != "{\"tls.crt\":\"$first\",\"tls.key\":\"$second\"}" ]] || return 0
    else
      [[ $data != "{\".dockerconfigjson\":\"$first\"}" ]] || return 0
    fi
    verb=replace
    rv=',"resourceVersion":'$(quote_json "$revision")
  fi
  printf '{"apiVersion":"v1","kind":"Secret","metadata":{"name":"%s","labels":{"app.kubernetes.io/managed-by":"vibe-%s"}%s},"type":"%s","data":%s}\n' \
    "$name" "$release" "$rv" "$kind" "$data" | kube "$verb" -f - >/dev/null 2>&1 || die "写入 Secret 失败：$name"
}
encode() { base64 | tr -d '\r\n'; }
echo '[3/6] 准备拉取凭据和 HTTPS 证书'
if [[ -z $cfg_PULL_SECRET ]]; then
  auth=$(printf '%s:%s' "${cfg_PULL_USERNAME:-$cfg_HARBOR_USERNAME}" "${cfg_PULL_PASSWORD:-$cfg_HARBOR_PASSWORD}" | encode)
  config=$(printf '{"auths":{"%s":{"auth":"%s"}}}' "$cfg_HARBOR" "$auth" | encode)
  manage_secret "$pull" kubernetes.io/dockerconfigjson "{\".dockerconfigjson\":\"$config\"}"
fi
if [[ -n $cfg_TLS_CERT_FILE ]]; then
  tls=$(kube create secret tls "$cfg_TLS_SECRET" --cert "$cfg_TLS_CERT_FILE" --key "$cfg_TLS_KEY_FILE" \
    --dry-run=client -o 'go-template={{index .data "tls.crt"}}|{{index .data "tls.key"}}')
  [[ $tls == ?*'|'?* ]] || die '无法读取 TLS 证书和密钥'
  manage_secret "$cfg_TLS_SECRET" kubernetes.io/tls "{\"tls.crt\":\"${tls%%|*}\",\"tls.key\":\"${tls#*|}\"}"
fi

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
  cp Dockerfile .dockerignore dist.tar.gz "$tmp/context/"
  docker build --platform linux/amd64 --network=none --pull=false --build-arg "NGINX_IMAGE=$base" -t "$image" "$tmp/context"
  echo "推送镜像到 Harbor：$image"
  docker push "$image"
)
echo '[4/6] 准备应用镜像'
current=$(kube get deployment "$release" --ignore-not-found -o 'jsonpath={.spec.template.spec.containers[?(@.name=="vibe")].image}')
if [[ $cfg_IMAGE_MODE == reuse || ( $cfg_IMAGE_MODE == auto && $current == "$image" ) ]]; then
  echo "复用镜像：$image"
else
  publish_image
fi
echo '[5/6] 安装或更新 Vibe，等待 Pod 就绪'
values | helm upgrade --install "$release" "./$chart" --kube-context "$context" -n "$ns" \
  -f - --wait --timeout "$cfg_TIMEOUT"
url="https://$cfg_VIBE_HOST/vibe/"
echo "[6/6] 验证 ${url}api/health"
curl_args=(-q -fsS --max-time 6)
if [[ -n $cfg_HEALTH_CA_FILE ]]; then curl_args+=(--cacert "$cfg_HEALTH_CA_FILE"); fi
healthy='^[[:space:]]*\{[[:space:]]*"ok"[[:space:]]*:[[:space:]]*true[[:space:]]*([,}])'
for ((attempt=1; attempt<=12; attempt++)); do
  if body=$(curl "${curl_args[@]}" "${url}api/health" 2>/dev/null) && [[ $body =~ $healthy ]]; then
    echo "部署成功：$url"
    if [[ -z $current && -z $cfg_ADMIN_PASSWORD && -z $cfg_ADMIN_SECRET ]]; then
      echo '若本次为空库首次初始化，在 Rancher 容器 Shell 中执行 cat /var/lib/vibe/access.txt 查看随机密码。'
    fi
    exit 0
  fi
  if (( attempt < 12 )); then sleep 5; fi
done
die 'Helm 已完成，但 HTTPS 健康检查未通过，请检查 DNS、证书和 Ingress'
