#!/usr/bin/env bash
# run-material.sh — the T01 cutout→white pipeline for one material
# T01 单素材全流程:脚手架 → 抠图 → 适配 → 渲染反馈清理 → 终渲染 → 验收
#
# usage: run-material.sh <material-stem> <rawW> <rawH> <bgR,bgG,bgB> <tol>
#   material-stem   file in corpus/ecommerce-listing/materials/raw/<stem>.jpg
#   rawW rawH       the raw photo's native size (ops-1 initial transform)
#   bgR,bgG,bgB     the material's background color (for render-feedback cleanup)
#   tol             Chebyshev tolerance for that color on the render
#
# Guard: if the render still shows >30% background-colored pixels after the
# cut (background ≈ subject color, e.g. red sneaker on red), cleanup is
# SKIPPED — color cannot distinguish them and the erase would eat the subject.
# Set REPO and WORK env vars. Outputs into $WORK/<stem>/.
set -e
STEM=$1; RW=$2; RH=$3; HUE=$4; TOL=$5
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-t01"}
T="$REPO/corpus/ecommerce-listing/T01-cutout-white/tools"
CLI="$REPO/src/cli.ts"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
R="$WORK/$STEM"
IFS=, read -r HR HG HB <<< "$HUE"

rm -rf "$R"; mkdir -p "$R/input"
cp "$REPO/corpus/ecommerce-listing/materials/raw/$STEM.jpg" "$R/input/"
cd "$R"
node "$TSX" "$CLI" new . --width 800 --height 800 >/dev/null

cat > ops-1.json <<EOF
[
  { "op": "importImage", "as": "white-base", "fill": { "width": 800, "height": 800, "background": "#ffffff" } },
  { "op": "addLayer", "layer": { "id": "white", "kind": "image", "imageFile": "images/white-base.png" } },
  { "op": "addLayer", "layer": { "id": "subject", "kind": "image", "transform": { "x": 0, "y": 0, "width": $RW, "height": $RH } }, "imageSource": "input/$STEM.jpg" }
]
EOF
node "$TSX" "$CLI" apply . ops-1.json >/dev/null
# matte: ML cut-subject by default; COLORKEY=1 for uniform backgrounds where
# ML matting fails (low-contrast subject) — see tools/color-key-mask.mjs
if [ "$COLORKEY" = "1" ]; then
  node "$T/color-key-mask.mjs" "$R" --tol "${KEYTOL:-14}"
else
  # cut-subject resolves its bundled models relative to CWD — run from the repo
  cd "$REPO"
  node "$TSX" "$CLI" cut-subject "$R" --layer subject
  cd "$R"
fi

# fit: largest bbox dimension fills the 800 canvas, subject centered
cd "$REPO"
R="$R" node --input-type=module -e '
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const P = process.env.R;
const mask = await loadImage(readFileSync(join(P, "images/subject.mask.png")));
const W = mask.width, H = mask.height;
const c = createCanvas(W, H); const x = c.getContext("2d"); x.drawImage(mask, 0, 0);
const d = x.getImageData(0, 0, W, H).data;
let minX=W, minY=H, maxX=-1, maxY=-1;
for (let py=0; py<H; py++) for (let px=0; px<W; px++) {
  if (d[(py*W+px)*4] > 128) { if(px<minX)minX=px; if(px>maxX)maxX=px; if(py<minY)minY=py; if(py>maxY)maxY=py; }
}
const bw=maxX-minX+1, bh=maxY-minY+1;
const scale = 800/Math.max(bw,bh);
const tx = Math.round(400 - (minX+bw/2)*scale);
const ty = Math.round(400 - (minY+bh/2)*scale);
writeFileSync(join(P, "ops-fit.json"), JSON.stringify([{ op:"updateLayer", id:"subject",
  patch:{ transform:{ x:tx, y:ty, width:Math.round(W*scale), height:Math.round(H*scale) } } }]));
console.log(JSON.stringify({ bbox:[minX,minY,bw,bh], scale:+scale.toFixed(4) }));
'
cd "$R"
node "$TSX" "$CLI" apply . ops-fit.json >/dev/null
node "$TSX" "$CLI" render . -o pass1.png >/dev/null

# render-feedback hole cleanup (pass 2); guard against bg≈subject color
CLEAN=$(node "$T/mask-clean-render.mjs" . pass1.png --hue "$HR,$HG,$HB" --tol "$TOL" --dilate 1 --close 3)
echo "cleanup: $CLEAN"
RESIDUAL=$(echo "$CLEAN" | node -e 'console.log(JSON.parse(require("fs").readFileSync(0)).residualPx)')
SKIP=$(echo "$CLEAN" | node -e 'console.log(JSON.parse(require("fs").readFileSync(0)).erasedMaskPx)')
if [ "$RESIDUAL" -gt 240000 ]; then
  echo "CLEANUP SKIPPED: residual $RESIDUAL > 240000 — background ≈ subject color"
else
  cat > ops-4.json <<'EOF'
[
  { "op": "setMask", "id": "subject", "source": "input/subject.mask.clean.png" }
]
EOF
  node "$TSX" "$CLI" apply . ops-4.json >/dev/null
fi

node "$TSX" "$CLI" render . -o deliverable.png >/dev/null
cd "$REPO"
R="$R" node --input-type=module -e '
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
const img = await loadImage(readFileSync(join(process.env.R, "deliverable.png")));
const c = createCanvas(img.width, img.height); const x = c.getContext("2d");
x.fillStyle = "#ffffff"; x.fillRect(0,0,img.width,img.height); x.drawImage(img,0,0);
writeFileSync(join(process.env.R, "deliverable.jpg"), c.toBuffer("image/jpeg", 95));
'
node corpus/ecommerce-listing/accept/white-bg.mjs "$R/deliverable.jpg" --bg "$HR,$HG,$HB" --bg-tol "$TOL" > "$R/verdict.json" || true
node -e 'const v=require(process.env.WORK+"/"+process.argv[1]+"/verdict.json");console.log("VERDICT pass:",v.pass,"| parts:",v.components.parts,"| occ:",JSON.stringify(v.occupancy));(v.failures||[]).forEach(f=>console.log("  -",f))' "$STEM"
