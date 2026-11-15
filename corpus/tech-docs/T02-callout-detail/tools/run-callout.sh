#!/usr/bin/env bash
# run-callout.sh — the T02 annotated-detail run: composed from the T03 hero.
set -e
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-docs-t02"}
T="$REPO/corpus/tech-docs"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
export COMPO_MODELS="$REPO/models"
DATE=$(date +%Y-%m-%d)
R="$WORK/run"
rm -rf "$R"; mkdir -p "$R" "$T/T02-callout-detail/runs/$DATE"

SRC="$T/materials/raw/step3-final.jpg"
echo "input: $SRC"

cd "$R"
node "$TSX" "$REPO/src/cli.ts" new . --width 900 --height 900 >/dev/null
node "$T/T02-callout-detail/tools/gen-callout.mjs" "$SRC"
if ! node "$TSX" "$REPO/src/cli.ts" apply . ops.json; then echo "APPLY FAILED"; exit 1; fi
node "$TSX" "$REPO/src/cli.ts" render . -o deliverable.jpg --quality 95
test -f deliverable.jpg || { echo "NO DELIVERABLE"; exit 1; }

cp deliverable.jpg callout-spec.json manifest.json "$T/T02-callout-detail/runs/$DATE/" 2>/dev/null || true

cd "$REPO"
if ! node corpus/tech-docs/T02-callout-detail/accept/callout.mjs "$R" > "$T/T02-callout-detail/runs/$DATE/verdict.json" 2> "$T/T02-callout-detail/runs/$DATE/verdict.log"; then
cat "$T/T02-callout-detail/runs/$DATE/verdict.log"; echo "INSTRUMENT CRASHED"; exit 1
fi
cat "$T/T02-callout-detail/runs/$DATE/verdict.log"
node -e "const v=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); process.exit(v.pass?0:1)" "$T/T02-callout-detail/runs/$DATE/verdict.json" && echo "T02 VERDICT: PASS" || echo "T02 VERDICT: FAIL"
