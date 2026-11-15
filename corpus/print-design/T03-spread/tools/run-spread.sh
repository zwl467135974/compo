#!/usr/bin/env bash
# run-spread.sh — the T03 画册跨页 run: gen → apply → render → accept,
# artifacts archived to runs/$DATE. usage: run-spread.sh
set -e
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-print-t03"}
T="$REPO/corpus/print-design"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
export COMPO_MODELS="$REPO/models"
DATE=$(date +%Y-%m-%d)
MAT="$T/materials/raw"
R="$WORK/run"
rm -rf "$R"; mkdir -p "$R/images" "$T/T03-spread/runs/$DATE"

echo "materials: $MAT"
cd "$R"
node "$TSX" "$REPO/src/cli.ts" new . --width 1784 --height 1276 >/dev/null
node "$T/T03-spread/tools/gen-spread.mjs" "$MAT"
sleep 1
if ! node "$TSX" "$REPO/src/cli.ts" apply . ops.json; then echo "APPLY FAILED"; exit 1; fi
node "$TSX" "$REPO/src/cli.ts" render . -o deliverable.jpg --quality 95
test -f deliverable.jpg || { echo "NO DELIVERABLE"; exit 1; }

cp deliverable.jpg spread-spec.json manifest.json "$T/T03-spread/runs/$DATE/" 2>/dev/null || true

cd "$REPO"
if ! node corpus/print-design/T03-spread/accept/spread.mjs "$R" > "$T/T03-spread/runs/$DATE/verdict.json" 2> "$T/T03-spread/runs/$DATE/verdict.log"; then
cat "$T/T03-spread/runs/$DATE/verdict.log"; echo "INSTRUMENT CRASHED"; exit 1
fi
cat "$T/T03-spread/runs/$DATE/verdict.log"
node -e "const v=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); process.exit(v.pass?0:1)" "$T/T03-spread/runs/$DATE/verdict.json" && echo "T03 VERDICT: PASS" || echo "T03 VERDICT: FAIL"
