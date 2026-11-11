#!/usr/bin/env bash
# run-cd.sh — the T05 countdown pipeline for one run
# usage: run-cd.sh [variant]
set -e
RUN=${1:-standard}
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-t05"}
T="$REPO/corpus/ecommerce-campaign-pages/T05-countdown"
CLI="$REPO/src/cli.ts"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
R="$WORK/cd-$RUN"
rm -rf "$R"; mkdir -p "$R"
cd "$R"
node "$TSX" "$CLI" new . --width 750 --height 300 >/dev/null
if [ "$RUN" = "variant" ]; then node "$T/tools/gen-cd.mjs" variant; else node "$T/tools/gen-cd.mjs"; fi
node "$TSX" "$CLI" apply . ops.json >/dev/null
node "$TSX" "$CLI" render . -o deliverable.png >/dev/null
test -f deliverable.png || { echo "NO DELIVERABLE ON DISK"; exit 1; }
cd "$REPO"
node corpus/ecommerce-campaign-pages/T05-countdown/accept/countdown.mjs "$R/deliverable.png" "$R" > "$R/verdict.json" 2>"$R/verdict.log" || true
tail -13 "$R/verdict.log"
