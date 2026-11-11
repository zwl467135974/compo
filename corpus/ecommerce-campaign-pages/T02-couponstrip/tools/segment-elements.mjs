#!/usr/bin/env node
// segment-elements.mjs — cut the tutorial coupon-set's elements out of the
// flattened composite into alpha PNGs.
// The chinaz template PSD is FAKE-LAYERED: 393 real-named layer records all
// carry 0-area rects; pixels exist only in the composite (a real material
// problem, filed as the protocol requires). So segmentation is geometric:
// connected components of non-background ink, then a border flood-fill
// keys out the neutral-gray field (flood only — enclosed near-bg pixels
// inside elements survive).
// usage: node segment-elements.mjs <composite.(png|jpg)> <out-dir>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const src = process.argv[2];
const outDir = process.argv[3];
if (!src || !outDir) { console.error("usage: segment-elements.mjs <composite> <out-dir>"); process.exit(2); }
mkdirSync(outDir, { recursive: true });

const img = await loadImage(readFileSync(src));
const W = img.width, H = img.height;
const cv = createCanvas(W, H);
const ctx = cv.getContext("2d");
ctx.drawImage(img, 0, 0);
const d = ctx.getImageData(0, 0, W, H).data;

const px = (x, y) => { const i = (y * W + x) * 4; return [d[i], d[i + 1], d[i + 2], d[i + 3]]; };

// the field is the neutral light gray the set sits on PLUS each element's
// soft drop shadow (desaturated, darker) — both are low-saturation grays;
// the elements themselves are saturated (red/purple/gold) or enclosed white.
// satur = max-min; field = low satur && luma > 170 (bg ~240, shadows ~180+)
const corners = [[4, 4], [W - 5, 4], [4, H - 5], [W - 5, H - 5]].map(([x, y]) => px(x, y));
const bg = [0, 1, 2].map((k) => corners.reduce((s, c) => s + c[k], 0) / 4);
const isBg = (x, y) => { const [r, g, b] = px(x, y); const mx = Math.max(r, g, b), mn = Math.min(r, g, b); return mx - mn < 25 && (mx + mn) / 2 > 170; };

// connected components of non-bg ink (BFS, 4-neighbour, on a visited mask)
const seen = new Uint8Array(W * H);
const boxes = [];
for (let y0 = 0; y0 < H; y0++) for (let x0 = 0; x0 < W; x0++) {
  if (seen[y0 * W + x0] || isBg(x0, y0)) continue;
  const box = [x0, y0, x0, y0];
  const stack = [[x0, y0]];
  seen[y0 * W + x0] = 1;
  let n = 0;
  while (stack.length) {
    const [x, y] = stack.pop();
    n++;
    if (x < box[0]) box[0] = x; if (y < box[1]) box[1] = y;
    if (x > box[2]) box[2] = x; if (y > box[3]) box[3] = y;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H || seen[ny * W + nx] || isBg(nx, ny)) continue;
      seen[ny * W + nx] = 1;
      stack.push([nx, ny]);
    }
  }
  if (n > 200) boxes.push({ box, n }); // drop specks
}
// merge boxes pairwise until stable at gap ≤3 (glyph fragments of one
// element join their element; single-pass chains over-merge dense clusters)
const gap = (a, b) => Math.max(0, Math.max(a.box[0] - b.box[2], b.box[0] - a.box[2])) + Math.max(0, Math.max(a.box[1] - b.box[3], b.box[1] - a.box[3]));
const merged = boxes.slice();
for (let again = true; again;) {
  again = false;
  outer: for (let i = 0; i < merged.length; i++) for (let j = i + 1; j < merged.length; j++) {
    if (gap(merged[i], merged[j]) <= 3) {
      const a = merged[i], b = merged.splice(j, 1)[0];
      a.box[0] = Math.min(a.box[0], b.box[0]); a.box[1] = Math.min(a.box[1], b.box[1]);
      a.box[2] = Math.max(a.box[2], b.box[2]); a.box[3] = Math.max(a.box[3], b.box[3]);
      a.n += b.n;
      again = true;
      break outer;
    }
  }
}

// per element: alpha-key the field by border flood-fill of near-bg colors
const items = [];
for (const { box } of merged.sort((a, z) => a.box[1] - z.box[1] || a.box[0] - z.box[0])) {
  const [x0, y0, x2, y2] = box;
  const w = x2 - x0 + 1, h = y2 - y0 + 1;
  if (w < 40 || h < 30) continue; // not an element
  const ecv = createCanvas(w, h);
  const ectx = ecv.getContext("2d");
  ectx.drawImage(img, x0, y0, w, h, 0, 0, w, h);
  const ed = ectx.getImageData(0, 0, w, h);
  const ep = ed.data;
  const nearBg = (i) => { const mx = Math.max(ep[i], ep[i + 1], ep[i + 2]), mn = Math.min(ep[i], ep[i + 1], ep[i + 2]); return mx - mn < 25 && (mx + mn) / 2 > 170; };
  const kill = new Uint8Array(w * h);
  const stack = [];
  for (let x = 0; x < w; x++) { stack.push([x, 0], [x, h - 1]); }
  for (let y = 0; y < h; y++) { stack.push([0, y], [w - 1, y]); }
  while (stack.length) {
    const [x, y] = stack.pop();
    if (x < 0 || y < 0 || x >= w || y >= h) continue;
    const p = y * w + x;
    if (kill[p]) continue;
    const i = p * 4;
    if (!nearBg(i)) continue;
    kill[p] = 1;
    ep[i + 3] = 0;
    stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
  }
  ectx.putImageData(ed, 0, 0);
  const name = "coupon-" + String(items.length + 1).padStart(2, "0") + ".png";
  writeFileSync(join(outDir, name), ecv.toBuffer("image/png"));
  items.push({ file: name, box: [x0, y0, x2, y2], px: `${w}x${h}` });
  console.log("element", name, `${w}x${h}`, "at", x0 + "," + y0);
}
writeFileSync(join(outDir, "MANIFEST.json"), JSON.stringify({ source: src.split(/[\\/]/).pop(), composite: `${W}x${H}`, bg: bg.map((v) => Math.round(v)), count: items.length, items }, null, 2));
console.log("total elements:", items.length);
