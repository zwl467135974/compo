#!/usr/bin/env bash
# run-crops.sh — the T02 layout-crop batch: four crop projects, one
# generator pass, per-crop apply/render/archive, parsed batch instrument.
set -e
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-edphoto-t02"}
T="$REPO/corpus/editorial-image"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
export COMPO_MODELS="$REPO/models"
DATE=$(date +%Y-%m-%d)
V="$WORK/crops"
rm -rf "$V"; mkdir -p "$V" "$T/T02-crops/runs/$DATE"

NORM=$(ls "$T"/T01-normalize/runs/*/ 2>/dev/null | tail -1)
mkdir -p "$NORM"
for STEM in crew skyline; do
  mkdir -p "$NORM/$STEM"
  SRC=$(ls "$T"/T01-normalize/runs/*/$STEM/deliverable.jpg 2>/dev/null | tail -1)
  cp "$SRC" "$NORM/$STEM/deliverable.jpg"
done

node "$T/T02-crops/tools/gen-crops.mjs" "$NORM" "$V"

FAIL=0
for STEM in skyline-169 skyline-11 crew-169 crew-45; do
  DIR="$V/$STEM"
  cd "$DIR"
  node "$TSX" "$REPO/src/cli.ts" new . --width "$(node -e "console.log(JSON.parse(require('fs').readFileSync('spec.json','utf8')).W)")" --height "$(node -e "console.log(JSON.parse(require('fs').readFileSync('spec.json','utf8')).H)")" >/dev/null
  node "$TSX" "$REPO/src/cli.ts" apply . ops.json >/dev/null
  node "$TSX" "$REPO/src/cli.ts" render . -o deliverable.jpg --quality 95 >/dev/null
  test -f deliverable.jpg || { echo "NO DELIVERABLE for $STEM"; FAIL=1; }
  mkdir -p "$T/T02-crops/runs/$DATE/$STEM"
  cp deliverable.jpg spec.json manifest.json "$T/T02-crops/runs/$DATE/$STEM/" 2>/dev/null || true
done
[ "$FAIL" = "0" ] || exit 1

cd "$REPO"
if ! node corpus/editorial-image/T02-crops/accept/crops.mjs "$V" > "$T/T02-crops/runs/$DATE/verdict.json" 2> "$T/T02-crops/runs/$DATE/verdict.log"; then
cat "$T/T02-crops/runs/$DATE/verdict.log"; echo "INSTRUMENT CRASHED"; exit 1
fi
cat "$T/T02-crops/runs/$DATE/verdict.log"
node -e "const v=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); process.exit(v.pass?0:1)" "$T/T02-crops/runs/$DATE/verdict.json" && echo "T02 BATCH VERDICT: PASS" || echo "T02 BATCH VERDICT: FAIL"
