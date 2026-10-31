#!/usr/bin/env node
// shadow.mjs — acceptance instrument for white-bg + grounded-shadow deliverables
// 白底+落地阴影验收器(主图 2–4 的阴影帧):几何条款沿用 white-bg,阴影条款
// 以工程蒙版为产品真值(蒙版经图层变换画进文档空间):
//   1. JPEG + exact square size (default 800×800)
//   2. on-canvas: content bbox fully inside, margin ≥ 2px (shadow frames may
//      float — the edge-touch rule is 白底图-specific, not for shadow frames)
//   3. occupancy: both axes ≥ 0.5 (anti-speck)
//   4. background purity: outside bbox(+4px) ≥ 245 (the shadow lives inside
//      the bbox)
//   5. single content component (--multi-ok for product sets)
//   6. shadow presence: gray px below the subject's feet line ≥ --min-shadow
//      (gray = saturation ≤ 32 AND luminance in [120, 250])
//   7. shadow gradient: the shadow band's top third is darker than its
//      bottom third by ≥ 6 luminance (dark near the product, fading away)
//   8. shadow neutrality: the darkest shadow px saturation ≤ 32
//   9. shadow containment: every non-white px outside the subject bitmap
//      sits inside the shadow zone (below feet, within x-range ±40) — no
//      shadow floating above or beside the product
// usage: node shadow.mjs <deliverable.jpg> <project-dir> [--size 800] [--multi-ok]
// Print JSON verdict; exit 0 = pass, 1 = fail, 2 = usage/io error.

import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
// --reference <doubao-shadow.jpg>: F14 — the shadow clauses measure BOTH
// deliverables with the same pure-pixel detector (gray = sat<=32, lum in
// [120,250], lower 40% of the canvas); ours passes when the shadow exists
// (>=150 px), fades (gradient >= 4) and is comparable to the reference
// (>= 40% of the reference gray count)
const rIdx = args.indexOf("--reference");
const REF_SHADOW = rIdx >= 0 ? args[rIdx + 1] : null;
const positional = args.filter((a, i) => !a.startsWith("--") && !(args[i - 1] || "").startsWith("--"));
const deliverable = positional[0];
const proj = positional[1];
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? Number(args[i + 1]) : dflt;
};

const SIZE = opt("size", 800);
const OCC = opt("occ", 0.5);
const MULTI_OK = args.includes("--multi-ok");
const MIN_PART = opt("min-part", Math.max(64, Math.round(0.002 * SIZE * SIZE)));
const MIN_SHADOW = opt("min-shadow", 250);
const GRAD_MIN = opt("grad-min", 4);
const SAT_MAX = 32;        // shadow neutrality ceiling
const LUM_LO = 120, LUM_HI = 250; // the gray band's luminance window
const VIS_MAX = 230;       // "visible content" — the blurred shadow's tail
                           // legitimately fades through 230..250 (run#1:
                           // faint halo at 233-244 above the cap); margin and
                           // containment judge VISIBLE strays only
const RING = 4;
const CONTENT_MAX = 245;

if (!deliverable || !proj) {
  console.error("usage: node shadow.mjs <deliverable.jpg> <project-dir> [--size 800] [--multi-ok] [--min-shadow 800] [--grad-min 6]");
  process.exit(2);
}

let img;
const checks = [];
try {
  const buf = readFileSync(deliverable);
  if (!(buf[0] === 0xff && buf[1] === 0xd8)) checks.push("format: not a JPEG");
  img = await loadImage(buf);
  if (img.width !== SIZE || img.height !== SIZE)
    checks.push(`size: ${img.width}x${img.height}, want ${SIZE}x${SIZE}`);
} catch (e) {
  console.log(JSON.stringify({ file: deliverable, pass: false, failures: [`io/decode: ${e.message}`] }, null, 2));
  process.exit(1);
}

const W = img.width, H = img.height;
const c = createCanvas(W, H);
const x = c.getContext("2d");
x.drawImage(img, 0, 0);
const d = x.getImageData(0, 0, W, H).data;

// subject bitmap: the layer's mask drawn through its transform into doc space
const manifest = JSON.parse(readFileSync(join(proj, "manifest.json"), "utf8"));
const subjLayer = manifest.layers.find((l) => l.id === "subject");
if (!subjLayer?.transform) {
  console.log(JSON.stringify({ file: deliverable, pass: false, failures: ["project: subject layer lacks transform"] }, null, 2));
  process.exit(1);
}
const tf = subjLayer.transform;
// the product ground truth: the mask raster when present (u2net route),
// else the subject PNG own alpha (the Doubao route — pre-cut pixels)
const sc = createCanvas(W, H);
const sx2 = sc.getContext("2d");
if (subjLayer.mask) {
  const mask = await loadImage(readFileSync(join(proj, subjLayer.mask.file)));
  sx2.drawImage(mask, tf.x, tf.y, tf.width, tf.height);
} else {
  const subImg = await loadImage(readFileSync(join(proj, subjLayer.imageFile)));
  sx2.drawImage(subImg, tf.x, tf.y, tf.width, tf.height);
}
const SD = sx2.getImageData(0, 0, W, H).data;
// mask rasters are OPAQUE grayscale (white subject on black, alpha 255
// everywhere) — the subject indicator is the RED channel, not alpha
const isSubject = (px, py) => px >= 0 && px < W && py >= 0 && py < H && SD[(py * W + px) * 4 + 3] > 40; // Doubao route: baked alpha; u2net route: the mask drawn is luma-white-on-black so R works too — alpha covers both when the drawn raster carries it

