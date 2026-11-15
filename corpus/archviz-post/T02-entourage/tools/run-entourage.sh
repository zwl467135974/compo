#!/usr/bin/env bash
# run-entourage.sh — the T02 前景叶幕框式合成 run: composed from the T01 deliverable.
set -e
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-archviz-t02"}
T="$REPO/corpus/archviz-post"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
export COMPO_MODELS="$REPO/models"
DATE=$(date +%Y-%m-%d)
R="$WORK/run"
rm -rf "$R"; mkdir -p "$R/images" "$T/T02-entourage/runs/$DATE"

SCENE=$(ls "$T"/T01-atmosphere/runs/*/deliverable.jpg 2>/dev/null | tail -1)
LEAVES="$T/materials/raw/raw-foliage-leaves.jpg"
echo "scene: $SCENE | foliage: $LEAVES"

cd "$R"
cp "$LEAVES" images/raw-foliage-leaves.jpg
node "$TSX" "$REPO/src/cli.ts" new . --width 1600 --height 1064 >/dev/null
node "$T/T02-entourage/tools/gen-entourage.mjs" "$SCENE"
if ! node "$TSX" "$REPO/src/cli.ts" apply . ops.json; then echo "APPLY FAILED"; exit 1; fi
node "$TSX" "$REPO/src/cli.ts" render . -o deliverable.jpg --quality 95
test -f deliverable.jpg || { echo "NO DELIVERABLE"; exit 1; }

cp deliverable.jpg entourage-spec.json manifest.json "$T/T02-entourage/runs/$DATE/" 2>/dev/null || true

cd "$REPO"
T01D=$(ls "$T"/T01-atmosphere/runs/*/deliverable.jpg 2>/dev/null | tail -1)
if ! node corpus/archviz-post/T02-entourage/accept/entourage.mjs "$R" "$T01D" > "$T/T02-entourage/runs/$DATE/verdict.json" 2> "$T/T02-entourage/runs/$DATE/verdict.log"; then
cat "$T/T02-entourage/runs/$DATE/verdict.log"; echo "INSTRUMENT CRASHED"; exit 1
fi
cat "$T/T02-entourage/runs/$DATE/verdict.log"
node -e "const v=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); process.exit(v.pass?0:1)" "$T/T02-entourage/runs/$DATE/verdict.json" && echo "T02 VERDICT: PASS" || echo "T02 VERDICT: FAIL"
