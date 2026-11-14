#!/usr/bin/env bash
# run-ab.sh — the T05 A/B variant batch: four variant projects, one
# generator pass, per-variant apply/render/archive, then the parsed batch
# instrument.
set -e
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-covers-t05"}
T="$REPO/corpus/creator-covers"
RAW="$T/materials/raw/raw-portrait-woman.jpg"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
export COMPO_MODELS="$REPO/models"
DATE=$(date +%Y-%m-%d)
V="$WORK/variants"
rm -rf "$V"; mkdir -p "$V" "$T/T05-ab-variants/runs/$DATE"

node "$T/T05-ab-variants/tools/gen-ab.mjs" "$RAW" "$V"

FAIL=0
for STEM in a b c d; do
  DIR="$V/$STEM"
  cd "$DIR"
  node "$TSX" "$REPO/src/cli.ts" new . --width 1920 --height 1080 >/dev/null
  node "$TSX" "$REPO/src/cli.ts" apply . ops.json >/dev/null
  node "$TSX" "$REPO/src/cli.ts" render . -o deliverable.jpg --quality 95 >/dev/null
  test -f deliverable.jpg || { echo "NO DELIVERABLE for $STEM"; FAIL=1; }
  mkdir -p "$T/T05-ab-variants/runs/$DATE/$STEM"
  cp deliverable.jpg spec.json manifest.json "$T/T05-ab-variants/runs/$DATE/$STEM/" 2>/dev/null || true
done
[ "$FAIL" = "0" ] || exit 1

cd "$REPO"
node corpus/creator-covers/T05-ab-variants/accept/ab.mjs "$V" > "$T/T05-ab-variants/runs/$DATE/verdict.json" 2> "$T/T05-ab-variants/runs/$DATE/verdict.log" |if ! node corpus/creator-covers/T05-ab-variants/accept/ab.mjs "$V" > "$T/T05-ab-variants/runs/$DATE/verdict.json" 2> "$T/T05-ab-variants/runs/$DATE/verdict.log"; then
cat "$T/T05-ab-variants/runs/$DATE/verdict.log"; echo "INSTRUMENT CRASHED"; exit 1
fi
cat "$T/T05-ab-variants/runs/$DATE/verdict.log"
node -e "const v=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); process.exit(v.pass?0:1)" "$T/T05-ab-variants/runs/$DATE/verdict.json" && echo "T05 BATCH VERDICT: PASS" || echo "T05 BATCH VERDICT: FAIL"
