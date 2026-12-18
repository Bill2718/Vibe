#!/usr/bin/env bash
# Stub gh, including downloads. Never contact GitHub in this test.
set -euo pipefail
export RUNNER_TEMP
RUNNER_TEMP=$(mktemp -d)
trap 'rm -rf -- "$RUNNER_TEMP"' EXIT
export GITHUB_ACTIONS=true GITHUB_EVENT_NAME=workflow_dispatch GITHUB_REPOSITORY=Bill2718/Vibe
export GITHUB_REF=refs/heads/main GITHUB_SHA=testcommit TAG=v1-offline.1
export GITHUB_EVENT_PATH="$RUNNER_TEMP/event" GITHUB_STEP_SUMMARY="$RUNNER_TEMP/summary"
export PATH="$RUNNER_TEMP:/usr/bin:/bin:/sbin"
cat > "$RUNNER_TEMP/gh" <<'MOCK'
#!/usr/bin/env bash
set -eu
echo "$1 $2" >> "$RUNNER_TEMP/events"
case "$1 $2" in
  'api repos/Bill2718/Vibe') echo public ;;
  'api repos/Bill2718/Vibe/commits/main') echo "${HEAD_SHA:-$GITHUB_SHA}" ;;
  'release create')
    [[ "$*" == *--draft* && "$*" == *Vibe-dist-test.zip* && "$*" == *Vibe-Plugin-test.zip* ]] ;;
  'release download')
    mkdir "$5"
    cp SHA256SUMS ./*.zip "$5/"
    if [[ ${CORRUPT:-} == 1 ]]; then echo bad >> "$5/Vibe-Plugin-test.zip"; fi ;;
  'release edit') [[ "$*" == *--draft=false* ]] ;;
  'release view') echo verified ;;
  *) exit 2 ;;
esac
MOCK
chmod +x "$RUNNER_TEMP/gh"
assets="$RUNNER_TEMP/vibe-release/assets"
mkdir -p "$assets"
(
  cd "$assets"
  echo server > Vibe-dist-test.zip
  echo plugin > Vibe-Plugin-test.zip
  sha256sum Vibe-dist-test.zip Vibe-Plugin-test.zip > SHA256SUMS
)
event() { printf '{"inputs":{"publish":"%s"},"repository":{"visibility":"%s"}}' "$1" "$2" > "$GITHUB_EVENT_PATH"; }
reject() { if bash scripts/release-publish.sh > "$RUNNER_TEMP/log" 2>&1; then exit 1; fi; }
event false public
reject
event true private
reject
[[ ! -e "$RUNNER_TEMP/events" ]]
event true public
HEAD_SHA=newer reject
! grep -q '^release ' "$RUNNER_TEMP/events" || exit 1
CORRUPT=1 reject
grep -q '^release download' "$RUNNER_TEMP/events"
! grep -q '^release edit' "$RUNNER_TEMP/events" || exit 1
rm -r "$RUNNER_TEMP/vibe-release/download"
bash scripts/release-publish.sh
grep -q '^verified' "$GITHUB_STEP_SUMMARY"
echo 'PASS mock publication guards, stale head, bad download and verified dual-package publication'
