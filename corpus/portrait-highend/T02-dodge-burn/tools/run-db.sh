#!/usr/bin/env bash
# run-db.sh — the T02 双光源重塑 run: gen → NATIVE apply (the strokes
# render only through engine-rs) → NATIVE render → accept, artifacts
# archived to runs/$DATE. usage: run-db.sh
set -e
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-ph-t02"}
T="$REPO/corpus/portrait-highend"
NATIVE="$REPO/engine-rs/target/release/compo-rs.exe"
DATE=$(date +%Y-%m-%d)
RAW="$T/materials/raw/portrait-freckles.jpg"
R="$WORK/run"
rm -rf "$R"; mkdir -p "$R/images" "$T/T02-dodge-burn/runs/$DATE"

echo "raw: $RAW"
cd "$R"
node "$T/T02-dodge-burn/tools/gen-db.mjs" "$RAW"
sleep 1
if ! "$NATIVE" apply . ops.json; then echo "NATIVE APPLY FAILED"; exit 1; fi
"$NATIVE" render . -o deliverable.png
test -f deliverable.png || { echo "NO DELIVERABLE"; exit 1; }

cp deliverable.png db-spec.json manifest.json "$T/T02-dodge-burn/runs/$DATE/" 2>/dev/null || true

cd "$REPO"
if ! node corpus/portrait-highend/T02-dodge-burn/accept/db.mjs "$R" > "$T/T02-dodge-burn/runs/$DATE/verdict.json" 2> "$T/T02-dodge-burn/runs/$DATE/verdict.log"; then
cat "$T/T02-dodge-burn/runs/$DATE/verdict.log"; echo "INSTRUMENT CRASHED"; exit 1
fi
cat "$T/T02-dodge-burn/runs/$DATE/verdict.log"
node -e "const v=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); process.exit(v.pass?0:1)" "$T/T02-dodge-burn/runs/$DATE/verdict.json" && echo "T02 VERDICT: PASS" || echo "T02 VERDICT: FAIL"
