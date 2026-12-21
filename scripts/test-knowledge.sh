#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
unset VIBE_DATABASE_URL VIBE_BIND VIBE_PUBLIC_ORIGIN VIBE_TRUST_GATEWAY
if [[ "${1:-}" == live || "${1:-}" == design-live || "${1:-}" == development-live || "${1:-}" == coding-live ]]; then
  echo '旧直连测试已退役，现验证真实 DSH 的问答与新建需求双插件调用。WeKnora HTTP 使用合成数据。'
  VIBE_DUAL_LIVE=1 exec bash scripts/test-dual-knowledge.sh
fi
mkdir -p .local
export VIBE_PORT="${VIBE_KNOWLEDGE_PORT:-4797}"
export VIBE_WEB_PORT="$VIBE_PORT"
VIBE_HOME=$(mktemp -d "$PWD/.local/knowledge.XXXXXX")
export VIBE_HOME
cleanup() {
  bash scripts/stop.sh
  if [[ "$VIBE_HOME" == "$PWD/.local/knowledge."* ]]; then rm -rf -- "$VIBE_HOME"; fi
}
trap cleanup EXIT
bash scripts/start-web.sh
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
