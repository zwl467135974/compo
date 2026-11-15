#!/usr/bin/env bash
# run-light.sh — the T03 光影重建 run.
set -e
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-retouch-t03"}
T="$REPO/corpus/product-retouch"
RAW="$T/materials/raw/raw-watch-dark.jpg"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
export COMPO_MODELS="$REPO/models"
DATE=$(date +%Y-%m-%d)
R="$WORK/run"
rm -rf "$R"; mkdir -p "$R/images" "$T/T03-light-rebuild/runs/$DATE"

cd "$R"
node "$TSX" "$REPO/src/cli.ts" new . --width 1290 --height 1290 >/dev/null
node "$T/T03-light-rebuild/tools/gen-light.mjs" "$RAW"
if ! node "$TSX" "$REPO/src/cli.ts" apply . ops.json; then echo "APPLY FAILED"; exit 1; fi
node "$TSX" "$REPO/src/cli.ts" render . -o deliverable.jpg --quality 95
test -f deliverable.jpg || { echo "NO DELIVERABLE"; exit 1; }

cp deliverable.jpg light-spec.json manifest.json "$T/T03-light-rebuild/runs/$DATE/" 2>/dev/null || true

cd "$REPO"
if ! node corpus/product-retouch/T03-light-rebuild/accept/light.mjs "$R" > "$T/T03-light-rebuild/runs/$DATE/verdict.json" 2> "$T/T03-light-rebuild/runs/$DATE/verdict.log"; then
cat "$T/T03-light-rebuild/runs/$DATE/verdict.log"; echo "INSTRUMENT CRASHED"; exit 1
fi
cat "$T/T03-light-rebuild/runs/$DATE/verdict.log"
node -e "const v=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); process.exit(v.pass?0:1)" "$T/T03-light-rebuild/runs/$DATE/verdict.json" && echo "T03 VERDICT: PASS" || echo "T03 VERDICT: FAIL"
