#!/usr/bin/env node
// region-keep.mjs — card-declared product region (the F13 fix shape):
// zero the alpha OUTSIDE a declared polygon (soft FEATHER px at the
// boundary), keep everything inside untouched. The trouser-overlapping-shoe
// class of wrong-subject content can't be fixed by color logic (black
// fabric ≡ black swoosh) — the card declares the region, the tool applies.
// usage: node region-keep.mjs <in.png> <out.png> <feather=8> x1,y1 x2,y2 ...
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync, writeFileSync } from "node:fs";

const pos = process.argv.slice(2);
const [inPath, outPath] = pos;
if (!inPath || !outPath || pos.length < 4) { console.error("usage: region-keep.mjs <in.png> <out.png> [feather] x1,y1 ..."); process.exit(2); }
const feather = Number(pos[2] ?? 8);
const poly = pos.slice(3).map((s) => s.split(",").map(Number));
const n = poly.length;

const img = await loadImage(readFileSync(inPath));
const W = img.width, H = img.height;
const cv = createCanvas(W, H);
const x = cv.getContext("2d");
x.drawImage(img, 0, 0);
const id = x.getImageData(0, 0, W, H);
const d = id.data;

// inside test (even-odd ray cast)
const inside = (px, py) => {
  let c = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (((yi > py) !== (yj > py)) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
};
// distance to the polygon edges (for the feather)
const segDist = (px, py, ax, ay, bx, by) => {
  const vx = bx - ax, vy = by - ay, wx = px - ax, wy = py - ay;
  const t = Math.max(0, Math.min(1, (wx * vx + wy * vy) / (vx * vx + vy * vy || 1)));
  const dx = px - (ax + t * vx), dy = py - (ay + t * vy);
  return Math.hypot(dx, dy);
};

let kept = 0, cut = 0, feathered = 0;
for (let y = 0; y < H; y++) for (let px = 0; px < W; px++) {
  const i = (y * W + px) * 4;
  if (d[i + 3] === 0) continue;
  if (inside(px, y)) {
    kept++;
    if (feather > 0) {
      let dist = Infinity;
      for (let k = 0, j = n - 1; k < n; j = k++) {
        const dd = segDist(px, y, poly[j][0], poly[j][1], poly[k][0], poly[k][1]);
        if (dd < dist) dist = dd;
      }
      if (dist < feather) { d[i + 3] = Math.round(d[i + 3] * (dist / feather)); feathered++; }
    }
  } else {
    d[i + 3] = 0;
    cut++;
  }
}
x.putImageData(id, 0, 0);
writeFileSync(outPath, cv.encodeSync("png"));
console.log(JSON.stringify({ in: inPath, poly: poly.length, kept, cut, feathered }));
