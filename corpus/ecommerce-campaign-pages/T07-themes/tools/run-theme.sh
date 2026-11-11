#!/usr/bin/env bash
# run-theme.sh — the T07 theme-swap pipeline for one theme
# usage: run-theme.sh [b]   (default: a; b chains from a's deliverable)
set -e
RUN=${1:-a}
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-t07"}
T="$REPO/corpus/ecommerce-campaign-pages/T07-themes"
CLI="$REPO/src/cli.ts"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
R="$WORK/theme-$RUN"
rm -rf "$R"; mkdir -p "$R"
cd "$R"
node "$TSX" "$CLI" new . --width 750 --height 2134 >/dev/null
node "$T/tools/gen-theme.mjs" "$RUN"
node "$TSX" "$CLI" apply . ops.json >/dev/null
node "$TSX" "$CLI" render . -o deliverable.png >/dev/null
test -f deliverable.png || { echo "NO DELIVERABLE ON DISK"; exit 1; }
cd "$REPO"
if [ "$RUN" = "b" ]; then SRC="$WORK/theme-a/deliverable.png"; else SRC="$REPO/corpus/ecommerce-campaign-pages/T06-assembly/runs/2026-11-11/deliverable.png"; fi
node corpus/ecommerce-campaign-pages/T07-themes/accept/theme.mjs "$R/deliverable.png" "$R" "$SRC" > "$R/verdict.json" 2>"$R/verdict.log" || true
tail -9 "$R/verdict.log"
