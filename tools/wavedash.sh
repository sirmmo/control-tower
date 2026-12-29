#!/bin/sh
# Builds Control Tower for Wavedash (https://wavedash.com) and uploads it as a new build:
#   sh tools/wavedash.sh [control-tower]
# wavedash.toml (at the root) says where: _wavedash/, filled here the way the Pages workflow
# assembles the site (index.html, style.css, the manifest and icons, achievements.json, js/, game/,
# airports/, data/world, fonts/, vendor/opentower/src and vendor/openachievements; no tests, tools, store art or docs, nor sw.js: there the game is not installed as an app). itch.io
# takes at most 1,000 files and 1 GB: the build must stay under MAX_FILES (900) and MAX_MB (500).
# With the `wavedash` CLI on PATH it then runs `wavedash build push` (WAVEDASH_TOKEN from the
# environment); without it, or with WAVEDASH_DRY_RUN=1, it only says what it would push.
# The build id the CLI
# prints ("Build ID: <id>") goes to $WAVEDASH_BUILD_ID_FILE (if set) and, in GitHub Actions, to
# $GITHUB_OUTPUT as build_id; WAVEDASH_PUBLISH=1 then publishes it (`wavedash publish <id> --yes`,
# retried while Wavedash still processes the build; WAVEDASH_SUMMARY is the release summary if set).
# The game id: WAVEDASH_GAME_ID_CONTROL_TOWER or WAVEDASH_GAME_ID,
# else game_id in wavedash.toml.
set -e
cd "$(dirname "$0")/.."
GAMES="control-tower"
only=${1:-all}
case " all $GAMES " in
  *" $only "*) only=control-tower ;;
  *) echo "unknown game '$only': control-tower (the only one), or all" >&2; exit 2 ;;
esac

MAX_FILES=${MAX_FILES:-900}
MAX_MB=${MAX_MB:-500}

# Every relative path the build's pages and scripts name must be in it; none may start at /; and
# it must hold no more than MAX_FILES files and MAX_MB megabytes.
check() {
  b=$1
  [ -f "$b/index.html" ] || { echo "$b/index.html is missing" >&2; exit 1; }
  files=$(find "$b" -type f | wc -l | tr -d ' ')
  echo "$b: $files files (at most $MAX_FILES)"
  [ "$files" -le "$MAX_FILES" ] || { echo "$b has $files files, more than $MAX_FILES (itch.io takes at most 1,000)" >&2; exit 1; }
  mb=$(du -sm "$b" | cut -f1)
  echo "$b: $mb MB (at most $MAX_MB)"
  [ "$mb" -le "$MAX_MB" ] || { echo "$b is $mb MB, more than $MAX_MB" >&2; exit 1; }
  bad=$(find "$b" -type f \( -name '*.html' -o -name '*.js' -o -name '*.css' \) ! -path '*/vendor/*' ! -name '*.min.js' |
    while read -r f; do
      d=$(dirname "$f")
      { grep -oE '(src|href)="[^"]*"' "$f" | sed -E 's/^(src|href)="//; s/"$//'
        grep -oE "(from|import\\() *['\"]\\.{1,2}/[^'\"]*['\"]" "$f" | sed -E "s/^(from|import\\() *['\"]//; s/['\"]\$//"
      } | while read -r r; do
        case $r in '' | '#'* | *'://'* | '//'* | data:* | mailto:* | javascript:* | *'$'* | *'{'*) continue ;; /*) echo "$f: $r starts at /"; continue ;; esac
        p=${r%%[?#]*}
        [ -z "$p" ] || [ -e "$d/$p" ] || echo "$f: $r is not in the build"
      done
    done)
  [ -z "$bad" ] || { echo "$bad" >&2; exit 1; }
}

# The variable that holds a game's id, and the id: game_id <game> <folder of its wavedash.toml>.
id_var() { echo "WAVEDASH_GAME_ID_$(echo "$1" | tr 'a-z-' 'A-Z_')"; }
game_id() {
  eval "id=\${$(id_var "$1"):-}"
  [ -n "$id" ] || [ "$only" = all ] || id=${WAVEDASH_GAME_ID:-}
  [ -n "$id" ] || id=$(sed -n 's/^game_id *= *"\([^"]*\)".*/\1/p' "$2/wavedash.toml")
  echo "$id"
}

