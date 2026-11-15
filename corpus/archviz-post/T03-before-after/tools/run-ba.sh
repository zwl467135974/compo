#!/usr/bin/env bash
# run-ba.sh — the T03 before/after plate run: composed from the raw + the
# T02 composite.
set -e
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-archviz-t03"}
T="$REPO/corpus/archviz-post"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
export COMPO_MODELS="$REPO/models"
DATE=$(date +%Y-%m-%d)
R="$WORK/run"
rm -rf "$R"; mkdir -p "$R/images" "$T/T03-before-after/runs/$DATE"

RAW="$T/materials/raw/raw-villa-day.jpg"
COMP=$(ls "$T"/T02-entourage/runs/*/deliverable.jpg 2>/dev/null | tail -1)
echo "raw: $RAW | composed: $COMP"

cd "$R"
node "$TSX" "$REPO/src/cli.ts" new . --width 3200 --height 1100 >/dev/null
node "$T/T03-before-after/tools/gen-ba.mjs" "$RAW" "$COMP" "$R"
if ! node "$TSX" "$REPO/src/cli.ts" apply . ops.json; then echo "APPLY FAILED"; exit 1; fi
node "$TSX" "$REPO/src/cli.ts" render . -o deliverable.jpg --quality 95
test -f deliverable.jpg || { echo "NO DELIVERABLE"; exit 1; }

cp deliverable.jpg ba-spec.json manifest.json "$T/T03-before-after/runs/$DATE/" 2>/dev/null || true

cd "$REPO"
if ! node corpus/archviz-post/T03-before-after/accept/ba.mjs "$R" > "$T/T03-before-after/runs/$DATE/verdict.json" 2> "$T/T03-before-after/runs/$DATE/verdict.log"; then
cat "$T/T03-before-after/runs/$DATE/verdict.log"; echo "INSTRUMENT CRASHED"; exit 1
fi
cat "$T/T03-before-after/runs/$DATE/verdict.log"
node -e "const v=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); process.exit(v.pass?0:1)" "$T/T03-before-after/runs/$DATE/verdict.json" && echo "T03 VERDICT: PASS" || echo "T03 VERDICT: FAIL"
