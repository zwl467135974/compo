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
OUT="$WORK/out-$STEM"
mkdir -p "$OUT"
IFS=, read -r HR HG HB <<< "$HUE"

rm -rf "$R"; mkdir -p "$R/input"
cp "$REPO/corpus/ecommerce-listing/materials/raw/$STEM.jpg" "$R/input/"
cd "$R"
node "$TSX" "$CLI" new . --width 800 --height 800 >/dev/null

# TARGET=white (default, T01 白底图) | transparent (T02 透明底图: no white base, PNG out)
TARGET=${TARGET:-white}
# transparent frames float (feet at 792): touching the canvas edge would
# clip the treated boundary — the resampled semi band at the clip line
# carries the old bg color
[ "$TARGET" = "transparent" ] && FEET="${FEET:-792}"
if [ "$TARGET" = "transparent" ]; then
cat > ops-1.json <<EOF
[
  { "op": "addLayer", "layer": { "id": "subject", "kind": "image", "transform": { "x": 0, "y": 0, "width": $RW, "height": $RH } }, "imageSource": "input/$STEM.jpg" }
]
EOF
else
cat > ops-1.json <<EOF
[
  { "op": "importImage", "as": "white-base", "fill": { "width": 800, "height": 800, "background": "#ffffff" } },
  { "op": "addLayer", "layer": { "id": "white", "kind": "image", "imageFile": "images/white-base.png" } },
  { "op": "addLayer", "layer": { "id": "subject", "kind": "image", "transform": { "x": 0, "y": 0, "width": $RW, "height": $RH } }, "imageSource": "input/$STEM.jpg" }
]
EOF
fi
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

# fit: largest bbox dimension fills the 800 canvas, subject centered;
# FEET=<y> anchors the subject's bottom at that row (T03 shadow mode lifts
# the product to leave shadow room below)
cd "$REPO"
R="$R" FEET="${FEET:-}" node --input-type=module -e '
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
// shadow mode: the long axis must fit INSIDE the feet budget minus the
// shadow blur halo reaching above the top (blur ≈ 32px scaled) —
// filling 800 with feet at 760 would clip both the top and the halo
const budget = process.env.FEET ? Number(process.env.FEET) - 48 : 800;
const scale = budget/Math.max(bw,bh);
const tx = Math.round(400 - (minX+bw/2)*scale);
const ty = process.env.FEET
  ? Math.round(Number(process.env.FEET) - (minY+bh)*scale)
  : Math.round(400 - (minY+bh/2)*scale);
writeFileSync(join(P, "ops-fit.json"), JSON.stringify([{ op:"updateLayer", id:"subject",
  patch:{ transform:{ x:tx, y:ty, width:Math.round(W*scale), height:Math.round(H*scale) } } }]));
console.log(JSON.stringify({ bbox:[minX,minY,bw,bh], scale:+scale.toFixed(4), feetTarget: process.env.FEET ?? "center" }));
'
cd "$R"
node "$TSX" "$CLI" apply . ops-fit.json >/dev/null
node "$TSX" "$CLI" render . -o pass1.png >/dev/null

# render-feedback hole cleanup (pass 2); guard against bg≈subject color
FLATTEN=""
[ "${TARGET:-white}" = "transparent" ] && FLATTEN="--flatten"
CLEAN=$(node "$T/mask-clean-render.mjs" . pass1.png --hue "$HR,$HG,$HB" --tol "$TOL" --dilate 1 $FLATTEN ${CLEANUP_EXTRA:---erode 1 --smooth 1 --keep-largest})
echo "cleanup: $CLEAN"
# the tool decides internally whether the hole-erase is reliable (bg≈subject
# color skips ONLY the erase; erode/smooth/keep-largest always apply)
cat > ops-4.json <<'EOF'
[
  { "op": "setMask", "id": "subject", "source": "input/subject.mask.clean.png" }
]
EOF
node "$TSX" "$CLI" apply . ops-4.json >/dev/null

