#!/usr/bin/env bash
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${GITHUB_EVENT_NAME:-} == workflow_dispatch ]]
[[ ${GITHUB_REPOSITORY:-} == Bill2718/Vibe && ${GITHUB_REF:-} == refs/heads/main ]]
[[ ${TAG:?} =~ ^v[[:alnum:]._-]+-offline\.[0-9]+$ ]]
jq -e '.inputs.publish == "true" and .repository.visibility == "public"' "$GITHUB_EVENT_PATH" >/dev/null
export GH_REPO="$GITHUB_REPOSITORY"
api="repos/$GH_REPO"
check_head() {
  [[ $(gh api "$api" --jq .visibility) == public ]] || exit 1
  [[ $(gh api "$api/commits/main" --jq .sha) == "$GITHUB_SHA" ]] || exit 1
}
check_head
work=${RUNNER_TEMP:?}/vibe-release
cd "$work/assets"
sha256sum -c SHA256SUMS
url="https://github.com/$GH_REPO"
{
  echo "构建提交 [$GITHUB_SHA]($url/commit/$GITHUB_SHA)"
  echo
  echo "本次更新见提交记录，下载后请使用同版 SHA256SUMS 校验。"
  echo
  echo "- [服务端]($url/releases/tag/${DIST_BASE:-$TAG})"
  echo "- [桌面插件]($url/releases/tag/${PLUGIN_BASE:-$TAG})"
} > "$work/notes.md"
gh release create "$TAG" --draft --prerelease --target "$GITHUB_SHA" --title "Vibe $TAG" \
  --notes-file "$work/notes.md" SHA256SUMS ./*.zip
gh release download "$TAG" --dir "$work/download"
cmp SHA256SUMS "$work/download/SHA256SUMS"
(cd "$work/download" && sha256sum -c SHA256SUMS)
check_head
gh release edit "$TAG" --draft=false --prerelease --latest=false
gh release view "$TAG" --json url --jq .url >> "$GITHUB_STEP_SUMMARY"
