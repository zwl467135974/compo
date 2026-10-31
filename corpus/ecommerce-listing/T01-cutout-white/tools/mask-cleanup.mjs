#!/usr/bin/env node
// mask-cleanup.mjs — post-cut-subject mask repair for listing cutouts
// 抠图后蒙版修整:边缘腐蚀除彩晕 + 封闭孔洞整片擦除。
//
// Why this exists (run #1 attribution, 2026-10-31):
//   u2net keeps ENCLOSED background (headphone arc interior) and leaves a
//   1px semi-transparent fringe of the old background color along edges.
//   The white-bg deliverable then shows the old scene through holes and a
//   colored halo on edges. PS equivalent: erase enclosed bg + contract 1px.
//
// usage: node mask-cleanup.mjs <project-dir> [--layer subject] [--erode 1] [--dilate 2] [--keep-unrefined]
//   reads  <project>/images/<layer>.mask.png       (u2net output, layer space)
//          <project>/images/<layer>.<ext>          (the layer's own pixels)
//   writes <project>/input/<layer>.mask.clean.png  (re-import with setMask)
//
// The background test is material-agnostic: a pixel is "background-like"
// when it sits within TOLERANCE of the image's MEDIAN BORDER COLOR (sampled
// from the raw photo's 8px frame). Enclosed holes = masked-in ∧ background-
// like, dilated by --dilate px into the subject edge (eats the blend ring).
// The global erode by --erode px removes the semi-transparent fringe.
//
// Known constraint (software-defect candidate #2): strokePath target:mask
// needs a canvas-sized mask, so this tool writes a mask FILE re-imported via
// the setMask op instead — the manifest stays op-driven.

import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync, writeFileSync, statSync } from "node:fs";
import { join } from "node:path";

const proj = process.argv[2];
if (!proj || !statSync(proj, { throwIfNoEntry: false })?.isDirectory()) {
  console.error("usage: node mask-cleanup.mjs <project-dir> [--layer subject] [--erode 1] [--dilate 2]");
  process.exit(2);
}
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? Number(process.argv[i + 1]) : d; };
const li = process.argv.indexOf("--layer");
const layer = li >= 0 ? process.argv[li + 1] : "subject";
const ERODE = arg("erode", 1);
const DILATE = arg("dilate", 2);
const TOL = arg("tol", 26);

const maskPath = join(proj, "images", `${layer}.mask.png`);
// napi-rs loadImage mishandles Windows backslash paths as URLs — feed buffers
const mask = await loadImage(readFileSync(maskPath));
const W = mask.width, H = mask.height;

// the layer's own pixels — the raw photo as imported (native raster)
let raw;
try { raw = await loadImage(readFileSync(join(proj, "images", `${layer}.jpg`))); }
catch { raw = await loadImage(readFileSync(join(proj, "images", `${layer}.png`))); }
if (raw.width !== W || raw.height !== H) {
  console.error(`raster mismatch: mask ${W}x${H} vs layer ${raw.width}x${raw.height}`);
  process.exit(1);
}

const mc = createCanvas(W, H); const mx = mc.getContext("2d");
mx.drawImage(mask, 0, 0);
const M = mx.getImageData(0, 0, W, H).data;
const rc = createCanvas(W, H); const rx = rc.getContext("2d");
rx.drawImage(raw, 0, 0);
const R = rx.getImageData(0, 0, W, H).data;

const A = (i) => M[i * 4]; // mask alpha channel (raster masks are luma/alpha)

// median border color from the raw photo's 8px frame
const bs = [];
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  if (x < 8 || x >= W - 8 || y < 8 || y >= H - 8) {
    const i = (y * W + x) * 4;
    bs.push([R[i], R[i + 1], R[i + 2]]);
  }
}
const med = (arr) => { const s = arr.slice().sort((a, b) => a - b); return s[s.length >> 1]; };
const bg = [med(bs.map(p => p[0])), med(bs.map(p => p[1])), med(bs.map(p => p[2]))];
const bgLike = (i) => Math.abs(R[i * 4] - bg[0]) <= TOL && Math.abs(R[i * 4 + 1] - bg[1]) <= TOL && Math.abs(R[i * 4 + 2] - bg[2]) <= TOL;

// alpha bitmap of the mask
const m0 = new Uint8Array(W * H);
for (let i = 0; i < W * H; i++) m0[i] = A(i) > 128 ? 1 : 0;

const erodeN = (src, n) => {
  let cur = src;
  for (let k = 0; k < n; k++) {
    const out = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!cur[i]) continue;
      if (x === 0 || x === W - 1 || y === 0 || y === H - 1) continue;
      if (cur[i - 1] && cur[i + 1] && cur[i - W] && cur[i + W]) out[i] = 1;
    }
    cur = out;
  }
  return cur;
};
const dilateN = (src, n) => {
  let cur = src;
  for (let k = 0; k < n; k++) {
    const out = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (cur[i]) { out[i] = 1; continue; }
      if (x > 0 && cur[i - 1] || x < W - 1 && cur[i + 1] || y > 0 && cur[i - W] || y < H - 1 && cur[i + W]) out[i] = 1;
    }
    cur = out;
  }
  return cur;
};

