#!/usr/bin/env bash
# run-ratios.sh — the T04 multi-ratio batch: three variant projects under a
# temp root, one generator pass, per-variant apply/render/archive, then the
# batch instrument.
set -e
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-covers-t04"}
T="$REPO/corpus/creator-covers"
RAW="$T/materials/raw/raw-mountain-lake.jpg"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
export COMPO_MODELS="$REPO/models"
DATE=$(date +%Y-%m-%d)
V="$WORK/variants"
rm -rf "$V"; mkdir -p "$V" "$T/T04-cover-ratios/runs/$DATE"

node "$T/T04-cover-ratios/tools/gen-ratios.mjs" "$RAW" "$V"

FAIL=0
for STEM in wide square vertical; do
  DIR="$V/$STEM"
  cd "$DIR"
  node "$TSX" "$REPO/src/cli.ts" new . --width "$(node -e "console.log(JSON.parse(require('fs').readFileSync('spec.json','utf8')).W)")" --height "$(node -e "console.log(JSON.parse(require('fs').readFileSync('spec.json','utf8')).H)")" >/dev/null
  node "$TSX" "$REPO/src/cli.ts" apply . ops.json >/dev/null
  node "$TSX" "$REPO/src/cli.ts" render . -o deliverable.jpg --quality 95 >/dev/null
  test -f deliverable.jpg || { echo "NO DELIVERABLE for $STEM"; FAIL=1; }
  mkdir -p "$T/T04-cover-ratios/runs/$DATE/$STEM"
  cp deliverable.jpg spec.json manifest.json "$T/T04-cover-ratios/runs/$DATE/$STEM/" 2>/dev/null || true
done
[ "$FAIL" = "0" ] || exit 1

cd "$REPO"
node corpus/creator-covers/T04-cover-ratios/accept/ratios.mjs "$V" > "$T/T04-cover-ratios/runs/$DATE/verdict.json" 2> "$T/T04-cover-ratios/runs/$DATE/verdict.log"
cat "$T/T04-cover-ratios/runs/$DATE/verdict.log"
node -e "const v=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); process.exit(v.pass?0:1)" "$T/T04-cover-ratios/runs/$DATE/verdict.json" && echo "T04 BATCH VERDICT: PASS" || echo "T04 BATCH VERDICT: FAIL"
