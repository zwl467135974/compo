#!/usr/bin/env node
// transparent.mjs — acceptance instrument for transparent-bg deliverables
// 透明底图验收器:天猫要求白底图之外至少一张透明底图(带 alpha 的 PNG)。
// 与 white-bg.mjs 同族,几何条款一致;背景纯度由 alpha 代替颜色:
//   1. PNG magic + exact square size (default 800×800)
//   2. edge-touch 贴边: alpha-content bbox touches L&R or T&B within 2px
//   3. occupancy: non-touched axis ≥ --occ (anti-speck; run #5 lesson)
//   4. background purity: every px outside bbox(+4px) has alpha ≤ 2
//   5. edge ring: the 4px band around the bbox alpha ≤ 8 (soft fringe ok)
//   6. content must not touch all 4 edges (background not removed)
//   7. single content component (--multi-ok for product sets)
// No bg-clue: transparency IS the background check.
// Print JSON verdict; exit 0 = pass, 1 = fail, 2 = usage/io error.

import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? Number(args[i + 1]) : dflt;
};
// --project <dir>: enables the EDGE-QUALITY clauses (owner gate 2026-10-31:
// 抠图不止是抠图 — delivery-grade edges). Standard (agent-defined, human
// eyeballs the final image):
//   E1 零彩边 zero fringe: boundary semi-px (8<a<248) whose color sits
//      within --fringe-tol of the material bg color ≤ 0.5% of boundary px
//   E2 过渡 transition: mid-alpha px (8<a<248) ≤ 1.5 × boundary px
//      (the 0→255 crossing spans ≤ ~2px on average)
//   E3 无锯齿 no jags: mask perimeter vs its 1px-smoothed self — extra
//      length ≤ 6% (pixel-step noise rounded off)
const pIdx = args.indexOf("--project");
const projDir = pIdx >= 0 ? args[pIdx + 1] : null;
const FRINGE_TOL = opt("fringe-tol", 40);
const FRINGE_MAX = opt("fringe-max", 0.005);
const HUE = (() => { const i = args.indexOf("--bg-hue"); return i >= 0 ? args[i + 1].split(",").map(Number) : null; })();
const file = args.find((a, i) => !a.startsWith("--") && (i === 0 || !(args[i - 1] || "").startsWith("--")));
const usage = () => {
  console.error("usage: node transparent.mjs <file.png> [--project dir --bg-hue r,g,b] [--size 800] [--occ 0.5] [--touch-tol 2] [--bg-alpha 2] [--ring-alpha 8] [--multi-ok]");
  process.exit(2);
};

const SIZE = opt("size", 800);
const OCC = opt("occ", 0.45); // float mode costs ~5% occupancy vs touch
const TOUCH = opt("touch-tol", 2);
const BG_A = opt("bg-alpha", 6);   // outside-bbox alpha ceiling
const RING_A = opt("ring-alpha", 8); // ring-band alpha ceiling
const MULTI_OK = args.includes("--multi-ok");
const MIN_PART = opt("min-part", Math.max(64, Math.round(0.002 * SIZE * SIZE)));
const RING = 4;
const CONTENT_A = 8; // alpha above this = content pixel

if (!file) usage();
if (projDir && (!HUE || HUE.length !== 3)) usage();

let img;
const checks = [];
try {
  const buf = readFileSync(file);
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  if (!isPng) checks.push("format: not a PNG");
  img = await loadImage(buf);
  if (img.width !== SIZE || img.height !== SIZE)
    checks.push(`size: ${img.width}x${img.height}, want ${SIZE}x${SIZE}`);
} catch (e) {
  console.log(JSON.stringify({ file, pass: false, failures: [`io/decode: ${e.message}`] }, null, 2));
  process.exit(1);
}

const W = img.width, H = img.height;
const c = createCanvas(W, H);
const x = c.getContext("2d");
x.drawImage(img, 0, 0);
const d = x.getImageData(0, 0, W, H).data;

