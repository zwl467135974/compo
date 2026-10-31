#!/usr/bin/env node
// color-key-mask.mjs — agent-side matte for UNIFORM-background materials
// 均匀背景素材的色键蒙版:当 ML 抠图在低对比主体上失败时的标准替代手法
// (PS 修图师对影棚均匀底也不用"选择主体"——直接色键/魔棒点底)。
//
// Why (run #2 attribution, 2026-10-31): white watch on light-gray studio bg —
// u2net latched onto a 24×28 px buckle speck, u2netp found 205×207. Both
// useless. The bg is uniform (border-median), so a color key with
// morphological cleanup segments it deterministically.
//
// usage: node color-key-mask.mjs <project-dir> [--layer subject] [--tol 14] [--close 3]
//   reads  <project>/images/<layer>.jpg|png      (the raw raster)
//   writes <project>/images/<layer>.mask.png     (agent-generated matte)
// The fit + render-feedback cleanup steps read the same mask path, so the
// rest of the pipeline (run-material.sh) is unchanged.

import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync, writeFileSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";

const proj = process.argv[2];
if (!proj || !statSync(proj, { throwIfNoEntry: false })?.isDirectory()) {
  console.error("usage: node color-key-mask.mjs <project-dir> [--layer subject] [--tol 14] [--close 3]");
  process.exit(2);
}
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? Number(process.argv[i + 1]) : d; };
const li = process.argv.indexOf("--layer");
const layer = li >= 0 ? process.argv[li + 1] : "subject";
const TOL = arg("tol", 14);
const CLOSE = arg("close", 3);

const imgPathJpg = join(proj, "images", `${layer}.jpg`);
const imgPath = existsSync(imgPathJpg) ? imgPathJpg : join(proj, "images", `${layer}.png`);
const raw = await loadImage(readFileSync(imgPath));
const W = raw.width, H = raw.height;
const c = createCanvas(W, H); const x = c.getContext("2d");
x.drawImage(raw, 0, 0);
const R = x.getImageData(0, 0, W, H).data;

// median border color (8px frame)
const bs = [];
for (let y = 0; y < H; y++) for (let px = 0; px < W; px++)
  if (px < 8 || px >= W - 8 || y < 8 || y >= H - 8) { const i = (y * W + px) * 4; bs.push([R[i], R[i + 1], R[i + 2]]); }
const med = (a) => { const s = a.slice().sort((p, q) => p - q); return s[s.length >> 1]; };
const bg = [med(bs.map(p => p[0])), med(bs.map(p => p[1])), med(bs.map(p => p[2]))];
// smoothness gate: a studio backdrop is perfectly smooth; a product surface
// has texture (leather pores, stitching) even when its COLOR equals the bg.
// SMAX caps the local 3×3 luma std-dev for "background" px — run #2: the
// watch band's gray equals the backdrop gray, only texture separates them.
const SMAX = arg("smax", 2.5);
const luma = (i) => 0.299 * R[i * 4] + 0.587 * R[i * 4 + 1] + 0.114 * R[i * 4 + 2];
const smooth = (y, px) => {
  let s = 0, s2 = 0, n = 0;
  for (let ny = Math.max(0, y - 1); ny <= Math.min(H - 1, y + 1); ny++)
    for (let nx = Math.max(0, px - 1); nx <= Math.min(W - 1, px + 1); nx++) {
      const l = luma((ny * W + nx) * 4); s += l; s2 += l * l; n++;
    }
  const mean = s / n;
  return Math.sqrt(Math.max(0, s2 / n - mean * mean)) <= SMAX;
};
const bgLike = (i) => Math.abs(R[i * 4] - bg[0]) <= TOL && Math.abs(R[i * 4 + 1] - bg[1]) <= TOL && Math.abs(R[i * 4 + 2] - bg[2]) <= TOL;

const dil = (src) => {
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let px = 0; px < W; px++) {
    const i = y * W + px;
    if (src[i]) { out[i] = 1; continue; }
    if ((px > 0 && src[i - 1]) || (px < W - 1 && src[i + 1]) || (y > 0 && src[i - W]) || (y < H - 1 && src[i + W])) out[i] = 1;
  }
  return out;
};
const ero = (src) => {
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let px = 0; px < W; px++) {
    const i = y * W + px;
    if (!src[i] || px === 0 || px === W - 1 || y === 0 || y === H - 1) continue;
    if (src[i - 1] && src[i + 1] && src[i - W] && src[i + W]) out[i] = 1;
  }
  return out;
};

