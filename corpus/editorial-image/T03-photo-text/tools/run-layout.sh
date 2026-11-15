#!/usr/bin/env bash
# run-layout.sh — the T03 图文版式 run: composed from the normalized skyline.
set -e
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-edphoto-t03"}
T="$REPO/corpus/editorial-image"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
export COMPO_MODELS="$REPO/models"
DATE=$(date +%Y-%m-%d)
R="$WORK/run"
rm -rf "$R"; mkdir -p "$R/images" "$T/T03-photo-text/runs/$DATE"

SRC=$(ls "$T"/T01-normalize/runs/*/skyline/deliverable.jpg 2>/dev/null | tail -1)
echo "input: $SRC"

cd "$R"
node "$TSX" "$REPO/src/cli.ts" new . --width 1200 --height 800 >/dev/null
node "$T/T03-photo-text/tools/gen-layout.mjs" "$SRC"
if ! node "$TSX" "$REPO/src/cli.ts" apply . ops.json; then echo "APPLY FAILED"; exit 1; fi
node "$TSX" "$REPO/src/cli.ts" render . -o deliverable.jpg --quality 95
test -f deliverable.jpg || { echo "NO DELIVERABLE"; exit 1; }

cp deliverable.jpg layout-spec.json manifest.json "$T/T03-photo-text/runs/$DATE/" 2>/dev/null || true

cd "$REPO"
if ! node corpus/editorial-image/T03-photo-text/accept/layout.mjs "$R" > "$T/T03-photo-text/runs/$DATE/verdict.json" 2> "$T/T03-photo-text/runs/$DATE/verdict.log"; then
cat "$T/T03-photo-text/runs/$DATE/verdict.log"; echo "INSTRUMENT CRASHED"; exit 1
fi
cat "$T/T03-photo-text/runs/$DATE/verdict.log"
node -e "const v=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); process.exit(v.pass?0:1)" "$T/T03-photo-text/runs/$DATE/verdict.json" && echo "T03 VERDICT: PASS" || echo "T03 VERDICT: FAIL"