# Uploads one build: push <game> <folder of its wavedash.toml> <its upload_dir>.
push() {
  slug=$1 conf=$2 build=$3
  check "$build"
  id=$(game_id "$slug" "$conf")
  msg=${WAVEDASH_MESSAGE:-"$slug $(git rev-parse --short HEAD 2>/dev/null || echo local)"}
  size=$(du -sh "$build" | cut -f1)
  if command -v wavedash >/dev/null 2>&1 && [ -z "${WAVEDASH_DRY_RUN:-}" ]; then
    case $id in '' | SET-ME) echo "$slug: no Wavedash game id: set $(id_var "$slug") or game_id in $conf/wavedash.toml" >&2; exit 1 ;; esac
    [ -n "${WAVEDASH_TOKEN:-}" ] || echo "$slug: WAVEDASH_TOKEN is not set; the CLI uses its own login, if any" >&2
    echo "$slug: pushing $build ($size) to Wavedash game $id"
    log=$(mktemp)
    # (Not piped through tee: sh has no pipefail, and a failed upload must fail the script.)
    if ! (cd "$conf" && WAVEDASH_GAME_ID=$id wavedash build push -m "$msg") > "$log" 2>&1; then
      cat "$log"; rm -f "$log"; echo "$slug: wavedash build push failed" >&2; exit 1
    fi
    cat "$log"
    # The CLI prints "Build ID: <id>" once the upload is done (docs.wavedash.com/tutorials/ci-cd).
    bid=$(sed 's/\x1b\[[0-9;]*m//g' "$log" | sed -n 's/^ *Build ID: *\([A-Za-z0-9_-]*\).*/\1/p' | tail -n 1)
    rm -f "$log"
    [ -n "$bid" ] || { echo "$slug: no 'Build ID:' line in the CLI's output" >&2; exit 1; }
    echo "$slug: build $bid"
    [ -z "${WAVEDASH_BUILD_ID_FILE:-}" ] || echo "$bid" >> "$WAVEDASH_BUILD_ID_FILE"
    [ -z "${GITHUB_OUTPUT:-}" ] || echo "build_id=$bid" >> "$GITHUB_OUTPUT"
    published=no
    if [ "${WAVEDASH_PUBLISH:-0}" = 1 ] || [ "${WAVEDASH_PUBLISH:-}" = true ]; then
      echo "$slug: publishing build $bid"
      # Wavedash processes a build after the upload: "Only completed builds can be published" until
      # then. Retry every 20 s for up to WAVEDASH_PUBLISH_WAIT seconds (default 15 minutes).
      waited=0; limit=${WAVEDASH_PUBLISH_WAIT:-900}
      while :; do
        if [ -n "${WAVEDASH_SUMMARY:-}" ]; then
          out=$(cd "$conf" && WAVEDASH_GAME_ID=$id wavedash publish "$bid" --summary "$WAVEDASH_SUMMARY" --yes 2>&1) && rc=0 || rc=$?
        else
          out=$(cd "$conf" && WAVEDASH_GAME_ID=$id wavedash publish "$bid" --yes 2>&1) && rc=0 || rc=$?
        fi
        echo "$out"
        [ "$rc" = 0 ] && break
        if echo "$out" | grep -q -i "only completed builds" && [ "$waited" -lt "$limit" ]; then
          echo "$slug: build $bid still processing, retrying in 20 s ($waited s so far)"
          sleep 20; waited=$((waited + 20))
          continue
        fi
        exit "$rc"
      done
      published=yes
    fi
    [ -z "${GITHUB_STEP_SUMMARY:-}" ] || echo "- $slug: Wavedash build $bid (published: $published)" >> "$GITHUB_STEP_SUMMARY"
  else
    echo "$slug: would push $build ($size) to Wavedash game ${id:-SET-ME}: cd $conf && wavedash build push -m \"$msg\""
    if [ "${WAVEDASH_PUBLISH:-0}" = 1 ] || [ "${WAVEDASH_PUBLISH:-}" = true ]; then
      echo "$slug: then would publish it: wavedash publish <BUILD_ID> --yes"
    fi
  fi
}

rm -rf _wavedash
mkdir _wavedash
sh tools/assemble.sh _wavedash
push control-tower . _wavedash
