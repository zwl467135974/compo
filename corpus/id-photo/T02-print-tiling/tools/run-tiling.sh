#!/usr/bin/env bash
# run-tiling.sh — the T02 print-tiling run: composed from the T01 blue spec.
set -e
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-idphoto-t02"}
T="$REPO/corpus/id-photo"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
export COMPO_MODELS="$REPO/models"
DATE=$(date +%Y-%m-%d)
R="$WORK/run"
rm -rf "$R"; mkdir -p "$R" "$T/T02-print-tiling/runs/$DATE"

SRC=$(ls "$T"/T01-three-bg/runs/*/blue/deliverable.jpg 2>/dev/null | tail -1)
echo "input: $SRC"

cd "$R"
# the tiling is pure placement — the gen renders the deliverable directly
# (no engine ops needed; declared in TASK.md)
node "$T/T02-print-tiling/tools/gen-tiling.mjs" "$SRC"
test -f deliverable.jpg || { echo "NO DELIVERABLE"; exit 1; }

cp deliverable.jpg tiling-spec.json manifest.json "$T/T02-print-tiling/runs/$DATE/" 2>/dev/null || true

cd "$REPO"
if ! node corpus/id-photo/T02-print-tiling/accept/tiling.mjs "$R" > "$T/T02-print-tiling/runs/$DATE/verdict.json" 2> "$T/T02-print-tiling/runs/$DATE/verdict.log"; then
cat "$T/T02-print-tiling/runs/$DATE/verdict.log"; echo "INSTRUMENT CRASHED"; exit 1
fi
cat "$T/T02-print-tiling/runs/$DATE/verdict.log"
node -e "const v=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); process.exit(v.pass?0:1)" "$T/T02-print-tiling/runs/$DATE/verdict.json" && echo "T02 VERDICT: PASS" || echo "T02 VERDICT: FAIL"
