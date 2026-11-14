#!/usr/bin/env bash
# run-spread.sh — the T03 album-spread run: composed from the T02-toned set.
set -e
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-wedding-t03"}
T="$REPO/corpus/wedding-studio"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
export COMPO_MODELS="$REPO/models"
DATE=$(date +%Y-%m-%d)
R="$WORK/run"
rm -rf "$R"; mkdir -p "$R/images" "$T/T03-album-spread/runs/$DATE"

GROOM="$T/T02-tone-set/runs/$DATE/groom/deliverable.jpg"
BEACH="$T/T02-tone-set/runs/$DATE/beach/deliverable.jpg"
test -f "$GROOM" || GROOM=$(ls "$T"/T02-tone-set/runs/*/groom/deliverable.jpg 2>/dev/null | tail -1)
test -f "$BEACH" || BEACH=$(ls "$T"/T02-tone-set/runs/*/beach/deliverable.jpg 2>/dev/null | tail -1)
echo "inputs: $GROOM + $BEACH"

cd "$R"
node "$TSX" "$REPO/src/cli.ts" new . --width 3000 --height 1500 >/dev/null
node "$T/T03-album-spread/tools/gen-spread.mjs" "$GROOM" "$BEACH"
if ! node "$TSX" "$REPO/src/cli.ts" apply . ops.json; then echo "APPLY FAILED"; exit 1; fi
node "$TSX" "$REPO/src/cli.ts" render . -o deliverable.jpg --quality 95
test -f deliverable.jpg || { echo "NO DELIVERABLE"; exit 1; }

cp deliverable.jpg spread-spec.json manifest.json "$T/T03-album-spread/runs/$DATE/" 2>/dev/null || true

cd "$REPO"
if ! node corpus/wedding-studio/T03-album-spread/accept/spread.mjs "$R" > "$T/T03-album-spread/runs/$DATE/verdict.json" 2> "$T/T03-album-spread/runs/$DATE/verdict.log"; then
cat "$T/T03-album-spread/runs/$DATE/verdict.log"; echo "INSTRUMENT CRASHED"; exit 1
fi
cat "$T/T03-album-spread/runs/$DATE/verdict.log"
node -e "const v=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); process.exit(v.pass?0:1)" "$T/T03-album-spread/runs/$DATE/verdict.json" && echo "T03 VERDICT: PASS" || echo "T03 VERDICT: FAIL"