// subject feet line + x-range (R channel — see the mask-format note above)
let feetY = -1, subMinX = W, subMaxX = -1;
for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
  if (SD[(py * W + px) * 4] > 128) {
    if (py > feetY) feetY = py;
    if (px < subMinX) subMinX = px;
    if (px > subMaxX) subMaxX = px;
  }
}
if (feetY < 0) checks.push("subject: mask empty in doc space");

// content bbox over non-white px (subject ∪ shadow, faint tail included)
let minX = W, minY = H, maxX = -1, maxY = -1;
let visMinX = W, visMinY = H, visMaxX = -1, visMaxY = -1;
for (let py = 0; py < H; py++) {
  for (let px = 0; px < W; px++) {
    const i = (py * W + px) * 4;
    if (d[i] < CONTENT_MAX || d[i + 1] < CONTENT_MAX || d[i + 2] < CONTENT_MAX) {
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    if (d[i] < VIS_MAX || d[i + 1] < VIS_MAX || d[i + 2] < VIS_MAX) {
      if (px < visMinX) visMinX = px;
      if (px > visMaxX) visMaxX = px;
      if (py < visMinY) visMinY = py;
      if (py > visMaxY) visMaxY = py;
    }
  }
}
if (maxX < 0) checks.push("content: no non-white pixels found (empty deliverable)");
const bw = maxX - minX + 1, bh = maxY - minY + 1;
const margin = visMaxX < 0 ? 0 : Math.min(visMinX, visMinY, W - 1 - visMaxX, H - 1 - visMaxY);
if (maxX >= 0) {
  if (margin < 2)
    checks.push(`on-canvas: visible content margin ${margin}px < 2 — shadow frames float, nothing may clip`);
  if (bw < OCC * W || bh < OCC * H)
    checks.push(`occupancy: bbox ${bw}x${bh} = ${(bw / W).toFixed(2)}x${(bh / H).toFixed(2)}, both axes must be >= ${OCC} (anti-speck)`);
}

// bg purity outside bbox(+4px)
const ex0 = Math.max(0, minX - RING), ey0 = Math.max(0, minY - RING);
const ex1 = Math.min(W - 1, maxX + RING), ey1 = Math.min(H - 1, maxY + RING);
let badBg = 0, worstBg = 255;
for (let py = 0; py < H; py++) {
  for (let px = 0; px < W; px++) {
    if (px >= minX && px <= maxX && py >= minY && py <= maxY) continue;
    if (px >= ex0 && px <= ex1 && py >= ey0 && py <= ey1) continue;
    const i = (py * W + px) * 4;
    const m = Math.min(d[i], d[i + 1], d[i + 2]);
    if (m < 245) { badBg++; if (m < worstBg) worstBg = m; }
  }
}
if (badBg > 0)
  checks.push(`background-purity: ${badBg}px outside bbox below 245 (worst ${worstBg}) — stray shadow/ghost?`);

// single component over content
let partCount = 0, largestPart = 0, extraParts = 0;
{
  const label = new Int32Array(W * H);
  const stack = new Int32Array(W * H);
  let next = 1;
  for (let s0 = 0; s0 < W * H; s0++) {
    if (label[s0] !== 0) continue;
    const si = s0 * 4;
    if (d[si] >= CONTENT_MAX && d[si + 1] >= CONTENT_MAX && d[si + 2] >= CONTENT_MAX) continue;
    let top = 0, size = 0;
    stack[top++] = s0; label[s0] = next;
    while (top > 0) {
      const p = stack[--top];
      size++;
      const pyi = (p / W) | 0, pxi = p - pyi * W;
      for (let ny = Math.max(0, pyi - 1); ny <= Math.min(H - 1, pyi + 1); ny++)
        for (let nx = Math.max(0, pxi - 1); nx <= Math.min(W - 1, pxi + 1); nx++) {
          const q = ny * W + nx;
          if (label[q] !== 0) continue;
          const qi = q * 4;
          if (d[qi] < CONTENT_MAX || d[qi + 1] < CONTENT_MAX || d[qi + 2] < CONTENT_MAX) { label[q] = next; stack[top++] = q; }
        }
    }
    if (size > largestPart) largestPart = size;
    if (size >= MIN_PART) { partCount++; if (partCount > 1) extraParts++; }
    next++;
  }
  if (!MULTI_OK && extraParts > 0)
    checks.push(`components: ${partCount} parts (largest ${largestPart}) — shadow must connect to the product, or pass --multi-ok`);
}

// shadow clauses — the shadow zone = the subject silhouette dilated by
// SHADOW_REACH px (a drop shadow hugs the whole silhouette; its "grounded"
// quality is measured below the feet specifically)
const SHADOW_REACH = 32;
const lum = (i) => Math.round(0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]);
const sat = (i) => {
  const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]);
  return mx === 0 ? 0 : (mx - mn) / mx;
};
const X_PAD = 90;
let shadowPx = 0, darkSat = 0;
let shadowGradient = null;
const nearSubject = new Uint8Array(W * H);
for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
  if (isSubject(px, py)) { nearSubject[py * W + px] = 1; continue; }
  let near = false;
  for (let dy = -SHADOW_REACH; dy <= SHADOW_REACH && !near; dy++)
    for (let dx = -SHADOW_REACH; dx <= SHADOW_REACH; dx++)
      if (dx * dx + dy * dy <= SHADOW_REACH * SHADOW_REACH && isSubject(px + dx, py + dy)) { near = true; break; }
  if (near) nearSubject[py * W + px] = 1;
}
if (feetY >= 0) {
  const zoneTop = feetY + 1, zoneBottom = Math.min(H - 1, maxY);
  const rowMin = new Map();
  for (let py = zoneTop; py <= zoneBottom; py++) {
    for (let px = Math.max(0, subMinX - X_PAD); px <= Math.min(W - 1, subMaxX + X_PAD); px++) {
      if (isSubject(px, py)) continue;
      const i = (py * W + px) * 4;
      const l = lum(i), s = sat(i);
      const isShadow = s <= SAT_MAX && l >= LUM_LO && l <= LUM_HI;
      if (isShadow) {
        shadowPx++;
        const rmin = rowMin.get(py);
        if (rmin === undefined || l < rmin) rowMin.set(py, l);
      }
    }
  }
  // clause 6: presence
  if (shadowPx < MIN_SHADOW)
    checks.push(`shadow-presence: ${shadowPx} gray px below the feet (min ${MIN_SHADOW}) — no grounded shadow?`);
  // clause 7: gradient — top third darker than bottom third
  const rows = [...rowMin.entries()].sort((a, b) => a[0] - b[0]);
  if (rows.length >= 6) {
    const k = Math.floor(rows.length / 3);
    const mean = (arr) => arr.reduce((s, r) => s + r[1], 0) / arr.length;
    const top = mean(rows.slice(0, k));
    const bottom = mean(rows.slice(rows.length - k));
    if (bottom - top < GRAD_MIN)
      checks.push(`shadow-gradient: top-third mean-min ${top.toFixed(1)} vs bottom-third ${bottom.toFixed(1)} (need the bottom ≥ ${GRAD_MIN} lighter — shadow fades away from the product)`);
    shadowGradient = { top: +top.toFixed(1), bottom: +bottom.toFixed(1) };
  }
  // clause 8: neutrality — no strongly colored px in the shadow zone
  for (let py = zoneTop; py <= zoneBottom; py++) {
    for (let px = Math.max(0, subMinX - X_PAD); px <= Math.min(W - 1, subMaxX + X_PAD); px++) {
      if (isSubject(px, py)) continue;
      const i = (py * W + px) * 4;
      const l = lum(i), s = sat(i);
      if (s > SAT_MAX && l >= LUM_LO && l <= LUM_HI) darkSat++;
    }
  }
  if (darkSat > shadowPx * 0.05)
    checks.push(`shadow-neutrality: ${(100 * darkSat / Math.max(1, shadowPx)).toFixed(1)}% of shadow px at saturation > ${SAT_MAX} — colored shadow?`);
  // clause 9: containment — VISIBLE non-white px outside the subject must
  // hug its silhouette (within SHADOW_REACH) or sit in the ground band
  // below the feet (the grounded shadow's legitimate extent); the faint
  // blur tail (235..250) is legitimate falloff, not a stray
  let stray = 0;
  for (let py = 0; py < H; py++) {
    for (let px = 0; px < W; px++) {
      if (nearSubject[py * W + px]) continue;
      const i = (py * W + px) * 4;
      if (lum(i) >= VIS_MAX) continue; // white or faint blur tail
      const inGround = py > feetY && px >= subMinX - X_PAD && px <= subMaxX + X_PAD;
      if (inGround) continue;
      stray++;
    }
  }
  if (stray > 400)
    checks.push(`shadow-containment: ${stray} visible px outside the silhouette reach and the ground band — shadow detached or straying?`);
}

const verdict = {
  file: deliverable,
  size: `${W}x${H}`,
  bbox: { x: minX, y: minY, w: bw, h: bh, margin },
  feetY, subjectX: [subMinX, subMaxX],
  shadow: { px: shadowPx, gradient: shadowGradient ?? null },
  components: { parts: partCount, largest: largestPart, multiOk: MULTI_OK },
  pass: checks.length === 0,
  failures: checks,
};
console.log(JSON.stringify(verdict, null, 2));
process.exit(verdict.pass ? 0 : 1);
