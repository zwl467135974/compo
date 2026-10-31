#!/usr/bin/env node
// mask-clean-render.mjs — render-feedback hole cleanup (pass 2 of the T01 flow)
// 渲染反馈孔洞清理:第一遍交付物上"残留背景色"就是孔洞本体(外背景已是白),
// 把画布空间的残留色区域经图层变换逆映射回蒙版栅格擦除。
//
// Why (run #1 attribution, 2026-10-31): raw-space color-family morphology
// (tools/mask-cleanup.mjs) either under-detects through lighting shifts or
// eats warm-lit subject pixels; measuring the RENDER is unambiguous — the
// same measurement the acceptance instrument uses.
//
// usage: node mask-clean-render.mjs <project-dir> <render.png> [--hue r,g,b] [--tol 60] [--dilate 2]
//   reads  <render.png> + manifest transform of --layer + images/<layer>.mask.png
//   writes <project>/input/<layer>.mask.clean.png  (re-import via setMask)
//
// Background detection on the render: pixels within --tol (Chebyshev) of
// --hue (default = the material's background color) — on the white-flattened
// render the only places the old background color survives are the enclosed
// holes and the edge blend ring. --dilate eats the ring into the subject edge
// (a 1-2px bite of dark subject edge is invisible on white).

import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync, writeFileSync, statSync } from "node:fs";
import { join } from "node:path";

const proj = process.argv[2];
const renderPath = process.argv[3];
if (!proj || !renderPath || !statSync(renderPath, { throwIfNoEntry: false })?.isFile()) {
  console.error("usage: node mask-clean-render.mjs <project-dir> <render.png> [--hue r,g,b] [--tol 60] [--dilate 2] [--layer subject]");
  process.exit(2);
}
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : d; };
const li = process.argv.indexOf("--layer");
const layer = li >= 0 ? process.argv[li + 1] : "subject";
const [HR, HG, HB] = (arg("hue", "0,0,0") || "0,0,0").split(",").map(Number);
const TOL = Number(arg("tol", 60));
const DIL = Number(arg("dilate", 2));
const CLOSE = Number(arg("close", 0));
const KEEP_LARGEST = process.argv.includes("--keep-largest");
const FLATTEN = process.argv.includes("--flatten");

const manifest = JSON.parse(readFileSync(join(proj, "manifest.json"), "utf8"));
const subj = manifest.layers.find((l) => l.id === layer);
if (!subj?.transform) { console.error("layer/transform not found"); process.exit(1); }
const tf = subj.transform;

const render = await loadImage(readFileSync(renderPath));
const W = render.width, H = render.height;
const rc = createCanvas(W, H); const rx = rc.getContext("2d");
if (FLATTEN) {
  // transparent deliverables: residual-bg detection needs an opaque proxy —
  // flatten the alpha render over white first (alpha-0 px would otherwise
  // carry undefined RGB)
  rx.fillStyle = "#ffffff"; rx.fillRect(0, 0, W, H);
}
rx.drawImage(render, 0, 0);
const D = rx.getImageData(0, 0, W, H).data;

// residual background color on the render (canvas space)
const bg = new Uint8Array(W * H);
let bgN = 0;
for (let i = 0; i < W * H; i++) {
  if (Math.abs(D[i * 4] - HR) <= TOL && Math.abs(D[i * 4 + 1] - HG) <= TOL && Math.abs(D[i * 4 + 2] - HB) <= TOL) { bg[i] = 1; bgN++; }
}
// dilate on canvas
let bgd = bg;
for (let k = 0; k < DIL; k++) {
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    if (bgd[i]) { out[i] = 1; continue; }
    if ((x > 0 && bgd[i - 1]) || (x < W - 1 && bgd[i + 1]) || (y > 0 && bgd[i - W]) || (y < H - 1 && bgd[i + W])) out[i] = 1;
  }
  bgd = out;
}

