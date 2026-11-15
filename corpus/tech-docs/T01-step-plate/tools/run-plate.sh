#!/usr/bin/env bash
# run-plate.sh — the T01 step-plate run: composed from the three stage
# materials.
set -e
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-docs-t01"}
T="$REPO/corpus/tech-docs"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
export COMPO_MODELS="$REPO/models"
DATE=$(date +%Y-%m-%d)
R="$WORK/run"
rm -rf "$R"; mkdir -p "$R" "$T/T01-step-plate/runs/$DATE"

cd "$R"
node "$TSX" "$REPO/src/cli.ts" new . --width 3000 --height 1600 >/dev/null
node "$T/T01-step-plate/tools/gen-plate.mjs" \
  "$T/materials/raw/raw-watch-dark.jpg" \
  "$T/materials/raw/step2-cutout.jpg" \
  "$T/materials/raw/step3-final.jpg" \
  "$R"
if ! node "$TSX" "$REPO/src/cli.ts" apply . ops.json; then echo "APPLY FAILED"; exit 1; fi
node "$TSX" "$REPO/src/cli.ts" render . -o deliverable.jpg --quality 95
test -f deliverable.jpg || { echo "NO DELIVERABLE"; exit 1; }

cp deliverable.jpg plate-spec.json manifest.json "$T/T01-step-plate/runs/$DATE/" 2>/dev/null || true

cd "$REPO"
if ! node corpus/tech-docs/T01-step-plate/accept/plate.mjs "$R" > "$T/T01-step-plate/runs/$DATE/verdict.json" 2> "$T/T01-step-plate/runs/$DATE/verdict.log"; then
cat "$T/T01-step-plate/runs/$DATE/verdict.log"; echo "INSTRUMENT CRASHED"; exit 1
fi
cat "$T/T01-step-plate/runs/$DATE/verdict.log"
node -e "const v=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); process.exit(v.pass?0:1)" "$T/T01-step-plate/runs/$DATE/verdict.json" && echo "T01 VERDICT: PASS" || echo "T01 VERDICT: FAIL"
