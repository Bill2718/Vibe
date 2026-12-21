#!/usr/bin/env bash
# No GitHub writes. Use isolated output directories for every run.
set -euo pipefail
root=$PWD
work=${RUNNER_TEMP:?}/vibe-release
assets=$work/assets
mkdir -p "$work"
mkdir "$assets"
: "${TAG:?}" "${DIST:?}" "${PLUGIN:?}"

plugin_build() (
  export VIBE_PACKAGE_OUT="$work/plugin"
  node scripts/package-plugin.mjs
  cd "$VIBE_PACKAGE_OUT"
  sha256sum -c ./*.zip.sha256
  unzip -q ./*.zip -d "$work/check"
  node "$work"/check/*/check-desktop-package.mjs
  cp ./*.zip "$assets/"
)

dist_build() (
  cd "$1"
  export VIBE_OFFLINE_TAG="$TAG-$2" VIBE_OFFLINE_OUT="$work/$2"
  bash scripts/package-offline.sh
  cd "$VIBE_OFFLINE_OUT"
  sha256sum -c SHA256SUMS
  bash "$1/tests/one-click.sh" "$PWD"/Vibe-dist-*.zip
  unzip -q Vibe-dist-*.zip -d unpack
  docker buildx build --builder "$(docker context show)" --load --network=none --pull=false --platform linux/amd64 -t "vibe:$VIBE_OFFLINE_TAG" unpack
  VIBE_IMAGE="vibe:$VIBE_OFFLINE_TAG" bash "$1/tests/offline-nginx.sh"
  if [[ $2 == dist ]]; then cp Vibe-dist-*.zip "$assets/"; fi
)

server_build() (
  for image in nginx:stable-alpine postgres:18.6-bookworm node:24.14.1-bookworm-slim; do
    docker image inspect "$image" >/dev/null 2>&1 || docker pull "$image"
  done
  dist_build "$root" dist
  if [[ $(uname -s) == Darwin ]]; then
    mkdir "$work/source"
    tar xf "$RUNNER_TEMP/source.zip" -C "$work/source"
  else
    unzip -q "$RUNNER_TEMP/source.zip" -d "$work/source"
  fi
  sources=("$work"/source/*)
  [[ ${#sources[@]} == 1 && ! -e ${sources[0]}/.git ]]
  dist_build "${sources[0]}" recheck
  touch "$work/verified-dist"
)

VIBE_PACKAGE_OUT="$work/skill-packs" node scripts/package-skills.mjs
cp "$work/skill-packs/Vibe-Skills.zip" "$work/skill-packs"/vibe-*.zip "$assets/"
pids=()
if [[ $DIST == true ]]; then server_build & pids+=("$!"); fi
if [[ $PLUGIN == true ]]; then plugin_build & pids+=("$!"); fi
[[ ${#pids[@]} -gt 0 ]]
failed=0
for pid in "${pids[@]}"; do wait "$pid" || failed=1; done
if (( failed )); then exit 1; fi
if [[ $DIST == true ]]; then test -f "$work/verified-dist"; fi
if [[ $PLUGIN == true ]]; then test -f "$assets"/Vibe-Plugin-*.zip; fi
cd "$assets"
sha256sum ./*.zip | sed 's|  \./|  |' > SHA256SUMS
sha256sum -c SHA256SUMS
