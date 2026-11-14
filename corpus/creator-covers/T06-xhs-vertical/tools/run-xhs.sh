#!/usr/bin/env bash
# run-xhs.sh — the T06 小红书竖版 run: project under a temp WORK root,
# generator → apply → render → archive → instrument verdict.
set -e
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-covers-t06"}
T="$REPO/corpus/creator-covers"
RAW="$T/materials/raw/raw-portrait-woman.jpg"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
export COMPO_MODELS="$REPO/models"
DATE=$(date +%Y-%m-%d)
R="$WORK/run"
rm -rf "$R"; mkdir -p "$R/images" "$T/T06-xhs-vertical/runs/$DATE"

cd "$R"
node "$TSX" "$REPO/src/cli.ts" new . --width 1080 --height 1440 >/dev/null
node "$T/T06-xhs-vertical/tools/gen-xhs.mjs" "$RAW"
if ! node "$TSX" "$REPO/src/cli.ts" apply . ops.json; then echo "APPLY FAILED"; exit 1; fi
node "$TSX" "$REPO/src/cli.ts" render . -o deliverable.jpg --quality 95
test -f deliverable.jpg || { echo "NO DELIVERABLE"; exit 1; }

cp deliverable.jpg xhs-spec.json manifest.json "$T/T06-xhs-vertical/runs/$DATE/" 2>/dev/null || true

cd "$REPO"
if ! node corpus/creator-covers/T06-xhs-vertical/accept/xhs.mjs "$R" > "$T/T06-xhs-vertical/runs/$DATE/verdict.json" 2> "$T/T06-xhs-vertical/runs/$DATE/verdict.log"; then
cat "$T/T06-xhs-vertical/runs/$DATE/verdict.log"; echo "INSTRUMENT CRASHED"; exit 1
fi
cat "$T/T06-xhs-vertical/runs/$DATE/verdict.log"
node -e "const v=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); process.exit(v.pass?0:1)" "$T/T06-xhs-vertical/runs/$DATE/verdict.json" && echo "T06 VERDICT: PASS" || echo "T06 VERDICT: FAIL"
