#!/usr/bin/env bash
# run-callouts.sh — the T03 annotated-hero pipeline for one run
# usage: run-callouts.sh [variant]
set -e
RUN=${1:-standard}
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-t03ad"}
T="$REPO/corpus/ecommerce-ad-creatives/T03-callouts"
CLI="$REPO/src/cli.ts"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
R="$WORK/callouts-$RUN"
rm -rf "$R"; mkdir -p "$R"
cd "$R"
node "$TSX" "$CLI" new . --width 800 --height 800 >/dev/null
if [ "$RUN" = "variant" ]; then node "$T/tools/gen-callouts.mjs" variant; else node "$T/tools/gen-callouts.mjs"; fi
node "$TSX" "$CLI" apply . ops.json >/dev/null
node "$TSX" "$CLI" render . -o deliverable.jpg --quality 92 >/dev/null
test -f deliverable.jpg || { echo "NO DELIVERABLE ON DISK"; exit 1; }
cd "$REPO"
node corpus/ecommerce-ad-creatives/T03-callouts/accept/callouts.mjs "$R/deliverable.jpg" "$R" > "$R/verdict.json" 2>"$R/verdict.log" || true
tail -11 "$R/verdict.log"
