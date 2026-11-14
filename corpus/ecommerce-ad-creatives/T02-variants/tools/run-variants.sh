#!/usr/bin/env bash
# run-variants.sh — the T02 A/B batch: one PROJECT per variant (each carries
# its own ad-spec.json), verify each with the T01 instrument, then the
# pairwise-distinctness gate.
set -e
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-t02ad"}
T="$REPO/corpus/ecommerce-ad-creatives"
CLI="$REPO/src/cli.ts"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
R="$WORK/variants"
rm -rf "$R"
FAIL=0
for CFG in "$T"/T02-variants/configs/*.json; do
  NAME=$(basename "$CFG" .json)
  DIR="$R/v-$NAME"
  mkdir -p "$DIR/images"
  cd "$DIR"
  node "$TSX" "$CLI" new . --width 800 --height 800 >/dev/null
  node "$T/T01-admain/tools/gen-admain.mjs" --config "$CFG"
  node "$TSX" "$CLI" apply . ops.json >/dev/null
  node "$TSX" "$CLI" render . -o deliverable.jpg --quality 92 >/dev/null
  test -f deliverable.jpg || { echo "NO DELIVERABLE for $NAME"; FAIL=1; continue; }
  node "$REPO/corpus/ecommerce-ad-creatives/T01-admain/accept/admain.mjs" "$DIR/deliverable.jpg" "$DIR" > verdict.json 2>verdict.log || FAIL=1
  LINE=$(grep "VERDICT" verdict.log | tail -1)
  echo "$NAME: $LINE"
  echo "$LINE" | grep -q "PASS" || FAIL=1
done
cd "$REPO"
node corpus/ecommerce-ad-creatives/T02-variants/accept/variants.mjs "$R" > "$R/distinct.json" 2>"$R/distinct.log" || FAIL=1
cat "$R/distinct.log"
# archive every variant's deliverable + verdict
ARCH="$REPO/corpus/ecommerce-ad-creatives/T02-variants/runs/2026-11-14"
mkdir -p "$ARCH"
for D in "$R"/v-*; do
  N=$(basename "$D")
  mkdir -p "$ARCH/$N"
  cp "$D/deliverable.jpg" "$D/verdict.json" "$ARCH/$N/" 2>/dev/null || true
done
[ "$FAIL" = "0" ] && echo "BATCH VERDICT: PASS" || echo "BATCH VERDICT: FAIL"
