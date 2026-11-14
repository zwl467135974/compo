#!/usr/bin/env bash
# run-admain.sh — the T01 ad-main pipeline for one run
# usage: run-admain.sh [variant]
set -e
RUN=${1:-standard}
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-t01ad"}
T="$REPO/corpus/ecommerce-ad-creatives/T01-admain"
CLI="$REPO/src/cli.ts"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
R="$WORK/admain-$RUN"
rm -rf "$R"; mkdir -p "$R"
cd "$R"
node "$TSX" "$CLI" new . --width 800 --height 800 >/dev/null
if [ "$RUN" = "variant" ]; then node "$T/tools/gen-admain.mjs" variant; else node "$T/tools/gen-admain.mjs"; fi
node "$TSX" "$CLI" apply . ops.json >/dev/null
node "$TSX" "$CLI" render . -o deliverable.jpg --quality 92 >/dev/null
test -f deliverable.jpg || { echo "NO DELIVERABLE ON DISK"; exit 1; }
cd "$REPO"
node corpus/ecommerce-ad-creatives/T01-admain/accept/admain.mjs "$R/deliverable.jpg" "$R" > "$R/verdict.json" 2>"$R/verdict.log" || true
tail -12 "$R/verdict.log"
