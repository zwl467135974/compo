#!/usr/bin/env bash
# run-grid.sh — the T03 category-grid pipeline for one rung
# usage: run-grid.sh <compose|draw>
set -e
RUNG=${1:-compose}
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-t03"}
T="$REPO/corpus/ecommerce-campaign-pages/T03-categorygrid"
CLI="$REPO/src/cli.ts"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
R="$WORK/grid-$RUNG"
rm -rf "$R"; mkdir -p "$R"
cd "$R"
node "$TSX" "$CLI" new . --width 750 --height 390 >/dev/null
node "$T/tools/gen-grid.mjs" "$RUNG"
node "$TSX" "$CLI" apply . ops.json >/dev/null
node "$TSX" "$CLI" render . -o deliverable.png >/dev/null
test -f deliverable.png || { echo "NO DELIVERABLE ON DISK"; exit 1; }
cd "$REPO"
node corpus/ecommerce-campaign-pages/T03-categorygrid/accept/grid.mjs "$R/deliverable.png" "$R" > "$R/verdict.json" 2>"$R/verdict.log" || true
tail -12 "$R/verdict.log"
