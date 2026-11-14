#!/usr/bin/env bash
# run-develop.sh — the T01 development pipeline for one photo
# usage: run-develop.sh <stem> <ext>   e.g. run-develop.sh raw-sky-clouds .webp
set -e
STEM=$1
EXT=${2:-.webp}
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-photog"}
T="$REPO/corpus/photographer-raw-batch/T01-develop"
CLI="$REPO/src/cli.ts"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
R="$WORK/develop-$STEM"
rm -rf "$R"; mkdir -p "$R/images"
DIMS=$(node -e "
const { loadImage } = require('$REPO/node_modules/@napi-rs/canvas');
const fs = require('fs');
(async () => {
  const img = await loadImage(fs.readFileSync('$REPO/corpus/photographer-raw-batch/materials/raw/$STEM$EXT'));
  console.log(img.width + ' ' + img.height);
})();
")
read PW PH <<< "$DIMS"
cd "$R"
node "$TSX" "$CLI" new . --width "$PW" --height "$PH" >/dev/null
node "$T/tools/gen-develop.mjs" "$STEM" "$EXT"
node "$TSX" "$CLI" apply . ops.json >/dev/null
node "$TSX" "$CLI" render . -o deliverable.jpg --quality 95 >/dev/null
test -f deliverable.jpg || { echo "NO DELIVERABLE ON DISK"; exit 1; }
cd "$REPO"
node corpus/photographer-raw-batch/T01-develop/accept/develop.mjs "$R/deliverable.jpg" "$REPO/corpus/photographer-raw-batch/materials/raw/$STEM$EXT" "$R/develop-spec.json" > "$R/verdict.json" 2>"$R/verdict.log" || true
tail -12 "$R/verdict.log"