// mask (layer space) — erase where the canvas position maps to residual bg
const mask = await loadImage(readFileSync(join(proj, "images", `${layer}.mask.png`)));
const LW = mask.width, LH = mask.height;
const mc = createCanvas(LW, LH); const mx = mc.getContext("2d");
mx.drawImage(mask, 0, 0);
const M = mx.getImageData(0, 0, LW, LH).data;
const mOut = mx.createImageData(LW, LH);
const sx = LW / tf.width, sy = LH / tf.height; // doc → layer scale
let erased = 0;
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const i = y * W + x;
    if (!bgd[i]) continue;
    const lx = Math.round((x - tf.x) * sx), ly = Math.round((y - tf.y) * sy);
    if (lx < 0 || lx >= LW || ly < 0 || ly >= LH) continue;
    const j = ly * LW + lx;
    if (M[j * 4] > 0) { erased++; }
    mOut.data[j * 4] = 0; mOut.data[j * 4 + 1] = 0; mOut.data[j * 4 + 2] = 0; mOut.data[j * 4 + 3] = 255;
  }
}
// keep every non-erased mask px as-is
for (let j = 0; j < LW * LH; j++) {
  if (mOut.data[j * 4] === 0 && M[j * 4] > 0 && !mOut.data[j * 4 + 3]) { /* untouched below */ }
}
// the loop above only wrote erased px; rebuild full alpha properly
for (let j = 0; j < LW * LH; j++) {
  const wasErased = mOut.data[j * 4] === 0 && mOut.data[j * 4 + 3] === 255 && M[j * 4] > 0;
  if (!wasErased) {
    const v = M[j * 4];
    mOut.data[j * 4] = v; mOut.data[j * 4 + 1] = v; mOut.data[j * 4 + 2] = v; mOut.data[j * 4 + 3] = 255;
  } else {
    mOut.data[j * 4 + 3] = 255;
  }
}
// optional closing (--close): the erase can sever a thin connector that
// ran alongside the erased hole (run #1: the left yoke arm) — closing
// re-bridges gaps up to ~2r px, straight boundaries stay neutral
if (CLOSE > 0) {
  const bin = new Uint8Array(LW * LH);
  for (let j = 0; j < LW * LH; j++) bin[j] = mOut.data[j * 4] > 128 ? 1 : 0;
  const dil = (src) => {
    const out = new Uint8Array(LW * LH);
    for (let y = 0; y < LH; y++) for (let x = 0; x < LW; x++) {
      const i = y * LW + x;
      if (src[i]) { out[i] = 1; continue; }
      if ((x > 0 && src[i - 1]) || (x < LW - 1 && src[i + 1]) || (y > 0 && src[i - LW]) || (y < LH - 1 && src[i + LW])) out[i] = 1;
    }
    return out;
  };
  const ero = (src) => {
    const out = new Uint8Array(LW * LH);
    for (let y = 0; y < LH; y++) for (let x = 0; x < LW; x++) {
      const i = y * LW + x;
      if (!src[i] || x === 0 || x === LW - 1 || y === 0 || y === LH - 1) continue;
      if (src[i - 1] && src[i + 1] && src[i - LW] && src[i + LW]) out[i] = 1;
    }
    return out;
  };
  const bridged = ero(dil(dil(bin)));
  for (let j = 0; j < LW * LH; j++) { const v = bridged[j] ? 255 : 0; mOut.data[j * 4] = v; mOut.data[j * 4 + 1] = v; mOut.data[j * 4 + 2] = v; mOut.data[j * 4 + 3] = 255; }
}
// --keep-largest: everything disconnected from the main mask component is
// debris the closing re-added over hole slivers — invisible on the white
// deliverable, floating garbage on the transparent one (T02 run #1)
if (KEEP_LARGEST) {
  const bin = new Uint8Array(LW * LH);
  for (let j = 0; j < LW * LH; j++) bin[j] = mOut.data[j * 4] > 128 ? 1 : 0;
  const label = new Int32Array(LW * LH);
  const st = new Int32Array(LW * LH);
  let bestN = 0, bestId = 0, next = 0;
  for (let s0 = 0; s0 < LW * LH; s0++) {
    if (!bin[s0] || label[s0]) continue;
    next++; let top = 0, n = 0;
    st[top++] = s0; label[s0] = next;
    while (top > 0) {
      const p = st[--top]; n++;
      const py = (p / LW) | 0, px = p - py * LW;
      for (let ny = Math.max(0, py - 1); ny <= Math.min(LH - 1, py + 1); ny++)
        for (let nx = Math.max(0, px - 1); nx <= Math.min(LW - 1, px + 1); nx++) {
          const q = ny * LW + nx;
          if (bin[q] && !label[q]) { label[q] = next; st[top++] = q; }
        }
    }
    if (n > bestN) { bestN = n; bestId = next; }
  }
  for (let j = 0; j < LW * LH; j++) { const v = label[j] === bestId ? 255 : 0; mOut.data[j * 4] = v; mOut.data[j * 4 + 1] = v; mOut.data[j * 4 + 2] = v; mOut.data[j * 4 + 3] = 255; }
}
mx.putImageData(mOut, 0, 0);

const outPath = join(proj, "input", `${layer}.mask.clean.png`);
writeFileSync(outPath, mc.toBuffer("image/png"));
console.log(JSON.stringify({
  render: `${W}x${H}`, mask: `${LW}x${LH}`, bgHue: [HR, HG, HB], tol: TOL, dilate: DIL,
  residualPx: bgN, erasedMaskPx: erased, out: outPath,
}));
