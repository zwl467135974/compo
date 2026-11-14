#!/usr/bin/env bash
# run-set.sh — the T02 device-size batch: four size projects, one
# generator pass, per-size apply/render/archive, then the parsed batch
# instrument.
set -e
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-appstore-t02"}
T="$REPO/corpus/appstore-screenshots"
RAW="$T/materials/raw/raw-appshot-lake.jpg"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
export COMPO_MODELS="$REPO/models"
DATE=$(date +%Y-%m-%d)
V="$WORK/variants"
rm -rf "$V"; mkdir -p "$V" "$T/T02-device-set/runs/$DATE"

node "$T/T02-device-set/tools/gen-set.mjs" "$RAW" "$V"

FAIL=0
for STEM in s69 s69b s65 ipad; do
  DIR="$V/$STEM"
  cd "$DIR"
  node "$TSX" "$REPO/src/cli.ts" new . --width "$(node -e "console.log(JSON.parse(require('fs').readFileSync('spec.json','utf8')).W)")" --height "$(node -e "console.log(JSON.parse(require('fs').readFileSync('spec.json','utf8')).H)")" >/dev/null
  node "$TSX" "$REPO/src/cli.ts" apply . ops.json >/dev/null
  node "$TSX" "$REPO/src/cli.ts" render . -o deliverable.jpg --quality 95 >/dev/null
  test -f deliverable.jpg || { echo "NO DELIVERABLE for $STEM"; FAIL=1; }
  mkdir -p "$T/T02-device-set/runs/$DATE/$STEM"
  cp deliverable.jpg spec.json manifest.json "$T/T02-device-set/runs/$DATE/$STEM/" 2>/dev/null || true
done
[ "$FAIL" = "0" ] || exit 1

cd "$REPO"
if ! node corpus/appstore-screenshots/T02-device-set/accept/set.mjs "$V" > "$T/T02-device-set/runs/$DATE/verdict.json" 2> "$T/T02-device-set/runs/$DATE/verdict.log"; then
cat "$T/T02-device-set/runs/$DATE/verdict.log"; echo "INSTRUMENT CRASHED"; exit 1
fi
cat "$T/T02-device-set/runs/$DATE/verdict.log"
node -e "const v=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); process.exit(v.pass?0:1)" "$T/T02-device-set/runs/$DATE/verdict.json" && echo "T02 BATCH VERDICT: PASS" || echo "T02 BATCH VERDICT: FAIL"
