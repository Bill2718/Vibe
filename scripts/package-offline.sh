#!/bin/bash
# Use a networked Docker builder. Only the generated directory crosses into the intranet.
set -euo pipefail
cd "$(dirname "$0")/.."
out=${VIBE_OFFLINE_OUT:-"$PWD/output/offline-amd64"}
tag=${VIBE_OFFLINE_TAG:-nginx-$(git rev-parse --short=12 HEAD)-1}
[[ "$tag" =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$ ]] || exit 2
mkdir -p "$out"
out=$(cd "$out" && pwd)
printf '%s\n' "$tag" > "$out/IMAGE_TAG"
build="vibe-offline-builder:$(git rev-parse --short=12 HEAD)"
docker buildx build --platform linux/amd64 --load -t "$build" -f deploy/Dockerfile .
docker run --rm --platform linux/amd64 --user 0:0 --network none \
  -v "$PWD/deploy/offline:/pack:ro" "$build" sh /pack/export.sh > "$out/dist.tar.gz.tmp"
mv "$out/dist.tar.gz.tmp" "$out/dist.tar.gz"
cp deploy/offline/Dockerfile deploy/examples/vibe-prod.example.yaml deploy/helm/vibe/values.yaml "$out/"
helm package deploy/helm/vibe -d "$out"
cp docs/offline-nginx.md "$out/README.md"
cp docs/dist-deployment.md deploy/examples/vibe-dist-prod.example.yaml "$out/"
chart="vibe-$(awk '/^version:/ {print $2}' deploy/helm/vibe/Chart.yaml).tgz"
printf '*\n!dist.tar.gz\n!Dockerfile\n' > "$out/.dockerignore"
cd "$out"
files=(Dockerfile .dockerignore README.md dist-deployment.md IMAGE_TAG dist.tar.gz values.yaml vibe-prod.example.yaml vibe-dist-prod.example.yaml "$chart")
archive() {
  local target="$out/../Vibe-$1-$tag-amd64.zip"
  shasum -a 256 "${files[@]}" > SHA256SUMS
  zip -0 -q "$target.tmp.zip" SHA256SUMS "${files[@]}"
  mv "$target.tmp.zip" "$target"
  echo "$target"
}
archive dist
if [[ ${WITH_NGINX:-0} == 1 ]]; then
  docker build --network=none --pull=false --platform linux/amd64 \
    --build-arg NGINX_IMAGE="${NGINX_IMAGE:-nginx:stable-alpine}" -t "vibe:$tag" .
  docker save --platform linux/amd64 "vibe:$tag" | gzip > vibe-nginx-amd64.tar.gz
  files+=(vibe-nginx-amd64.tar.gz)
  archive complete
fi
