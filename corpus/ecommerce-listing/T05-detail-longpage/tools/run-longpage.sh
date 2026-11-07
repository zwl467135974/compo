#!/usr/bin/env bash
# run-longpage.sh — the T05 detail-long-page pipeline for one material
# usage: run-longpage.sh <material-stem>
set -e
STEM=$1
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-t01"}
T="$REPO/corpus/ecommerce-listing/T05-detail-longpage/tools"
CLI="$REPO/src/cli.ts"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
R="$WORK/longpage-$STEM"

rm -rf "$R"; mkdir -p "$R/input"
cp "$REPO/corpus/ecommerce-listing/T02-transparent/runs/${T02RUN:-2026-10-31}-$STEM/deliverable-transparent.png" "$R/input/subject.png"
cd "$R"
node "$TSX" "$CLI" new . --width 790 --height 2000 >/dev/null
node "$T/longpage-ops.mjs" "$STEM"
node "$TSX" "$CLI" apply . ops.json >/dev/null
node "$TSX" "$CLI" render . -o deliverable.jpg --quality 92 >/dev/null
cd "$REPO"
node corpus/ecommerce-listing/accept/longpage.mjs "$R/deliverable.jpg" "$R" > "$R/verdict.json" || true
node -e 'const v=require(process.env.WORK+"/longpage-"+process.argv[1]+"/verdict.json");console.log("VERDICT pass:",v.pass,"| text regions:",v.textRegions,"| bands:",(v.bands||[]).map(b=>b.id+":"+(b.off<=6?"ok":"off")).join(" "));(v.failures||[]).forEach(f=>console.log("  -",f))' "$STEM"