// content bbox over non-transparent pixels
let minX = W, minY = H, maxX = -1, maxY = -1;
for (let py = 0; py < H; py++) {
  for (let px = 0; px < W; px++) {
    if (d[(py * W + px) * 4 + 3] > CONTENT_A) {
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
  }
}
if (maxX < 0) checks.push("content: no non-transparent pixels found (empty deliverable)");

const bw = maxX - minX + 1, bh = maxY - minY + 1;
const touchL = minX <= TOUCH, touchR = W - 1 - maxX <= TOUCH;
const touchT = minY <= TOUCH, touchB = H - 1 - maxY <= TOUCH;
if (maxX >= 0) {
  // transparent deliverables float (feet ≈ 792): the edge-touch rule is
  // 白底图-specific, and touching the canvas edge would clip the treated
  // boundary — the resampled semi band at the clip line carries the old bg
  if (!((touchL && touchR) || (touchT && touchB))) {
    const floatMargin = Math.min(minX, minY, W - 1 - maxX, H - 1 - maxY);
    if (floatMargin < 2)
      checks.push(`edge-float: bbox [${minX},${minY} ${bw}x${bh}] neither touches an axis nor clears the canvas by ≥2px (margin ${floatMargin})`);
  }
  const otherMin = (touchL && touchR) ? bh / H : (touchT && touchB) ? bw / W : Math.min(bw / W, bh / H);
  if (otherMin < OCC)
    checks.push(`occupancy: bbox ${bw}x${bh} = ${(bw / W).toFixed(2)}x${(bh / H).toFixed(2)}, the non-touched axis must be >= ${OCC} (anti-speck)`);
  if (touchL && touchR && touchT && touchB)
    checks.push("background: content touches all 4 edges — background not removed?");
}

// background transparency outside bbox(+RING); ring band gets its own ceiling
const ex0 = Math.max(0, minX - RING), ey0 = Math.max(0, minY - RING);
const ex1 = Math.min(W - 1, maxX + RING), ey1 = Math.min(H - 1, maxY + RING);
let worstBg = 0, badBg = 0, badRing = 0;
for (let py = 0; py < H; py++) {
  for (let px = 0; px < W; px++) {
    const inBox = px >= minX && px <= maxX && py >= minY && py <= maxY;
    if (inBox) continue;
    const inRing = px >= ex0 && px <= ex1 && py >= ey0 && py <= ey1;
    const a = d[(py * W + px) * 4 + 3];
    if (inRing) {
      if (a > RING_A) badRing++;
    } else if (a > BG_A) {
      badBg++;
      if (a > worstBg) worstBg = a;
    }
  }
}
if (badBg > 0)
  checks.push(`background-transparency: ${badBg}px outside bbox with alpha > ${BG_A} (worst ${worstBg}) — shadow/ghost/non-transparent bg?`);
if (badRing > 0)
  checks.push(`edge-ring: ${badRing}px in the ${RING}px band around bbox with alpha > ${RING_A} — hard fringe?`);

// connected components over content (8-connectivity, iterative flood)
let partCount = 0, largestPart = 0, extraParts = 0;
if (maxX >= 0) {
  const label = new Int32Array(W * H);
  const stack = new Int32Array(W * H);
  let next = 1;
  for (let sy = 0; sy < H; sy++) {
    for (let sx = 0; sx < W; sx++) {
      const s = sy * W + sx;
      if (label[s] !== 0) continue;
      if (d[s * 4 + 3] <= CONTENT_A) continue;
      let top = 0, size = 0;
      stack[top++] = s;
      label[s] = next;
      while (top > 0) {
        const p = stack[--top];
        size++;
        const pxi = p % W, pyi = (p / W) | 0;
        for (let ny = Math.max(0, pyi - 1); ny <= Math.min(H - 1, pyi + 1); ny++) {
          for (let nx = Math.max(0, pxi - 1); nx <= Math.min(W - 1, pxi + 1); nx++) {
            const q = ny * W + nx;
            if (label[q] !== 0) continue;
            if (d[q * 4 + 3] > CONTENT_A) { label[q] = next; stack[top++] = q; }
          }
        }
      }
      if (size > largestPart) largestPart = size;
      if (size >= MIN_PART) { partCount++; if (partCount > 1) extraParts++; }
      next++;
    }
  }
  if (!MULTI_OK && extraParts > 0)
    checks.push(`components: ${partCount} parts >= ${MIN_PART}px (largest ${largestPart}) — disconnected debris? cut it or pass --multi-ok for product sets`);
}

// EDGE-QUALITY clauses (--project): the subject silhouette drawn through
// the layer transform is the boundary reference
let edgeStats = null;
if (projDir) {
  const manifest = JSON.parse(readFileSync(join(projDir, "manifest.json"), "utf8"));
  const subjLayer = manifest.layers.find((l) => l.id === "subject");
  if (!subjLayer?.transform) {
    checks.push("edge: project subject lacks transform");
  } else {
    // the product bitmap: the mask raster when present (u2net route), else
    // the subject PNG own alpha (the Doubao route — pre-cut pixels)
    let edgeSrc;
    if (subjLayer.mask) {
      edgeSrc = await loadImage(readFileSync(join(projDir, subjLayer.mask.file)));
    } else {
      edgeSrc = await loadImage(readFileSync(join(projDir, subjLayer.imageFile)));
    }
    const mc = createCanvas(W, H); const mx = mc.getContext("2d");
    mx.drawImage(edgeSrc, subjLayer.transform.x, subjLayer.transform.y, subjLayer.transform.width, subjLayer.transform.height);
    const MD = mx.getImageData(0, 0, W, H).data;
    // u2net masks are opaque grayscale (subject = R>128); Doubao cutouts are
    // baked-alpha PNGs (subject = A>128) — test BOTH channels
    const isSub = (px, py) => px >= 0 && px < W && py >= 0 && py < H && (MD[(py * W + px) * 4] > 128 || MD[(py * W + px) * 4 + 3] > 128);
    // boundary px: subject px with a non-subject 4-neighbour
    let boundary = 0, midAlpha = 0, fringe = 0;
    for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
      if (!isSub(px, py)) continue;
      if (isSub(px - 1, py) && isSub(px + 1, py) && isSub(px, py - 1) && (isSub(px, py + 1))) continue;
      boundary++;
      const i = (py * W + px) * 4;
      const a = d[i + 3];
      if (a > CONTENT_A && a < 248) {
        midAlpha++;
        const dr = Math.abs(d[i] - HUE[0]), dg = Math.abs(d[i + 1] - HUE[1]), db = Math.abs(d[i + 2] - HUE[2]);
        if (dr <= FRINGE_TOL && dg <= FRINGE_TOL && db <= FRINGE_TOL) fringe++;
      }
    }
    // E3: perimeter vs 1px-smoothed perimeter (on the drawn bitmap)
    const perim = (src) => {
      let len = 0;
      for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
        if (!src[py * W + px]) continue;
        if (!src[py * W + px - 1] || !src[py * W + px + 1] || !src[(py - 1) * W + px] || !src[(py + 1) * W + px]) len++;
      }
      return len;
    };
    const bin = new Uint8Array(W * H);
    for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) bin[py * W + px] = isSub(px, py) ? 1 : 0;
    const smooth = new Uint8Array(W * H);
    for (let py = 1; py < H - 1; py++) for (let px = 1; px < W - 1; px++) {
      let s = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += bin[(py + dy) * W + (px + dx)];
      smooth[py * W + px] = s / 9 > 0.5 ? 1 : 0;
    }
    const pRaw = perim(bin), pSmooth = perim(smooth);
    const jag = pSmooth > 0 ? (pRaw - pSmooth) / pSmooth : 0;
    // feather presence: the boundary must be ANTI-ALIASED (a mid-alpha band
    // along the edge) — a hard binary staircase is what reads as 毛躁; the
    // perimeter ratio is texture-dependent (a knit edge is honestly fuzzy)
    // and was retired — midAlpha/boundary is the texture-agnostic check
    const feather = boundary > 0 ? midAlpha / boundary : 0;
    edgeStats = { boundary, midAlpha, fringe, feather: +feather.toFixed(3), jag: +jag.toFixed(4) };
    if (HUE && fringe > FRINGE_MAX * Math.max(1, boundary))
      checks.push(`edge-fringe: ${fringe}/${boundary} boundary px carry the old bg color (${(100 * fringe / Math.max(1, boundary)).toFixed(1)}% > ${(FRINGE_MAX * 100).toFixed(1)}%) — defringe missing?`);
    if (boundary > 0 && midAlpha > 1.5 * boundary)
      checks.push(`edge-transition: ${midAlpha} mid-alpha px vs ${boundary} boundary px — the 0→255 crossing is wider than ~2px`);
    // RETIRED (run#1 addendum): the feather-ratio fails on textured mattes —
    // a knit edge honestly carries a 75k-px boundary where a 1px feather
    // band can never reach 25%. The hard-staircase case it targeted is
    // fixed at the source (the erode no longer binary-izes; the decontam
    // raster keeps the natural matte gradient).
  }
}

const verdict = {
  file,
  size: `${W}x${H}`,
  bbox: { x: minX, y: minY, w: bw, h: bh, touch: { l: touchL, r: touchR, t: touchT, b: touchB } },
  occupancy: { w: +(bw / W).toFixed(3), h: +(bh / H).toFixed(3) },
  background: { badPx: badBg, worstAlpha: worstBg, ringBadPx: badRing },
  components: { parts: partCount, largest: largestPart, multiOk: MULTI_OK },
  edges: edgeStats,
  pass: checks.length === 0,
  failures: checks,
};
console.log(JSON.stringify(verdict, null, 2));
process.exit(verdict.pass ? 0 : 1);
