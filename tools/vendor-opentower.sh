#!/bin/sh
# Copies the OpenTower engine (https://github.com/sirmmo/opentower) into vendor/opentower/: its
# modules (src/), the simulator, the checker and the importer (tools/), its licence; and notes the
# version and commit in vendor/opentower/VERSION.
#   sh tools/vendor-opentower.sh [path to an opentower checkout]   (default: ../opentower, or $OPENTOWER)
# Control Tower changes nothing in vendor/: change the engine there, and copy it again.
set -e
cd "$(dirname "$0")/.."
src=${1:-${OPENTOWER:-../opentower}}
[ -f "$src/src/sim.js" ] || { echo "no OpenTower checkout at $src" >&2; exit 1; }
dst=vendor/opentower
rm -rf "$dst"
mkdir -p "$dst/tools"
cp -r "$src/src" "$dst/"
cp "$src/LICENSE" "$src/package.json" "$dst/"
for f in simulate.mjs check.mjs import.mjs; do [ -f "$src/tools/$f" ] && cp "$src/tools/$f" "$dst/tools/"; done
version=$(sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' "$src/package.json")
commit=$(git -C "$src" rev-parse --short=12 HEAD 2>/dev/null || echo unknown)
dirty=$(git -C "$src" status --porcelain --untracked-files=no 2>/dev/null | grep -q . && echo " (with uncommitted changes)" || true)
printf 'opentower %s\ncommit %s%s\ncopied %s by tools/vendor-opentower.sh\n' "$version" "$commit" "$dirty" "$(date -u +%Y-%m-%d)" > "$dst/VERSION"
cat "$dst/VERSION"
