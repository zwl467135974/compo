#!/usr/bin/env bash
# run-retouch.sh — the T01 质感分离匀肤 run: gen → apply → render →
# accept, artifacts archived to runs/$DATE. usage: run-retouch.sh
set -e
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-ph-t01"}
T="$REPO/corpus/portrait-highend"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
export COMPO_MODELS="$REPO/models"
DATE=$(date +%Y-%m-%d)
RAW="$T/materials/raw/portrait-freckles.jpg"
R="$WORK/run"
rm -rf "$R"; mkdir -p "$R/images" "$T/T01-freq-separate/runs/$DATE"

echo "raw: $RAW"
cd "$R"
node "$TSX" "$REPO/src/cli.ts" new . --width 1600 --height 1067 >/dev/null
node "$T/T01-freq-separate/tools/gen-retouch.mjs" "$RAW"
sleep 1
if ! node "$TSX" "$REPO/src/cli.ts" apply . ops.json; then echo "APPLY FAILED"; exit 1; fi
node "$TSX" "$REPO/src/cli.ts" render . -o deliverable.png
test -f deliverable.png || { echo "NO DELIVERABLE"; exit 1; }

cp deliverable.png retouch-spec.json manifest.json "$T/T01-freq-separate/runs/$DATE/" 2>/dev/null || true

cd "$REPO"
if ! node corpus/portrait-highend/T01-freq-separate/accept/retouch.mjs "$R" > "$T/T01-freq-separate/runs/$DATE/verdict.json" 2> "$T/T01-freq-separate/runs/$DATE/verdict.log"; then
cat "$T/T01-freq-separate/runs/$DATE/verdict.log"; echo "INSTRUMENT CRASHED"; exit 1
fi
cat "$T/T01-freq-separate/runs/$DATE/verdict.log"
node -e "const v=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); process.exit(v.pass?0:1)" "$T/T01-freq-separate/runs/$DATE/verdict.json" && echo "T01 VERDICT: PASS" || echo "T01 VERDICT: FAIL"
