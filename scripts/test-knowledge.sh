#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
unset VIBE_DATABASE_URL VIBE_BIND VIBE_PUBLIC_ORIGIN VIBE_TRUST_GATEWAY
mkdir -p .local
export VIBE_PORT="${VIBE_KNOWLEDGE_PORT:-4797}"
export VIBE_WEB_PORT="$VIBE_PORT"
VIBE_HOME=$(mktemp -d "$PWD/.local/knowledge.XXXXXX")
export VIBE_HOME VIBE_WEKNORA_FILE="$VIBE_HOME/sources.json"
cleanup() {
  bash scripts/stop.sh
  if [[ "$VIBE_HOME" == "$PWD/.local/knowledge."* ]]; then rm -rf -- "$VIBE_HOME"; fi
}
trap cleanup EXIT
bash scripts/start-web.sh
if [[ "${1:-}" == live || "${1:-}" == design-live || "${1:-}" == development-live || "${1:-}" == coding-live ]]; then
  cp "${VIBE_TEST_KB_FILE:?指定隔离 WeKnora 测试配置}" "$VIBE_WEKNORA_FILE"
  export DSH_HOME="$VIBE_HOME/dsh" VIBE_SESSIONS=1 VIBE_SERVER_URL="http://127.0.0.1:$VIBE_PORT"
  export VIBE_DESKTOP="${VIBE_DESKTOP:-/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness}"
  test -x "$VIBE_DESKTOP"
  dsh plugin --profile web add "link:$PWD/plugin"
  cp -R "$DSH_HOME/profiles/web" "$DSH_HOME/profiles/desktop"
  sed -i '' 's/dsh-profile-web/dsh-profile-desktop/' "$DSH_HOME/profiles/desktop/package.json"
  node tests/knowledge-live.mjs "$1"
else
  node tests/knowledge.mjs
  node tests/development-review.mjs
  export VIBE_SERVER_URL="http://127.0.0.1:$VIBE_PORT"
  node tests/requirement-session-guards.mjs
  node tests/design-session-guards.mjs
  node tests/graph-local-migration.mjs
  node tests/retire-graphs.mjs
  node tests/knowledge-connection.mjs
  node tests/knowledge-qa-session.mjs
  node tests/knowledge-qa-browser.mjs
  node tests/first-delivery-browser.mjs
fi
