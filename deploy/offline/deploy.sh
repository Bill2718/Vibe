#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
command -v python3 >/dev/null || { echo '部署机需要 Python 3.8+，无需 pip 或第三方库。' >&2; exit 1; }
exec python3 -I ./deploy.py "$@"
