#!/bin/bash
source "$(dirname "$0")/env.sh"
# The desktop and browser entries both import the generated editor module.
# A clean checkout may reuse dependencies without running npm's prepare hook.
npm run build:editor
start_db
run_service(){
  local label="$1" url="$2"
  shift 2
  if [ -f "$VIBE_HOME/$label.pid" ] && kill -0 "$(cat "$VIBE_HOME/$label.pid")" 2>/dev/null; then
    echo "$label 正在运行"
  else
    node scripts/service.mjs "$label" "$@"
  fi
  wait_for_vibe_service "$label" "$url"
}
if [ ! -e "$DSH_HOME/profiles/web/node_modules/@vibe/workbench" ]; then
  dsh plugin --profile web add "link:$PWD/plugin"
fi
run_service api "http://127.0.0.1:$VIBE_PORT/vibe/api/health" node server/main.ts
run_service web "http://127.0.0.1:$VIBE_WEB_PORT/vibe/api/health" dsh --profile web --no-open --host 127.0.0.1 --port "$VIBE_WEB_PORT"
echo "Vibe http://127.0.0.1:$VIBE_WEB_PORT/?vibe=1"
if [[ -f "$VIBE_HOME/access.txt" && -z "${VIBE_ADMIN_PASSWORD:-}" ]]; then echo "初始账号 $VIBE_HOME/access.txt"; fi
