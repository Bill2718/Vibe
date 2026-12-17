#!/usr/bin/env bash
# No Python or jq on PATH. Use real Helm lint/template, stub all remote writes.
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export TEST_HELM=$(command -v helm)
export TEST_DOCKER=$(command -v docker || true)
unzip -q "$1" -d "$tmp/app"
cd "$tmp/app"
[[ -x deploy.sh && ! -e deploy.py ]]
cmp vibe.env vibe.env.example
grep -q '^DB_URL=.*?sslmode=disable$' vibe.env
grep -q '?sslmode=disable"' vibe-dist-prod.example.yaml
[[ -x push-image.sh && -f README.md && -f dist-deployment.md ]]
if command -v sha256sum >/dev/null; then sha256sum -c SHA256SUMS; else shasum -a 256 -c SHA256SUMS; fi
bin="$tmp/bin"
mkdir "$bin"
for tool in bash dirname chmod cp mkdir rm mktemp ln base64 tr cat; do
  ln -s "$(command -v "$tool")" "$bin/$tool"
done
if command -v sha256sum >/dev/null; then
  ln -s "$(command -v sha256sum)" "$bin/sha256sum"
else
  ln -s "$(command -v shasum)" "$bin/shasum"
fi
cat >"$bin/mock" <<'MOCK'
#!/bin/bash
set -eu
tool=${0##*/}
[[ "$*" != *Fake-Pass* ]]
if [[ $tool == helm && $1 != upgrade ]]; then exec "$TEST_HELM" "$@"; fi
printf '%s %s\n' "$tool" "$1" >>events
case "$tool" in
  helm)
    [[ $1 == upgrade && "$*" == *--wait* ]]
    body=$(cat)
    [[ $body == *'"host":"vibe.test"'* && $body == *'"server":"10.0.0.20"'* ]]
    [[ $body == *'"username":"ops","password":"Fake-Pass#= $HOME $(touch unexpected) \"\\@"'* ]]
    [[ $body == *'"username":"vibe_app","password":"Fake-Pass#= $HOME $(touch unexpected) \"\\@"'* ]]
    [[ $body == *'"url":"postgresql://db.test:5432/vibe?sslmode=disable"'* ]]
    echo "harbor.test/team/vibe:$(cat IMAGE_TAG)" >installed ;;
  kubectl)
    case " $* " in
      *' current-context '*) echo lab ;;
      *' get deployment '*) if [[ -f installed ]]; then cat installed; fi ;;
      *' get namespace '*) if [[ -f installed ]]; then echo namespace/vibe; fi ;;
      *' get secret vibe-harbor '*)
        if [[ -f registry ]]; then cat registry; fi ;;
      *' create -f - '*)
        body=$(cat)
        if [[ $body == *'"kind":"Secret"'* ]]; then
          data=${body#*'".dockerconfigjson":"'}
          echo "vibe-vibe|kubernetes.io/dockerconfigjson|1|${data%%\"*}" >registry
        else
          [[ $body == *'"kind":"Namespace"'* ]]
        fi ;;
      *' replace '*) exit 1 ;;
    esac ;;
  docker)
    if [[ ${REAL_BUILD:-0} == 1 && $1 =~ ^(image|context|info|build)$ ]]; then
      exec "$TEST_DOCKER" "$@"
    fi
    case "$1" in
      login) IFS= read -r pass; [[ $pass == 'Fake-Pass#= $HOME $(touch unexpected) "\@' ]] ;;
      image) echo linux/amd64 ;;
      context) echo default ;;
      build) [[ $* == *--network=none* && ! -f ${!#}/vibe.env && -f ${!#}/dist.tar.gz ]] ;;
    esac ;;
  curl)
    [[ ${!#} == 'https://vibe.test/vibe/api/health' ]]
    echo '{"ok":true,"workbenchProtocol":5}' ;;
esac
MOCK
chmod +x "$bin/mock"
for tool in docker helm kubectl curl; do ln -s mock "$bin/$tool"; done
execute() {
  local status=0
  PATH=$bin ./deploy.sh "${@:2}" >log 2>&1 || status=$?
  if grep -q Fake-Pass log || [[ -f unexpected ]]; then echo 'unsafe secret handling'; exit 1; fi
  if [[ $status != "$1" ]]; then cat log; exit 1; fi
}
if PATH=$bin command -v python3 || PATH=$bin command -v python || PATH=$bin command -v jq; then exit 1; fi
execute 1
cat >vibe.env <<'ENV'
HARBOR=harbor.test
HARBOR_USERNAME=robot$test
HARBOR_PASSWORD=Fake-Pass#= $HOME $(touch unexpected) "\@
DB_URL=postgresql://db.test:5432/vibe?sslmode=disable
DB_PASSWORD=Fake-Pass#= $HOME $(touch unexpected) "\@
ADMIN_USERNAME=ops
ADMIN_PASSWORD=Fake-Pass#= $HOME $(touch unexpected) "\@
NGINX_IMAGE=nginx:stable-alpine
NFS_SERVER=10.0.0.20
VIBE_HOST=vibe.test
INGRESS_ANNOTATIONS={"first":"test","nginx.ingress.kubernetes.io/proxy-body-size": "110m"}
ENV
execute 0 --check
[[ ! -e events ]]
execute 0
execute 0
[[ $(grep -c '^docker push' events) == 1 && $(grep -c '^helm upgrade' events) == 2 && $(grep -c '^curl ' events) == 2 ]]
echo 'IMAGE_MODE=reuse' >>vibe.env
rm installed
execute 0
[[ $(grep -c '^docker push' events) == 1 && $(grep -c '^helm upgrade' events) == 3 ]]
echo 'HARBOR_PROJECT=team' >>vibe.env
PATH=$bin ./push-image.sh >log 2>&1
[[ $(grep -c '^docker push' events) == 2 && $(grep -c '^helm upgrade' events) == 3 ]]
cp events before
cp IMAGE_TAG saved
echo 'tampered' >>IMAGE_TAG
execute 1 --check
grep -q 'IMAGE_TAG 校验失败' log

cp saved IMAGE_TAG
echo 'VIBE_HOST=duplicate.test' >>vibe.env
execute 1
cmp events before
echo 'PASS: Bash only, real Helm, literal secrets, first install and repeat deployment'