# 修边 (edge refinement — owner gate 2026-10-31: 抠图不止是抠图):
# 1) decontaminated pixels in — the resampled semi band carried the old bg
#    color and cleanMatte could not reach it while the cutout lived in the
#    MASK (the layer PNG is opaque); the agent-side decontam recolours the
#    raw raster's edge band and bakes the cutout into the pixel alpha
cat > ops-6.json <<'EOF'
[
  { "op": "replaceImage", "id": "subject", "source": "input/subject.decontam.png" }
]
EOF
node "$TSX" "$CLI" apply . ops-6.json >/dev/null
# 2) the PS defringe on the now-real semi px — dark ground-shadow residue
#    dropped, remaining fringe recoloured from the nearest opaque pixel
cat > ops-5.json <<'EOF'
[
  { "op": "cleanMatte", "id": "subject", "radius": 6, "minSaturation": 0.12, "maxLuminance": 0.45 }
]
EOF
node "$TSX" "$CLI" apply . ops-5.json >/dev/null

cd "$REPO"
MULTI_FLAG=""
[ "${MULTIOK:-0}" = "1" ] && MULTI_FLAG="--multi-ok"
if [ "${TARGET:-white}" = "shadow" ]; then
  # T03 落地阴影: the PS drop-shadow layer effect, under-effect (never
  # darkens the product); straight down = angle −90 in compo's geometry
  cat > "$R/ops-shadow.json" <<'EOF'
[
  { "op": "updateLayer", "id": "subject", "patch": { "effects": { "shadow": { "angle": -90, "distance": 14, "blur": 24, "color": [0, 0, 0], "opacity": 0.45 } } } }
]
EOF
  node "$TSX" "$CLI" apply "$R" "$R/ops-shadow.json" >/dev/null
  node "$TSX" "$CLI" render "$R" -o "$OUT/deliverable-shadow.jpg" --quality 95 >/dev/null
  SHADOW_FLAG="--min-shadow 150"
  [ "${MULTIOK:-0}" = "1" ] && SHADOW_FLAG="$SHADOW_FLAG --multi-ok"
  node corpus/ecommerce-listing/accept/shadow.mjs "$OUT/deliverable-shadow.jpg" "$R" $SHADOW_FLAG > "$OUT/verdict.json" || true
elif [ "${TARGET:-white}" = "transparent" ]; then
  # T02 透明底图: PNG with alpha straight from the render path; --project
  # enables the edge-quality clauses (E1-E3, the owner gate's 修边 standard)
  node "$TSX" "$CLI" render "$R" -o "$OUT/deliverable-transparent.png" >/dev/null
  node corpus/ecommerce-listing/accept/transparent.mjs "$OUT/deliverable-transparent.png" --project "$R" --bg-hue "$HR,$HG,$HB" --fringe-max "${FRINGE_MAX:-0.005}" --fringe-tol "${FRINGE_TOL:-$TOL}" $MULTI_FLAG > "$OUT/verdict.json" || true
else
  # RGB JPEG straight from the CLI (corpus defect #1 fixed 2026-10-31):
  # alpha flattens over white inside the render path, quality via --quality
  node "$TSX" "$CLI" render "$R" -o "$OUT/deliverable-white.jpg" --quality 95 >/dev/null
  node corpus/ecommerce-listing/accept/white-bg.mjs "$OUT/deliverable-white.jpg" --bg "$HR,$HG,$HB" --bg-tol "$TOL" --bg-max "${BGM:-2}" $MULTI_FLAG > "$OUT/verdict.json" || true
fi
node -e 'const v=JSON.parse(require("fs").readFileSync(process.env.WORK+"/out-"+process.argv[1]+"/verdict.json"));console.log("VERDICT pass:",v.pass,"| parts:",v.components.parts,"| occ:",JSON.stringify(v.occupancy));(v.failures||[]).forEach(f=>console.log("  -",f))' "$STEM"
