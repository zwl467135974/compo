#!/usr/bin/env bash
# run-ab2.sh — the T03 caption A/B batch: four variant projects, one
# generator pass, per-variant apply/render/archive, parsed batch verdict.
set -e
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-appstore-t03"}
T="$REPO/corpus/appstore-screenshots"
RAW="$T/materials/raw/raw-appshot-lake.jpg"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
export COMPO_MODELS="$REPO/models"
DATE=$(date +%Y-%m-%d)
V="$WORK/variants"
rm -rf "$V"; mkdir -p "$V" "$T/T03-caption-ab/runs/$DATE"

node "$T/T03-caption-ab/tools/gen-ab2.mjs" "$RAW" "$V"

FAIL=0
for STEM in a b c d; do
  DIR="$V/$STEM"
  cd "$DIR"
  node "$TSX" "$REPO/src/cli.ts" new . --width 1290 --height 2796 >/dev/null
  node "$TSX" "$REPO/src/cli.ts" apply . ops.json >/dev/null
  node "$TSX" "$REPO/src/cli.ts" render . -o deliverable.jpg --quality 95 >/dev/null
  test -f deliverable.jpg || { echo "NO DELIVERABLE for $STEM"; FAIL=1; }
  mkdir -p "$T/T03-caption-ab/runs/$DATE/$STEM"
  cp deliverable.jpg spec.json manifest.json "$T/T03-caption-ab/runs/$DATE/$STEM/" 2>/dev/null || true
done
[ "$FAIL" = "0" ] || exit 1

cd "$REPO"
if ! node corpus/appstore-screenshots/T03-caption-ab/accept/ab2.mjs "$V" > "$T/T03-caption-ab/runs/$DATE/verdict.json" 2> "$T/T03-caption-ab/runs/$DATE/verdict.log"; then
cat "$T/T03-caption-ab/runs/$DATE/verdict.log"; echo "INSTRUMENT CRASHED"; exit 1
fi
cat "$T/T03-caption-ab/runs/$DATE/verdict.log"
node -e "const v=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); process.exit(v.pass?0:1)" "$T/T03-caption-ab/runs/$DATE/verdict.json" && echo "T03 BATCH VERDICT: PASS" || echo "T03 BATCH VERDICT: FAIL"
