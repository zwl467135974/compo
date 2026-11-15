#!/usr/bin/env bash
# run-norm.sh — the T01 normalize batch: two photo projects, one
# generator pass, per-photo apply/render/archive, parsed batch instrument.
set -e
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-edphoto-t01"}
T="$REPO/corpus/editorial-image"
export T_DIR="$T"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
export COMPO_MODELS="$REPO/models"
DATE=$(date +%Y-%m-%d)
P="$WORK/photos"
rm -rf "$P"; mkdir -p "$P" "$T/T01-normalize/runs/$DATE"

node "$T/T01-normalize/tools/gen-norm.mjs" "$P"

FAIL=0
for STEM in crew skyline; do
  DIR="$P/$STEM"
  cd "$DIR"
  node "$TSX" "$REPO/src/cli.ts" new . --width 1600 --height 900 >/dev/null
  node "$TSX" "$REPO/src/cli.ts" apply . ops.json >/dev/null
  node "$TSX" "$REPO/src/cli.ts" render . -o deliverable.jpg --quality 95 >/dev/null
  test -f deliverable.jpg || { echo "NO DELIVERABLE for $STEM"; FAIL=1; }
  mkdir -p "$T/T01-normalize/runs/$DATE/$STEM"
  cp deliverable.jpg spec.json manifest.json "$T/T01-normalize/runs/$DATE/$STEM/" 2>/dev/null || true
done
[ "$FAIL" = "0" ] || exit 1

cd "$REPO"
if ! node corpus/editorial-image/T01-normalize/accept/norm.mjs "$P" > "$T/T01-normalize/runs/$DATE/verdict.json" 2> "$T/T01-normalize/runs/$DATE/verdict.log"; then
cat "$T/T01-normalize/runs/$DATE/verdict.log"; echo "INSTRUMENT CRASHED"; exit 1
fi
cat "$T/T01-normalize/runs/$DATE/verdict.log"
node -e "const v=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); process.exit(v.pass?0:1)" "$T/T01-normalize/runs/$DATE/verdict.json" && echo "T01 BATCH VERDICT: PASS" || echo "T01 BATCH VERDICT: FAIL"
