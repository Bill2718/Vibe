#!/bin/bash
set -euo pipefail
source_dir="$(cd "$(dirname "$0")/../tests/first-delivery-fixture" && pwd)"
destination="${1:?Provide a new destination directory}"
mkdir "$destination"
cp "$source_dir"/* "$destination/"
git -C "$destination" init -q -b main
git -C "$destination" add .
git -C "$destination" -c user.name='Vibe test' -c user.email='vibe@example.invalid' commit -qm 'Base work order fixture'
node "$destination/orders.test.mjs"
