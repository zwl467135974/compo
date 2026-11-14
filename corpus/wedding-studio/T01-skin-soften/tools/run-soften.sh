#!/usr/bin/env bash
# run-soften.sh — the T01 磨皮 run: frequency separate + masked soften.
set -e
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-wedding-t01"}
T="$REPO/corpus/wedding-studio"
RAW="$T/materials/raw/raw-groom.jpg"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
export COMPO_MODELS="$REPO/models"
DATE=$(date +%Y-%m-%d)
R="$WORK/run"
rm -rf "$R"; mkdir -p "$R/images" "$T/T01-skin-soften/runs/$DATE"

cd "$R"
node "$TSX" "$REPO/src/cli.ts" new . --width 1600 --height 2275 >/dev/null
node "$T/T01-skin-soften/tools/gen-soften.mjs" "$RAW"
if ! node "$TSX" "$REPO/src/cli.ts" apply . ops.json; then echo "APPLY FAILED"; exit 1; fi
node "$TSX" "$REPO/src/cli.ts" render . -o deliverable.jpg --quality 95
test -f deliverable.jpg || { echo "NO DELIVERABLE"; exit 1; }

cp deliverable.jpg soften-spec.json manifest.json "$T/T01-skin-soften/runs/$DATE/" 2>/dev/null || true

cd "$REPO"
if ! node corpus/wedding-studio/T01-skin-soften/accept/soften.mjs "$R" > "$T/T01-skin-soften/runs/$DATE/verdict.json" 2> "$T/T01-skin-soften/runs/$DATE/verdict.log"; then
cat "$T/T01-skin-soften/runs/$DATE/verdict.log"; echo "INSTRUMENT CRASHED"; exit 1
fi
cat "$T/T01-skin-soften/runs/$DATE/verdict.log"
node -e "const v=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); process.exit(v.pass?0:1)" "$T/T01-skin-soften/runs/$DATE/verdict.json" && echo "T01 VERDICT: PASS" || echo "T01 VERDICT: FAIL"
