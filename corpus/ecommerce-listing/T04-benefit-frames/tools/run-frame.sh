#!/usr/bin/env bash
# run-frame.sh — the T04 benefit-frame pipeline for one material
# usage: run-frame.sh <material-stem>
# Consumes the T02 transparent cutout (committed per material), applies the
# frame template (frame-ops.mjs), renders, and accepts with frame.mjs.
set -e
STEM=$1
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-t01"}
T="$REPO/corpus/ecommerce-listing/T04-benefit-frames/tools"
CLI="$REPO/src/cli.ts"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
R="$WORK/frame-$STEM"

rm -rf "$R"; mkdir -p "$R/input"
cp "$REPO/corpus/ecommerce-listing/T02-transparent/runs/${T02RUN:-2026-10-31}-$STEM/deliverable-transparent.png" "$R/input/subject.png"
cd "$R"
node "$TSX" "$CLI" new . --width 800 --height 800 >/dev/null
node "$T/frame-ops.mjs" "$STEM"
node "$TSX" "$CLI" apply . ops.json >/dev/null
node "$TSX" "$CLI" render . -o deliverable.jpg --quality 95 >/dev/null
cd "$REPO"
node corpus/ecommerce-listing/accept/frame.mjs "$R/deliverable.jpg" "$R" > "$R/verdict.json" || true
node -e 'const v=require(process.env.WORK+"/frame-"+process.argv[1]+"/verdict.json");console.log("VERDICT pass:",v.pass,"| product frac:",v.product.frac,"| text slots:",v.text.length);(v.failures||[]).forEach(f=>console.log("  -",f))' "$STEM"
