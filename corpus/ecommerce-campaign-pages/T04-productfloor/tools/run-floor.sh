#!/usr/bin/env bash
# run-floor.sh — the T04 product-floor pipeline for one run
# usage: run-floor.sh [variant]
set -e
RUN=${1:-standard}
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-t04"}
T="$REPO/corpus/ecommerce-campaign-pages/T04-productfloor"
CLI="$REPO/src/cli.ts"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
R="$WORK/floor-$RUN"
rm -rf "$R"; mkdir -p "$R"
cd "$R"
node "$TSX" "$CLI" new . --width 750 --height 544 >/dev/null
if [ "$RUN" = "variant" ]; then node "$T/tools/gen-floor.mjs" variant; else node "$T/tools/gen-floor.mjs"; fi
node "$TSX" "$CLI" apply . ops.json >/dev/null
node "$TSX" "$CLI" render . -o deliverable.png >/dev/null
test -f deliverable.png || { echo "NO DELIVERABLE ON DISK"; exit 1; }
cd "$REPO"
node corpus/ecommerce-campaign-pages/T04-productfloor/accept/floor.mjs "$R/deliverable.png" "$R" > "$R/verdict.json" 2>"$R/verdict.log" || true
tail -14 "$R/verdict.log"
