#!/usr/bin/env bash
# run-material-doubao.sh — the Doubao-matte pipeline (v2)
# 豆包蒙版路线:行业级 cutout(alpha 已抠好已去污)直入,管线退居精修与
# 规格化。三目标: white(白底)/transparent(透明)/shadow(白底+投影)。
# shadow 模式 = 双渲染:pre-shadow 透明(纯产品剪影)+ post-shadow 压平
# (产品+影子),相减 = 纯影子带(shadow-ref.mjs v3)。
# usage: run-material-doubao.sh <stem> <white|transparent|shadow>
set -e
STEM=$1
TARGET=${2:-white}
REPO=${REPO:-"G:/Individual work/workHub/compo"}
WORK=${WORK:-"$TEMP/compo-t01"}
CLI="$REPO/src/cli.ts"
TSX="$REPO/node_modules/tsx/dist/cli.mjs"
DB="${DB:-$REPO/corpus/ecommerce-listing/materials/reference/doubao/$STEM}"
R="$WORK/m2-$STEM"
OUT="$WORK/m2out-$STEM"
MULTI_FLAG=""
[ "${MULTIOK:-0}" = "1" ] && MULTI_FLAG="--multi-ok"
FEET=""; [ "$TARGET" = "shadow" ] && FEET=760

rm -rf "$R"; mkdir -p "$R/input" "$OUT"
cp "$DB/$STEM-cutout.png" "$R/input/subject.png"
cd "$R"
node "$TSX" "$CLI" new . --width 800 --height 800 >/dev/null

# ops-1: the subject only (the white base joins later for white/shadow —
# the shadow mode's transparent render must be base-free for the band math)
cat > ops-1.json <<'EOF'
[
  { "op": "addLayer", "layer": { "id": "subject", "kind": "image" }, "imageSource": "input/subject.png" }
]
EOF
node "$TSX" "$CLI" apply . ops-1.json >/dev/null

# fit: the subject PNG's own alpha bbox, long axis → 800 (FEET−8 anchored in
# shadow mode), centered
cd "$REPO"
R="$R" FEET="$FEET" node --input-type=module -e '
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const P = process.env.R;
const sub = await loadImage(readFileSync(join(P, "input/subject.png")));
const W = sub.width, H = sub.height;
const c = createCanvas(W, H); const x = c.getContext("2d"); x.drawImage(sub, 0, 0);
const d = x.getImageData(0, 0, W, H).data;
let minX = W, minY = H, maxX = -1, maxY = -1;
for (let py = 0; py < H; py++) for (let px = 0; px < W; px++)
  if (d[(py * W + px) * 4 + 3] > 16) {
    if (px < minX) minX = px; if (px > maxX) maxX = px;
    if (py < minY) minY = py; if (py > maxY) maxY = py;
  }
const bw = maxX - minX + 1, bh = maxY - minY + 1;
const budget = process.env.FEET ? Number(process.env.FEET) - 8 : 804;
const scale = budget / Math.max(bw, bh);
const tx = Math.round(400 - (minX + bw / 2) * scale);
const ty = process.env.FEET
  ? Math.round(Number(process.env.FEET) - (minY + bh) * scale)
  : Math.round(400 - (minY + bh / 2) * scale);
writeFileSync(join(P, "ops-fit.json"), JSON.stringify([{ op: "updateLayer", id: "subject",
  patch: { transform: { x: tx, y: ty, width: Math.round(W * scale), height: Math.round(H * scale) } } }]));
console.log(JSON.stringify({ bbox: [minX, minY, bw, bh], scale: +scale.toFixed(4), feet: process.env.FEET || "center" }));
'
cd "$R"
node "$TSX" "$CLI" apply . ops-fit.json >/dev/null

# cleanMatte polish: the Doubao alpha has real semi px — the defringe
# recolors residual fringe from the nearest opaque
cat > ops-cm.json <<'EOF'
[
  { "op": "cleanMatte", "id": "subject", "radius": 6, "minSaturation": 0.12, "maxLuminance": 0.45 }
]
EOF
node "$TSX" "$CLI" apply . ops-cm.json >/dev/null

cd "$REPO"
if [ "$TARGET" = "transparent" ]; then
  node "$TSX" "$CLI" render "$R" -o "$OUT/deliverable-transparent.png" >/dev/null
  node "$REPO/corpus/ecommerce-listing/accept/transparent.mjs" "$OUT/deliverable-transparent.png" --project "$R" --bg-hue "${BG_HUE:-0,0,0}" --fringe-max "${FRINGE_MAX:-1}" $MULTI_FLAG > "$OUT/verdict.json" || true
elif [ "$TARGET" = "shadow" ]; then
  # two-render pair: the PRE-shadow transparent = the pure product silhouette
  node "$TSX" "$CLI" render "$R" -o "$OUT/deliverable-transparent.png" >/dev/null
  # the white base joins (under the subject), then the shadow effect
  cat > "$R/ops-wb.json" <<'EOF'
[
  { "op": "importImage", "as": "white-base", "fill": { "width": 800, "height": 800, "background": "#ffffff" } },
  { "op": "addLayer", "layer": { "id": "white", "kind": "image", "imageFile": "images/white-base.png" } },
  { "op": "reorderLayer", "id": "white", "above": null }
]
EOF
  node "$TSX" "$CLI" apply "$R" "$R/ops-wb.json" >/dev/null
  cat > "$R/ops-sh.json" <<'EOF'
[
  { "op": "updateLayer", "id": "subject", "patch": { "effects": { "shadow": { "angle": -90, "distance": 20, "blur": 26, "color": [0, 0, 0], "opacity": 0.51 } } } }
]
EOF
  node "$TSX" "$CLI" apply "$R" "$R/ops-sh.json" >/dev/null
  node "$TSX" "$CLI" render "$R" -o "$OUT/deliverable-shadow.jpg" --quality 95 >/dev/null
  node "$REPO/corpus/ecommerce-listing/accept/shadow-ref.mjs" "$OUT/deliverable-transparent.png" "$OUT/deliverable-shadow.jpg" "$DB/$STEM-cutout.png" "$DB/$STEM-shadow.jpg" > "$OUT/verdict.json" || true
else
  cat > "$R/ops-wb.json" <<'EOF'
[
  { "op": "importImage", "as": "white-base", "fill": { "width": 800, "height": 800, "background": "#ffffff" } },
  { "op": "addLayer", "layer": { "id": "white", "kind": "image", "imageFile": "images/white-base.png" } },
  { "op": "reorderLayer", "id": "white", "above": null }
]
EOF
  node "$TSX" "$CLI" apply "$R" "$R/ops-wb.json" >/dev/null
  node "$TSX" "$CLI" render "$R" -o "$OUT/deliverable-white.jpg" --quality 95 >/dev/null
  node "$REPO/corpus/ecommerce-listing/accept/white-bg.mjs" "$OUT/deliverable-white.jpg" --bg 0,0,0 --bg-tol 30 --bg-max 100 $MULTI_FLAG > "$OUT/verdict.json" || true
fi
node -e 'const v=JSON.parse(require("fs").readFileSync(process.env.WORK+"/m2out-"+process.argv[1]+"/verdict.json"));console.log("VERDICT pass:",v.pass,"| parts:",(v.components||{}).parts);(v.failures||[]).forEach(f=>console.log("  -",f))' "$STEM"
