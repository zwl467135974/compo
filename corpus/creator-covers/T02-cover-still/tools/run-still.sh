#!/usr/bin/env bash
# run-still.sh — the T02 全幅剧照封面 run: project under a temp WORK root,
# generator → apply → render → archive → instrument verdict.
set -e
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-covers-t02"}
T="$REPO/corpus/creator-covers"
RAW="$T/materials/raw/raw-still-hikers.jpg"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
export COMPO_MODELS="$REPO/models"
DATE=$(date +%Y-%m-%d)
R="$WORK/run"
rm -rf "$R"; mkdir -p "$R/images" "$T/T02-cover-still/runs/$DATE"

cd "$R"
node "$TSX" "$REPO/src/cli.ts" new . --width 1920 --height 1080 >/dev/null
node "$T/T02-cover-still/tools/gen-still.mjs" "$RAW"
node "$TSX" "$REPO/src/cli.ts" apply . ops.json
node "$TSX" "$REPO/src/cli.ts" render . -o deliverable.jpg --quality 95
test -f deliverable.jpg || { echo "NO DELIVERABLE"; exit 1; }

cp deliverable.jpg still-spec.json manifest.json "$T/T02-cover-still/runs/$DATE/" 2>/dev/null || true

cd "$REPO"
node corpus/creator-covers/T02-cover-still/accept/still.mjs "$R" > "$T/T02-cover-still/runs/$DATE/verdict.json" 2> "$T/T02-cover-still/runs/$DATE/verdict.log"
cat "$T/T02-cover-still/runs/$DATE/verdict.log"
grep -q '"pass":true' "$T/T02-cover-still/runs/$DATE/verdict.json" && echo "T02 VERDICT: PASS" || echo "T02 VERDICT: FAIL"
