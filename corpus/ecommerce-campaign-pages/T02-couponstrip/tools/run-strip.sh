#!/usr/bin/env bash
# run-strip.sh — the T02 coupon-strip pipeline for one rung
# usage: run-strip.sh <draw|compose>
set -e
RUNG=${1:-draw}
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-t02"}
T="$REPO/corpus/ecommerce-campaign-pages/T02-couponstrip"
CLI="$REPO/src/cli.ts"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
R="$WORK/strip-$RUNG"
rm -rf "$R"; mkdir -p "$R"
cd "$R"
node "$TSX" "$CLI" new . --width 750 --height 240 >/dev/null
node "$T/tools/gen-strip.mjs" "$RUNG"
node "$TSX" "$CLI" apply . ops.json >/dev/null
node "$TSX" "$CLI" render . -o deliverable.png >/dev/null
test -f deliverable.png || { echo "NO DELIVERABLE ON DISK"; exit 1; }
cd "$REPO"
node corpus/ecommerce-campaign-pages/T02-couponstrip/accept/strip.mjs "$R/deliverable.png" "$R" > "$R/verdict.json" 2>"$R/verdict.log" || true
tail -4 "$R/verdict.log"
