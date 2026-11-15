#!/usr/bin/env bash
# run-batch.sh — the T03 two-subject batch: six photo projects (2 subjects
# x 3 bg colors), one generator pass, per-photo apply/render/archive,
# parsed batch instrument.
set -e
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-idphoto-t03"}
T="$REPO/corpus/id-photo"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
export COMPO_MODELS="$REPO/models"
export T_DIR="$T"
DATE=$(date +%Y-%m-%d)
P="$WORK/photos"
rm -rf "$P"; mkdir -p "$P" "$T/T03-two-subjects/runs/$DATE"

node "$T/T03-two-subjects/tools/gen-batch.mjs" "$P"

FAIL=0
for STEM in man-blue man-red man-white woman-blue woman-red woman-white; do
  DIR="$P/$STEM"
  cd "$DIR"
  node "$TSX" "$REPO/src/cli.ts" new . --width 885 --height 1239 >/dev/null
  node "$TSX" "$REPO/src/cli.ts" apply . ops.json >/dev/null
  node "$TSX" "$REPO/src/cli.ts" render . -o deliverable.jpg --quality 95 >/dev/null
  test -f deliverable.jpg || { echo "NO DELIVERABLE for $STEM"; FAIL=1; }
  mkdir -p "$T/T03-two-subjects/runs/$DATE/$STEM"
  cp deliverable.jpg spec.json manifest.json "$T/T03-two-subjects/runs/$DATE/$STEM/" 2>/dev/null || true
done
[ "$FAIL" = "0" ] || exit 1

cd "$REPO"
if ! node corpus/id-photo/T03-two-subjects/accept/batch.mjs "$P" > "$T/T03-two-subjects/runs/$DATE/verdict.json" 2> "$T/T03-two-subjects/runs/$DATE/verdict.log"; then
cat "$T/T03-two-subjects/runs/$DATE/verdict.log"; echo "INSTRUMENT CRASHED"; exit 1
fi
cat "$T/T03-two-subjects/runs/$DATE/verdict.log"
node -e "const v=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); process.exit(v.pass?0:1)" "$T/T03-two-subjects/runs/$DATE/verdict.json" && echo "T03 BATCH VERDICT: PASS" || echo "T03 BATCH VERDICT: FAIL"
