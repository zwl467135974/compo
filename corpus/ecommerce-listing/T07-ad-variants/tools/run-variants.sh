#!/usr/bin/env bash
# run-variants.sh — the T07 ad-variant pipeline for one material
# usage: run-variants.sh <material-stem>   (3 variants: a/b/c)
set -e
STEM=$1
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-t01"}
T="$REPO/corpus/ecommerce-listing/T07-ad-variants/tools"
CLI="$REPO/src/cli.ts"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
FILES=()
for V in a b c; do
  R="$WORK/ad-$STEM-$V"
  rm -rf "$R"; mkdir -p "$R/input"
  cp "$REPO/corpus/ecommerce-listing/T02-transparent/runs/${T02RUN:-2026-10-31}-$STEM/deliverable-transparent.png" "$R/input/subject.png"
  cd "$R"
  node "$TSX" "$CLI" new . --width 400 --height 400 >/dev/null
  node "$T/variant-ops.mjs" "$STEM" "$V"
  node "$TSX" "$CLI" apply . ops.json >/dev/null
  node "$TSX" "$CLI" render . -o deliverable.jpg --quality 92 >/dev/null
  FILES+=("$R/deliverable.jpg" "$R")
  cd "$REPO"
done
node corpus/ecommerce-listing/accept/variants.mjs "${FILES[0]}" "${FILES[1]}" "${FILES[2]}" "${FILES[3]}" "${FILES[4]}" "${FILES[5]}" > "$WORK/ad-$STEM-verdict.json" || true
node -e 'const v=require(process.env.WORK+"/ad-"+process.argv[1]+"-verdict.json");console.log("VERDICT pass:",v.pass,"| subject hashes:",v.variants.map(s=>s.v+":"+s.hash.slice(0,8)).join(" "));(v.failures||[]).forEach(f=>console.log("  -",f))' "$STEM"
