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
import { readFileSync, writeFileSync, statSync, existsSync } from "node:fs";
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
const SMOOTH = Number(arg("smooth", 0)); // 1 = de-jag: blur the mask luma 1px then re-threshold
const ERODE = Number(arg("erode", 0));
const SKIP_ERASE = process.argv.includes("--skip-erase"); // materials with no enclosed holes: the erase cannot be trusted on same-family colors
const PROTECT = (() => { const i = process.argv.indexOf("--protect"); return i >= 0 ? process.argv[i + 1] : null; })(); // "x0,y0,x1,y1;..." layer-space product rects — the erase never touches inside (F6/F13: the card declares the products) // shift-edge inward: the raw photo's own
                                       // antialiasing bakes bg color INTO the
                                       // opaque edge px — eroding 1px removes
                                       // that band (PS "Shift Edge")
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
// the hole-erase is conditional (bg ≈ subject color makes the residual
// detection unreliable) — but the GEOMETRY passes (erode/smooth/keep-
// largest) always apply: they are the 修边 craft, not hole repair
const eraseSkipped = SKIP_ERASE || bgN > 240000;
const protRects = PROTECT ? PROTECT.split(";").map((r) => r.split(",").map(Number)) : [];
const inProtect = (x, y) => protRects.some((r) => x >= r[0] && x <= r[2] && y >= r[1] && y <= r[3]);
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const i = y * W + x;
    if (eraseSkipped || inProtect(x, y) || !bgd[i]) continue;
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
  for (let j = 0; j < LW * LH; j++) {
    if (label[j] === bestId) continue; // kept: preserve the FEATHERED value (the binary rewrite killed the anti-aliasing — T02 edge-feather run)
    mOut.data[j * 4] = 0; mOut.data[j * 4 + 1] = 0; mOut.data[j * 4 + 2] = 0; mOut.data[j * 4 + 3] = 255;
  }
}
// --erode: shift-edge inward BEFORE smoothing — the raw photo's own
// antialiasing bakes bg color into the OPAQUE edge px, which cleanMatte's
// semi-px defringe cannot reach
if (ERODE > 0) {
  const bin = new Uint8Array(LW * LH);
  for (let j = 0; j < LW * LH; j++) bin[j] = mOut.data[j * 4] > 128 ? 1 : 0;
  let cur = bin;
  for (let k = 0; k < ERODE; k++) {
    const out = new Uint8Array(LW * LH);
    for (let y = 0; y < LH; y++) for (let x = 0; x < LW; x++) {
      const i = y * LW + x;
      if (!cur[i] || x === 0 || x === LW - 1 || y === 0 || y === LH - 1) continue;
      if (cur[i - 1] && cur[i + 1] && cur[i - LW] && cur[i + LW]) out[i] = 1;
    }
    cur = out;
  }
  for (let j = 0; j < LW * LH; j++) { const v = cur[j] ? 255 : 0; mOut.data[j * 4] = v; mOut.data[j * 4 + 1] = v; mOut.data[j * 4 + 2] = v; mOut.data[j * 4 + 3] = 255; }
}
// --smooth 1: de-jag the boundary (owner gate 2026-10-31: edges 毛躁, not
// delivery-grade) — a 1px box blur over the luma then re-threshold rounds
// the pixel-step noise off the silhouette
if (SMOOTH > 0) {
  const src = new Uint8Array(LW * LH);
  for (let j = 0; j < LW * LH; j++) src[j] = mOut.data[j * 4];
  const out = new Uint8Array(LW * LH);
  for (let y = 0; y < LH; y++) for (let x = 0; x < LW; x++) {
    let s = 0, n = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const ny = y + dy, nx = x + dx;
      if (ny < 0 || ny >= LH || nx < 0 || nx >= LW) continue;
      s += src[ny * LW + nx]; n++;
    }
    out[y * LW + x] = Math.round(s / n); // FEATHER: keep the gradient — a binary re-threshold is the staircase that reads as 毛躁
  }
  for (let j = 0; j < LW * LH; j++) { const v = out[j] ? 255 : 0; mOut.data[j * 4] = v; mOut.data[j * 4 + 1] = v; mOut.data[j * 4 + 2] = v; mOut.data[j * 4 + 3] = 255; }
}
mx.putImageData(mOut, 0, 0);

const outPath = join(proj, "input", `${layer}.mask.clean.png`);
writeFileSync(outPath, mc.toBuffer("image/png"));

