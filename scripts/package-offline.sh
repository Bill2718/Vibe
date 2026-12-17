#!/usr/bin/env bash
# Build from a checkout or an extracted source ZIP. Never stage in an operator directory.
set -euo pipefail
cd "$(dirname "$0")/.."
for tool in docker helm zip; do
  command -v "$tool" >/dev/null || { echo "缺少 $tool" >&2; exit 1; }
done
if command -v sha256sum >/dev/null; then hash=(sha256sum); else hash=(shasum -a 256); fi
tag=${VIBE_OFFLINE_TAG:-}
if [[ -z $tag ]]; then
  revision=src
  if [[ -e .git ]]; then revision=$(git rev-parse --short=12 HEAD 2>/dev/null || echo src); fi
  tag="nginx-$revision-$(date -u +%Y%m%d%H%M%S)"
fi
[[ "$tag" =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$ ]] || { echo 'VIBE_OFFLINE_TAG 格式错误' >&2; exit 2; }
out=${VIBE_OFFLINE_OUT:-"$PWD/output/releases/$tag"}
mkdir -p "$out"
out=$(cd "$out" && pwd)
[[ -z $(ls -A "$out") ]] || { echo "请指定空输出目录，已有文件：$out" >&2; exit 1; }
stage=$(mktemp -d "$out/.build.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
build="vibe-offline-builder:$tag"
build_args=(--platform linux/amd64 --load -t "$build" -f deploy/Dockerfile)
if [[ -n ${VIBE_BUILD_CACHE:-} ]]; then
  if [[ -f "$VIBE_BUILD_CACHE/index.json" ]]; then
    build_args+=(--cache-from "type=local,src=$VIBE_BUILD_CACHE")
  else
    build_args+=(--cache-to "type=local,dest=$VIBE_BUILD_CACHE,mode=max")
  fi
fi
docker buildx build "${build_args[@]}" .
docker run --rm --platform linux/amd64 --user 0:0 --network none \
  -v "$PWD/deploy/offline:/pack:ro" "$build" sh /pack/export.sh > "$stage/dist.tar.gz"
printf '%s\n' "$tag" > "$stage/IMAGE_TAG"
printf '*\n!dist.tar.gz\n!Dockerfile\n' > "$stage/.dockerignore"
cp deploy/offline/{Dockerfile,deploy.sh,push-image.sh,vibe.env.example} deploy/examples/vibe-dist-prod.example.yaml "$stage/"
chmod +x "$stage/"*.sh
helm package deploy/helm/vibe -d "$stage"
cp docs/one-click.md "$stage/README.md"
sed 's/(one-click.md)/(README.md)/g' docs/dist-deployment.md > "$stage/dist-deployment.md"
root=$PWD
cd "$stage"
cp vibe.env.example vibe.env
chmod 600 vibe.env
files=(Dockerfile .dockerignore README.md deploy.sh push-image.sh vibe.env.example dist-deployment.md IMAGE_TAG dist.tar.gz vibe-dist-prod.example.yaml vibe-*.tgz)
artifacts=()
archive() {
  local name="Vibe-$1-$tag-amd64.zip"
  "${hash[@]}" "${files[@]}" > SHA256SUMS
  zip -0 -q "$name" SHA256SUMS "${files[@]}" vibe.env
  artifacts+=("$name")
}
archive dist
if [[ ${WITH_SHELL_PATCH:-0} == 1 ]]; then
  zip -q Vibe-shell-patch.zip deploy.sh
  artifacts+=(Vibe-shell-patch.zip)
fi
if [[ ${WITH_LEGACY_ADDON:-0} == 1 ]]; then
  zip -q Vibe-one-click-addon.zip deploy.sh vibe.env.example README.md vibe.env
  artifacts+=(Vibe-one-click-addon.zip)
fi
if [[ ${WITH_NGINX:-0} == 1 ]]; then
  docker build --network=none --pull=false --platform linux/amd64 \
    --build-arg NGINX_IMAGE="${NGINX_IMAGE:-nginx:stable-alpine}" -t "vibe:$tag" .
  docker save --platform linux/amd64 "vibe:$tag" | gzip > vibe-nginx-amd64.tar.gz
  cp "$root/docs/offline-nginx.md" "$root/deploy/helm/vibe/values.yaml" "$root/deploy/examples/vibe-prod.example.yaml" .
  files+=(vibe-nginx-amd64.tar.gz offline-nginx.md values.yaml vibe-prod.example.yaml)
  archive complete
fi
"${hash[@]}" "${artifacts[@]}" > SHA256SUMS
mv "${artifacts[@]}" SHA256SUMS "$out/"
for file in "${artifacts[@]}" SHA256SUMS; do echo "$out/$file"; done
