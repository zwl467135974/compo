#!/usr/bin/env bash
# run-poster.sh — the T01 全出血海报 run: gen → apply → render → accept,
# artifacts archived to runs/$DATE. usage: run-poster.sh
set -e
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-print-t01"}
T="$REPO/corpus/print-design"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
export COMPO_MODELS="$REPO/models"
DATE=$(date +%Y-%m-%d)
MAT="$T/materials/raw"
R="$WORK/run"
rm -rf "$R"; mkdir -p "$R/images" "$T/T01-poster/runs/$DATE"

echo "materials: $MAT"
cd "$R"
node "$TSX" "$REPO/src/cli.ts" new . --width 1276 --height 1790 >/dev/null
node "$T/T01-poster/tools/gen-poster.mjs" "$MAT"
if ! node "$TSX" "$REPO/src/cli.ts" apply . ops.json; then echo "APPLY FAILED"; exit 1; fi
node "$TSX" "$REPO/src/cli.ts" render . -o deliverable.jpg --quality 95
test -f deliverable.jpg || { echo "NO DELIVERABLE"; exit 1; }

cp deliverable.jpg poster-spec.json manifest.json "$T/T01-poster/runs/$DATE/" 2>/dev/null || true

cd "$REPO"
if ! node corpus/print-design/T01-poster/accept/poster.mjs "$R" > "$T/T01-poster/runs/$DATE/verdict.json" 2> "$T/T01-poster/runs/$DATE/verdict.log"; then
cat "$T/T01-poster/runs/$DATE/verdict.log"; echo "INSTRUMENT CRASHED"; exit 1
fi
cat "$T/T01-poster/runs/$DATE/verdict.log"
node -e "const v=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); process.exit(v.pass?0:1)" "$T/T01-poster/runs/$DATE/verdict.json" && echo "T01 VERDICT: PASS" || echo "T01 VERDICT: FAIL"
