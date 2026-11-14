#!/usr/bin/env bash
# run-exports.sh — the T03 crop+watermark export batch: all four developed
# photos, declared ratio crops + shadowed © watermark, per-export verdicts.
set -e
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-photog-t03"}
T="$REPO/corpus/photographer-raw-batch"
CLI="$REPO/src/cli.ts"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
RUNS="$T/T02-batch/runs/2026-11-14"
R="$WORK/exports"
rm -rf "$R"
mkdir -p "$R" "$T/runs/2026-11-14/exports"

# stem|devDir|W|H|X0|Y0|ratio
LIST=(
  "sky|$RUNS/photo-raw-sky-clouds|720|900|0|200|4:5"
  "portrait|$RUNS/photo-raw-portrait-window|1000|1000|140|240|1:1"
  "lake|$RUNS/photo-raw-lake-mountains|700|875|0|170|4:5"
  "sunset|$RUNS/photo-raw-sunset-stream|1500|844|0|560|16:9"
)

FAIL=0
for SPEC in "${LIST[@]}"; do
  IFS='|' read -r STEM DEVDIR CW CH X0 Y0 RATIO <<< "$SPEC"
  DIR="$R/$STEM"
  mkdir -p "$DIR/images"
  cd "$DIR"
  node "$TSX" "$CLI" new . --width "$CW" --height "$CH" >/dev/null
  printf '{ "w": %s, "h": %s, "x0": %s, "y0": %s, "ratio": "%s" }\n' "$CW" "$CH" "$X0" "$Y0" "$RATIO" > crop.json
  node "$T/T03-export/tools/gen-exports.mjs" "$STEM" "$DEVDIR" "$DIR/crop.json"
  node "$TSX" "$CLI" apply . ops.json >/dev/null
  node "$TSX" "$CLI" render . -o deliverable.jpg --quality 95 >/dev/null
  test -f deliverable.jpg || { echo "NO DELIVERABLE for $STEM"; FAIL=1; continue; }
  mkdir -p "$T/runs/2026-11-14/exports/$STEM"
  cp deliverable.jpg verdict.json "$T/runs/2026-11-14/exports/$STEM/" 2>/dev/null || true
  cd "$R"
done

cd "$REPO"
FAIL2=0
for SPEC in "${LIST[@]}"; do
  IFS='|' read -r STEM DEVDIR CW CH X0 Y0 RATIO <<< "$SPEC"
  LINE=$(node corpus/photographer-raw-batch/T03-export/accept/exports.mjs "$R" "$RUNS" 2>&1 | grep -E "^\s+(ok|FAIL)" | grep -c "  ok" || true)
done
node corpus/photographer-raw-batch/T03-export/accept/exports.mjs "$R" "$RUNS" > "$R/batch-verdict.json" 2>"$R/batch-verdict.log" || FAIL2=1
cat "$R/batch-verdict.log"
grep -q '"pass":true' "$R/batch-verdict.json" || FAIL2=1
[ "$FAIL" = "0" ] && [ "$FAIL2" = "0" ] && echo "BATCH VERDICT: PASS" || echo "BATCH VERDICT: FAIL"
