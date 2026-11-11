#!/usr/bin/env bash
# run-page.sh — the T06 full-page assembly pipeline
set -e
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-t06"}
T="$REPO/corpus/ecommerce-campaign-pages/T06-assembly"
CLI="$REPO/src/cli.ts"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
R="$WORK/page"
rm -rf "$R"; mkdir -p "$R"
cd "$R"
node "$TSX" "$CLI" new . --width 750 --height 2134 >/dev/null
node "$T/tools/gen-page.mjs"
node "$TSX" "$CLI" apply . ops.json >/dev/null
node "$TSX" "$CLI" render . -o deliverable.png >/dev/null
test -f deliverable.png || { echo "NO DELIVERABLE ON DISK"; exit 1; }
cd "$REPO"
node corpus/ecommerce-campaign-pages/T06-assembly/accept/page.mjs "$R/deliverable.png" "$R" > "$R/verdict.json" 2>"$R/verdict.log" || true
tail -10 "$R/verdict.log"
