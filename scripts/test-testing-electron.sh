#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
# The host executable is Electron. Test subprocesses must launch standalone Node.
desktop="${VIBE_DESKTOP:-/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness}"
ELECTRON_RUN_AS_NODE=1 "$desktop" tests/testing-session.mjs
