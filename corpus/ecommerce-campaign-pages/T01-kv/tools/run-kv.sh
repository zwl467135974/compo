#!/usr/bin/env bash
# run-kv.sh — the T01 KV pipeline for one material
# usage: run-kv.sh <material-stem>
set -e
STEM=$1
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-corpus-rerun"}
T="$REPO/corpus/ecommerce-campaign-pages/T01-kv/tools"
CLI="$REPO/src/cli.ts"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
R="$WORK/kv-$STEM"
rm -rf "$R"; mkdir -p "$R/input"
cp "$REPO/corpus/ecommerce-listing/T02-transparent/runs/${T02RUN:-2026-11-08}-$STEM/deliverable-transparent.png" "$R/input/subject.png"
cd "$R"
node "$TSX" "$CLI" new . --width 750 --height 600 >/dev/null
node "$T/kv-ops.mjs" "$STEM"
node "$TSX" "$CLI" apply . ops.json >/dev/null
node "$TSX" "$CLI" render . -o deliverable.jpg --quality 92 >/dev/null
cd "$REPO"
node corpus/ecommerce-campaign-pages/accept/kv.mjs "$R/deliverable.jpg" "$R" > "$R/verdict.json" || true
node -e 'const v=JSON.parse(require("fs").readFileSync(process.env.WORK+"/kv-"+process.argv[1]+"/verdict.json"));console.log("VERDICT",v.pass?"PASS":"FAIL","|",v.failures.join(" | ")||"clean")' "$STEM"
