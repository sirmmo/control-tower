#!/bin/sh
# Assembles a build of Control Tower into a folder (for the site, Wavedash and itch.io alike):
#   sh tools/assemble.sh <folder>
# the page, its code, the engine's modules, the game folder, the airport bundles, the world maps,
# the fonts and icons, and the achievements (their list and the openachievements library). The
# service worker is not copied: the site adds it (Pages workflow); the platforms do without.
set -e
cd "$(dirname "$0")/.."
out=${1:?usage: sh tools/assemble.sh <folder>}
mkdir -p "$out/vendor/opentower" "$out/vendor/openachievements" "$out/data"
cp -r index.html style.css manifest.webmanifest achievements.json icons js game airports fonts "$out/"
cp -r data/world "$out/data/"
cp DATA.md "$out/" 2>/dev/null || true
cp -r vendor/opentower/src vendor/opentower/LICENSE vendor/opentower/VERSION "$out/vendor/opentower/"
cp vendor/openachievements/openachievements.js vendor/openachievements/openachievements.wasm vendor/openachievements/LICENSE-MIT.txt vendor/openachievements/VERSION "$out/vendor/openachievements/"
# Not needed in a browser: the airports' definitions for the builder.
rm -f "$out/airports/airports.toml"