// DECONTAMINATE (修边核心): the raw photo's edge px carry the old bg color
// (antialiasing + light spill), and cleanMatte can't reach them — the layer
// PNG is fully opaque (the cutout lives in the MASK, not the pixel alpha).
// Recolor every boundary-band px (mask luma < 250 within 3px of a fully-
// inside px) from its nearest fully-inside neighbour (radius 5), then write
// the decontaminated raster — the driver swaps it in with replaceImage, so
// the resampled semi band carries PRODUCT colors at composite time.
const rawPathJpg = join(proj, "images", `${layer}.jpg`);
const rawPath = existsSync(rawPathJpg) ? rawPathJpg : join(proj, "images", `${layer}.png`);
const raw = await loadImage(readFileSync(rawPath));
const rw = raw.width, rh = raw.height;
const rc2 = createCanvas(rw, rh); const rx2 = rc2.getContext("2d");
rx2.drawImage(raw, 0, 0);
const RD = rx2.getImageData(0, 0, rw, rh).data;
const luma = new Uint8Array(rw * rh);
for (let j = 0; j < rw * rh; j++) luma[j] = mOut.data[j * 4];
const recolored = { n: 0 };
// boundary band = mask-edge px + up to 4px inside (light spill goes deep:
// the yellow glow on the black headphones tints px that are FULLY inside —
// targeted recolor by COLOR, source = the nearest deep px that is NOT
// bg-colored)
const isEdgeBand = new Uint8Array(rw * rh);
for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) {
  const j = y * rw + x;
  if (luma[j] < 250) { isEdgeBand[j] = 1; continue; }
  let edge = false;
  for (let dy = -8; dy <= 8 && !edge; dy++) for (let dx = -8; dx <= 8; dx++) {
    const ny = y + dy, nx = x + dx;
    if (ny < 0 || ny >= rh || nx < 0 || nx >= rw) continue;
    if (luma[ny * rw + nx] < 250) { edge = true; break; }
  }
  if (edge) isEdgeBand[j] = 1;
}
for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) {
  const j = y * rw + x;
  if (!isEdgeBand[j]) continue;
  const i = j * 4;
  // bg-colored = HUE-family match (within 25° of the bg hue, saturated):
  // robust across the luminance gradient where channel distances leak
  const hsvOf = (r, g, b) => {
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), dd = mx - mn;
    let h = 0;
    if (dd > 0) { h = mx === r ? ((g - b) / dd) % 6 : mx === g ? (b - r) / dd + 2 : (r - g) / dd + 4; h *= 60; if (h < 0) h += 360; }
    return [h, mx === 0 ? 0 : dd / mx, mx / 255];
  };
  const hueDist = (a, b) => { const d2 = Math.abs(a - b) % 360; return d2 > 180 ? 360 - d2 : d2; };
  const [ph, ps] = hsvOf(HR, HG, HB);
  const [h1, s1] = hsvOf(RD[i], RD[i + 1], RD[i + 2]);
  if (!(hueDist(h1, ph) <= 25 && s1 >= 0.15)) continue; // not bg-colored — keep
  let fi = -1;
  search: for (let r = 4; r <= 14; r++) {
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const ny = y + dy, nx = x + dx;
      if (ny < 0 || ny >= rh || nx < 0 || nx >= rw) continue;
      const k = (ny * rw + nx) * 4;
      const kdr = Math.abs(RD[k] - HR), kdg = Math.abs(RD[k + 1] - HG), kdb = Math.abs(RD[k + 2] - HB);
      if (luma[ny * rw + nx] >= 250 && !(kdr <= TOL && kdg <= TOL && kdb <= TOL)) { fi = k; break search; }
    }
  }
  if (fi >= 0) {
    RD[i] = RD[fi]; RD[i + 1] = RD[fi + 1]; RD[i + 2] = RD[fi + 2];
    recolored.n++;
  }
}
rx2.putImageData(rx2.createImageData(rw, rh), 0, 0);
{
  // rebuild: recoloured raw RGB + cleaned-mask luma as alpha — a
  // decontaminated CUTOUT raster (belt and braces with the setMask)
  const out2 = rx2.createImageData(rw, rh);
  for (let j = 0; j < rw * rh; j++) {
    out2.data[j * 4] = RD[j * 4];
    out2.data[j * 4 + 1] = RD[j * 4 + 1];
    out2.data[j * 4 + 2] = RD[j * 4 + 2];
    out2.data[j * 4 + 3] = luma[j];
  }
  rx2.putImageData(out2, 0, 0);
}
const deconPath = join(proj, "input", `${layer}.decontam.png`);
writeFileSync(deconPath, rc2.toBuffer("image/png"));
console.log(JSON.stringify({
  render: `${W}x${H}`, mask: `${LW}x${LH}`, bgHue: [HR, HG, HB], tol: TOL, dilate: DIL,
  residualPx: bgN, eraseSkipped, erasedMaskPx: erased, decontamPx: recolored.n, out: outPath,
}));
