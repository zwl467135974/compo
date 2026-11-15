#!/usr/bin/env bash
# run-themes.sh — the T03 theme A/B batch: two theme projects, one
# generator pass, per-theme apply/render/archive, parsed batch instrument.
set -e
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-docs-t03"}
T="$REPO/corpus/tech-docs"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
export COMPO_MODELS="$REPO/models"
DATE=$(date +%Y-%m-%d)
V="$WORK/themes"
rm -rf "$V"; mkdir -p "$V" "$T/T03-theme-ab/runs/$DATE"

node "$T/T03-theme-ab/tools/gen-themes.mjs" \
  "$T/materials/raw/raw-watch-dark.jpg" \
  "$T/materials/raw/step2-cutout.jpg" \
  "$T/materials/raw/step3-final.jpg" \
  "$V"

FAIL=0
for STEM in light dark; do
  DIR="$V/$STEM"
  cd "$DIR"
  node "$TSX" "$REPO/src/cli.ts" new . --width 3000 --height 1600 >/dev/null
  node "$TSX" "$REPO/src/cli.ts" apply . ops.json >/dev/null
  node "$TSX" "$REPO/src/cli.ts" render . -o deliverable.jpg --quality 95 >/dev/null
  test -f deliverable.jpg || { echo "NO DELIVERABLE for $STEM"; FAIL=1; }
  mkdir -p "$T/T03-theme-ab/runs/$DATE/$STEM"
  cp deliverable.jpg spec.json manifest.json "$T/T03-theme-ab/runs/$DATE/$STEM/" 2>/dev/null || true
done
[ "$FAIL" = "0" ] || exit 1

cd "$REPO"
if ! node corpus/tech-docs/T03-theme-ab/accept/themes.mjs "$V" > "$T/T03-theme-ab/runs/$DATE/verdict.json" 2> "$T/T03-theme-ab/runs/$DATE/verdict.log"; then
cat "$T/T03-theme-ab/runs/$DATE/verdict.log"; echo "INSTRUMENT CRASHED"; exit 1
fi
cat "$T/T03-theme-ab/runs/$DATE/verdict.log"
node -e "const v=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); process.exit(v.pass?0:1)" "$T/T03-theme-ab/runs/$DATE/verdict.json" && echo "T03 BATCH VERDICT: PASS" || echo "T03 BATCH VERDICT: FAIL"
