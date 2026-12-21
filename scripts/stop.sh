#!/bin/bash
source "$(dirname "$0")/env.sh"
for name in web api; do
  file="$VIBE_HOME/$name.pid"
  if [ -f "$file" ]; then
    pid=$(cat "$file")
    if ps -p "$pid" -o command= | grep -Eq 'server/main.ts|dsh .*--profile web'; then
      kill "$pid"
      for try in {1..60}; do kill -0 "$pid" 2>/dev/null || break; sleep 0.1; done
    fi
    rm "$file"
  fi
done
if pg_ctl -D "$pgdir" status >/dev/null 2>&1; then
  pg_ctl -D "$pgdir" -w stop
  if vibe_private_socket "$PGHOST"; then rmdir "$PGHOST"; fi
fi
