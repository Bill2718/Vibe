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
cp docs/offline-nginx.md "$out/offline-nginx.md"
cp docs/one-click.md "$out/README.md"
cp deploy/offline/{deploy.sh,vibe.env.example} "$out/"
chmod +x "$out/deploy.sh"
sed 's/(one-click.md)/(README.md)/g' docs/dist-deployment.md > "$out/dist-deployment.md"
cp deploy/examples/vibe-dist-prod.example.yaml "$out/"
chart="vibe-$(awk '/^version:/ {print $2}' deploy/helm/vibe/Chart.yaml).tgz"
printf '*\n!dist.tar.gz\n!Dockerfile\n' > "$out/.dockerignore"
cd "$out"
files=(Dockerfile .dockerignore README.md offline-nginx.md deploy.sh vibe.env.example dist-deployment.md IMAGE_TAG dist.tar.gz values.yaml vibe-prod.example.yaml vibe-dist-prod.example.yaml "$chart")
archive() {
  local target="$out/../Vibe-$1-$tag-amd64.zip"
  shasum -a 256 "${files[@]}" > SHA256SUMS
  # Include only a fresh blank config, never an operator's existing vibe.env.
  local staging
  staging=$(mktemp -d "$out/.archive.XXXXXX")
  cp vibe.env.example "$staging/vibe.env"
  chmod 600 "$staging/vibe.env"
  zip -0 -q "$staging/package.zip" SHA256SUMS "${files[@]}"
  (cd "$staging" && zip -0 -q package.zip vibe.env)
  mv "$staging/package.zip" "$target"
  rm "$staging/vibe.env"
  rmdir "$staging"
  echo "$target"
}
archive dist
# Always ship a launcher-only patch. The legacy bootstrap add-on is opt-in.
artifacts=("Vibe-dist-$tag-amd64.zip" Vibe-shell-patch.zip)
(
  staging=$(mktemp -d "$out/.addon.XXXXXX")
  zip -q "$staging/patch.zip" deploy.sh
  mv "$staging/patch.zip" "$out/../Vibe-shell-patch.zip"
  if [[ ${WITH_LEGACY_ADDON:-0} == 1 ]]; then
    cp vibe.env.example "$staging/vibe.env"
    chmod 600 "$staging/vibe.env"
    zip -q "$staging/addon.zip" deploy.sh vibe.env.example README.md
    (cd "$staging" && zip -q addon.zip vibe.env)
    mv "$staging/addon.zip" "$out/../Vibe-one-click-addon.zip"
    rm "$staging/vibe.env"
  fi
  rmdir "$staging"
)
if [[ ${WITH_LEGACY_ADDON:-0} == 1 ]]; then
  artifacts+=(Vibe-one-click-addon.zip)
  echo "$out/../Vibe-one-click-addon.zip"
fi
if [[ ${WITH_NGINX:-0} == 1 ]]; then
  docker build --network=none --pull=false --platform linux/amd64 \
    --build-arg NGINX_IMAGE="${NGINX_IMAGE:-nginx:stable-alpine}" -t "vibe:$tag" .
  docker save --platform linux/amd64 "vibe:$tag" | gzip > vibe-nginx-amd64.tar.gz
  files+=(vibe-nginx-amd64.tar.gz)
  archive complete
  artifacts+=("Vibe-complete-$tag-amd64.zip")
fi
(cd "$out/.." && shasum -a 256 "${artifacts[@]}" > SHA256SUMS)
echo "$out/../Vibe-shell-patch.zip"
echo "$out/../SHA256SUMS"
