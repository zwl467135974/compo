#!/usr/bin/env bash
# run-white.sh — the T01 白底图 run.
set -e
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-retouch-t01"}
T="$REPO/corpus/product-retouch"
RAW="$T/materials/raw/raw-sneaker-studio.jpg"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
export COMPO_MODELS="$REPO/models"
DATE=$(date +%Y-%m-%d)
R="$WORK/run"
rm -rf "$R"; mkdir -p "$R/images" "$T/T01-white-bg/runs/$DATE"

cd "$R"
node "$TSX" "$REPO/src/cli.ts" new . --width 1600 --height 2000 >/dev/null
node "$T/T01-white-bg/tools/gen-white.mjs" "$RAW"
if ! node "$TSX" "$REPO/src/cli.ts" apply . ops.json; then echo "APPLY FAILED"; exit 1; fi
node "$TSX" "$REPO/src/cli.ts" render . -o deliverable.jpg --quality 95
test -f deliverable.jpg || { echo "NO DELIVERABLE"; exit 1; }

cp deliverable.jpg white-spec.json manifest.json images/protect-mask.png "$T/T01-white-bg/runs/$DATE/" 2>/dev/null || true

cd "$REPO"
if ! node corpus/product-retouch/T01-white-bg/accept/white.mjs "$R" > "$T/T01-white-bg/runs/$DATE/verdict.json" 2> "$T/T01-white-bg/runs/$DATE/verdict.log"; then
cat "$T/T01-white-bg/runs/$DATE/verdict.log"; echo "INSTRUMENT CRASHED"; exit 1
fi
cat "$T/T01-white-bg/runs/$DATE/verdict.log"
node -e "const v=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); process.exit(v.pass?0:1)" "$T/T01-white-bg/runs/$DATE/verdict.json" && echo "T01 VERDICT: PASS" || echo "T01 VERDICT: FAIL"
