#!/usr/bin/env bash
# run-cover.sh — the T01 人像大字封面 run: project under a temp WORK root,
# generator → apply → render → archive → instrument verdict.
set -e
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-covers-t01"}
T="$REPO/corpus/creator-covers"
RAW="$T/materials/raw/raw-portrait-woman.jpg"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
export COMPO_MODELS="$REPO/models" # the model root resolves CWD-relative; the run cd's into the temp project
DATE=$(date +%Y-%m-%d)
R="$WORK/run"
rm -rf "$R"; mkdir -p "$R/images" "$T/T01-cover-personal/runs/$DATE"

cd "$R"
node "$TSX" "$REPO/src/cli.ts" new . --width 1920 --height 1080 >/dev/null
node "$T/T01-cover-personal/tools/gen-cover.mjs" "$RAW"
node "$TSX" "$REPO/src/cli.ts" apply . ops.json
node "$TSX" "$REPO/src/cli.ts" render . -o deliverable.jpg --quality 95
test -f deliverable.jpg || { echo "NO DELIVERABLE"; exit 1; }

cp deliverable.jpg verdict-tmp.json cover-spec.json "$T/T01-cover-personal/runs/$DATE/" 2>/dev/null || true
cp manifest.json "$T/T01-cover-personal/runs/$DATE/manifest.json"

cd "$REPO"
node corpus/creator-covers/T01-cover-personal/accept/cover.mjs "$R" > "$T/T01-cover-personal/runs/$DATE/verdict.json" 2> "$T/T01-cover-personal/runs/$DATE/verdict.log"
cat "$T/T01-cover-personal/runs/$DATE/verdict.log"
grep -q '"pass":true' "$T/T01-cover-personal/runs/$DATE/verdict.json" && echo "T01 VERDICT: PASS" || echo "T01 VERDICT: FAIL"