// subject = NOT (background-colored AND smooth), closed for coherence
let m = new Uint8Array(W * H);
for (let y = 0; y < H; y++) for (let px = 0; px < W; px++) {
  const i = y * W + px;
  if (bgLike(i) && smooth(y, px)) m[i] = 0; else m[i] = 1;
}
if (CLOSE > 0) m = ero(dil(dil(m, CLOSE), CLOSE)); // closing fills pinholes in the subject

// keep the largest connected component
const label = new Int32Array(W * H);
const stack = new Int32Array(W * H);
let best = 0, bestN = 0, next = 0;
for (let s = 0; s < W * H; s++) {
  if (!m[s] || label[s]) continue;
  next++; let top = 0, n = 0;
  stack[top++] = s; label[s] = next;
  while (top > 0) {
    const p = stack[--top]; n++;
    const py = (p / W) | 0, px = p - py * W;
    for (let ny = Math.max(0, py - 1); ny <= Math.min(H - 1, py + 1); ny++)
      for (let nx = Math.max(0, px - 1); nx <= Math.min(W - 1, px + 1); nx++) {
        const q = ny * W + nx;
        if (m[q] && !label[q]) { label[q] = next; stack[top++] = q; }
      }
  }
  if (n > bestN) { bestN = n; best = next; }
}
for (let i = 0; i < W * H; i++) m[i] = label[i] === best ? 1 : 0;

// fill enclosed background-colored holes inside the subject
const hole = new Uint8Array(W * H);
for (let i = 0; i < W * H; i++) if (!m[i] && bgLike(i)) hole[i] = 1;
// flood bg-connected holes from the border; those are the OUTSIDE, keep out
const outside = new Uint8Array(W * H);
{
  const st = [];
  for (let px = 0; px < W; px++) { if (hole[px]) { outside[px] = 1; st.push(px); } if (hole[(H - 1) * W + px]) { outside[(H - 1) * W + px] = 1; st.push((H - 1) * W + px); } }
  for (let y = 0; y < H; y++) { if (hole[y * W]) { outside[y * W] = 1; st.push(y * W); } if (hole[y * W + W - 1]) { outside[y * W + W - 1] = 1; st.push(y * W + W - 1); } }
  while (st.length) {
    const p = st.pop();
    const py = (p / W) | 0, px = p - py * W;
    for (let ny = Math.max(0, py - 1); ny <= Math.min(H - 1, py + 1); ny++)
      for (let nx = Math.max(0, px - 1); nx <= Math.min(W - 1, px + 1); nx++) {
        const q = ny * W + nx;
        if (hole[q] && !outside[q]) { outside[q] = 1; st.push(q); }
      }
  }
}
// subject mask = m ∨ (holes not connected to the outside are bg showing
// through → still NOT subject → leave 0). m already excludes bgLike px, so
// nothing to fill: enclosed bg-colored px stay transparent.
void hole;

const od = x.createImageData(W, H);
let on = 0, minX = W, minY = H, maxX = -1, maxY = -1;
for (let i = 0; i < W * H; i++) {
  const v = m[i] ? 255 : 0;
  od.data[i * 4] = v; od.data[i * 4 + 1] = v; od.data[i * 4 + 2] = v; od.data[i * 4 + 3] = 255;
  if (m[i]) { on++; const py = (i / W) | 0, px = i - py * W; if (px < minX) minX = px; if (px > maxX) maxX = px; if (py < minY) minY = py; if (py > maxY) maxY = py; }
}
x.putImageData(od, 0, 0);
writeFileSync(join(proj, "images", `${layer}.mask.png`), c.toBuffer("image/png"));
console.log(JSON.stringify({
  raster: `${W}x${H}`, bgColor: bg, tol: TOL, close: CLOSE,
  subjectPx: on, coverage: +(on / (W * H)).toFixed(3),
  bbox: maxX < 0 ? null : [minX, minY, maxX - minX + 1, maxY - minY + 1],
}));
