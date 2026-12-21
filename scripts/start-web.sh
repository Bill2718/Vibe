#!/bin/bash
source "$(dirname "$0")/env.sh"
npm run build:editor
if [ -z "${VIBE_DATABASE_URL:-}" ]; then start_db; fi
if [ ! -f "$VIBE_HOME/api.pid" ] || ! kill -0 "$(cat "$VIBE_HOME/api.pid")" 2>/dev/null; then
  node scripts/service.mjs api node server/main.ts
fi
origin="${VIBE_PUBLIC_ORIGIN:-http://127.0.0.1:$VIBE_PORT}"
origin="${origin%/}"
wait_for_vibe_service api "http://127.0.0.1:$VIBE_PORT/vibe/api/health" -H "Host: ${origin#*://}"
echo "Vibe ${origin%/}/vibe/"
if [[ -f "$VIBE_HOME/access.txt" && -z "${VIBE_ADMIN_PASSWORD:-}" ]]; then echo "初始账号 $VIBE_HOME/access.txt"; fi
