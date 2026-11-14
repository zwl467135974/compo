#!/usr/bin/env bash
# run-batch.sh — the T02 batch: N photos, ONE pipeline pass, per-photo
# verdicts + a batch report. Each photo gets the key-adaptive recipe (the
# T01 skeleton reads its histogram and picks the tier).
# usage: run-batch.sh
set -e
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-photog-t02"}
T="$REPO/corpus/photographer-raw-batch"
CLI="$REPO/src/cli.ts"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
R="$WORK/batch"
rm -rf "$R"; mkdir -p "$R/developed"
cd "$R"
PASS=0; TOTAL=0
declare -A TIERS
for SPEC in "raw-sky-clouds .webp" "raw-portrait-window .jpg" "raw-lake-mountains .jpg" "raw-sunset-stream .jpg"; do
  set -- $SPEC
  STEM=$1; EXT=$2
  DIR="$R/photo-$STEM"
  mkdir -p "$DIR/images"
  cd "$DIR"
  # real size for the project canvas
  DIMS=$(node -e "
    const { loadImage } = require('$REPO/node_modules/@napi-rs/canvas');
    const fs = require('fs');
    (async () => {
      const img = await loadImage(fs.readFileSync('$REPO/corpus/photographer-raw-batch/materials/raw/$STEM$EXT'));
      console.log(img.width, img.height);
    })();
  ")
  read PW PH <<< "$DIMS"
  node "$TSX" "$CLI" new . --width "$PW" --height "$PH" >/dev/null
  cp "$REPO/corpus/photographer-raw-batch/materials/raw/$STEM$EXT" images/photo$EXT
  node "$T/T01-develop/tools/gen-develop.mjs" "$STEM" "$EXT"
  node "$TSX" "$CLI" apply . ops.json >/dev/null
  node "$TSX" "$CLI" render . -o deliverable.jpg --quality 95 >/dev/null
  test -f deliverable.jpg || { echo "NO DELIVERABLE for $STEM"; FAIL=1; continue; }
  node "$REPO/corpus/photographer-raw-batch/T01-develop/accept/develop.mjs" "$DIR/deliverable.jpg" "$REPO/corpus/photographer-raw-batch/materials/raw/$STEM$EXT" "$DIR/develop-spec.json" > "$DIR/verdict.json" 2>"$DIR/verdict.log" || true
  LINE=$(grep "VERDICT" "$DIR/verdict.log" | tail -1)
  TIER=$(node -e "const s=JSON.parse(require('fs').readFileSync('develop-spec.json'));console.log(s.key)")
  TIERS[$STEM]=$TIER
  echo "$STEM [$TIER]: $LINE"
  TOTAL=$((TOTAL+1))
  echo "$LINE" | grep -q "PASS" && PASS=$((PASS+1)) || FAIL=1
  cd "$R"
done
node -e "
const fs = require('fs');
const tiers = JSON.parse(process.env.TIERS_JSON || '{}');
const report = { photos: Object.keys(tiers).length, tiers, generated: new Date().toISOString() };
fs.writeFileSync('batch-report.json', JSON.stringify(report, null, 2));
" 2>/dev/null || true
echo "BATCH: $PASS/$TOTAL PASS"