// 1) global erode — kills the colored fringe
const eroded = ERODE > 0 ? erodeN(m0, ERODE) : m0;

// 2) enclosed background holes — color-FAMILY candidates + topological guard.
// Lighting shifts the hole's color away from the border sample (run #1:
// interior B=97 vs border B=0), so per-channel distances under-detect; a
// plain color-family test would eat a same-colored product (red shoe on
// red). The guard: a hole is a connected family-colored region FULLY
// SURROUNDED by mask — anything adjacent to the removed outer background
// is the product itself and stays.
const HUEW = arg("hue-width", 35), SMIN = arg("s-min", 0.25), VMIN = arg("v-min", 0.35);
const hsv = (r, g, b) => {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d > 0) {
    if (mx === r) h = ((g - b) / d) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60; if (h < 0) h += 360;
  }
  return [h, mx === 0 ? 0 : d / mx, mx / 255];
};
const bgHsv = hsv(bg[0], bg[1], bg[2]);
const hueDist = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };
const family = (i) => {
  const [h, s, v] = hsv(R[i * 4], R[i * 4 + 1], R[i * 4 + 2]);
  return hueDist(h, bgHsv[0]) <= HUEW && s >= SMIN && v >= VMIN;
};
const cand = new Uint8Array(W * H);
for (let i = 0; i < W * H; i++) if (eroded[i] && family(i)) cand[i] = 1;
// adjacency to removed background — computed on a CLOSED mask (dilate then
// erode) so single-px u2net noise inside the subject cannot fake a "leak"
// and disqualify a real enclosed hole
const closed = erodeN(dilateN(m0, 1), 1);
const adjBg = new Uint8Array(W * H);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const i = y * W + x;
  if (closed[i]) continue;
  if (x > 0) adjBg[i - 1] = 1; if (x < W - 1) adjBg[i + 1] = 1;
  if (y > 0) adjBg[i - W] = 1; if (y < H - 1) adjBg[i + W] = 1;
}
// keep only family components with zero contact with the outer background
const hole = new Uint8Array(W * H);
let holeN = 0, compN = 0;
const comp = new Uint8Array(W * H);
const stack = new Int32Array(W * H);
for (let s0 = 0; s0 < W * H; s0++) {
  if (!cand[s0] || comp[s0]) continue;
  let top = 0, touches = false;
  stack[top++] = s0; comp[s0] = 1;
  const members = [];
  while (top > 0) {
    const i = stack[--top];
    members.push(i);
    if (adjBg[i]) touches = true;
    const y = (i / W) | 0, x = i - y * W;
    for (let ny = Math.max(0, y - 1); ny <= Math.min(H - 1, y + 1); ny++)
      for (let nx = Math.max(0, x - 1); nx <= Math.min(W - 1, x + 1); nx++) {
        const j = ny * W + nx;
        if (cand[j] && !comp[j]) { comp[j] = 1; stack[top++] = j; }
      }
  }
  compN++;
  if (!touches) for (const i of members) { hole[i] = 1; holeN++; }
}
const holeBig = DILATE > 0 ? dilateN(hole, DILATE) : hole;

// final mask = eroded ∧ ¬holes, written back as luma
let out = new Uint8Array(W * H);
for (let i = 0; i < W * H; i++) out[i] = eroded[i] && !holeBig[i] ? 255 : 0;

// closing (--close, default 2): the erode that kills the colored fringe can
// also sever a thin physical connector (run #1: band↔cup yoke) — closing
// re-bridges gaps up to ~2r px while leaving straight boundaries neutral
const CLOSE = arg("close", 2);
if (CLOSE > 0) {
  const bin = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) bin[i] = out[i] ? 1 : 0;
  const re = erodeN(dilateN(bin, CLOSE), CLOSE);
  for (let i = 0; i < W * H; i++) out[i] = re[i] ? 255 : 0;
}
const od = mx.createImageData(W, H);
for (let i = 0; i < W * H; i++) {
  od.data[i * 4] = out[i]; od.data[i * 4 + 1] = out[i]; od.data[i * 4 + 2] = out[i]; od.data[i * 4 + 3] = 255;
}
mx.putImageData(od, 0, 0);

const outPath = join(proj, "input", `${layer}.mask.clean.png`);
writeFileSync(outPath, mc.toBuffer("image/png"));
console.log(JSON.stringify({
  mask: `${W}x${H}`, bgColor: bg, bgHsv: bgHsv.map(n => +n.toFixed(2)),
  erode: ERODE, dilate: DILATE, components: compN, holePx: holeN, out: outPath,
}));
