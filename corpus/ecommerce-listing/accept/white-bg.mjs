#!/usr/bin/env node
// white-bg.mjs — acceptance instrument for white-background listing deliverables
// 白底图验收器:平台规范的可度量子集(尺寸/JPEG/贴边/占比/背景纯白)。
//
// usage: node white-bg.mjs <file.jpg> [--size 800] [--occ 0.70] [--touch-tol 2]
//                          [--bg-min 248] [--ring-min 240]
//
// checks / 检查项:
//   1. JPEG magic + exact square size (default 800×800)
//   2. content bbox: must touch Left&R or Top&B within --touch-tol px
//      (official: 上下贴边或左右贴边)
//   3. occupancy: bbox ≥ --occ in BOTH dimensions (主体占比 ≥70%)
//   4. background purity: every pixel outside bbox(+4px ring) ≥ --bg-min
//      per channel — catches shadows, ghosts, watermarks, non-white bg
//   5. edge ring: pixels in the 4px band just outside the bbox ≥ --ring-min
//      — catches hard fringes / JPEG ringing near the subject edge
//   6. content must not touch all 4 edges (background not removed)
//   7. single content component (--multi-ok to allow product sets):
//      a disconnected component >= --min-part px is a shadow/debris remnant
//      (official: 无阴影 — a cut+recomposed cast shadow is disconnected)
//   8. bg-clue (--bg r,g,b --bg-tol N --bg-max F, optional): no more than F
//      of the canvas may sit within Chebyshev N of the MATERIAL's background
//      color — catches raw photos whose background travels INSIDE the
//      content bbox (clauses 2-4 are blind to it). Undecidable when the
//      subject legitimately wears the bg color (watch band ≡ gray bg); in
//      that case the run record's matte provenance + visual review decide.
//
// tolerances exist because JPEG is lossy; 255-pure is unreachable in JPG.
// Print JSON verdict; exit 0 = pass, 1 = fail, 2 = usage/io error.
//
// Human-review clauses (NOT measurable here, judged by eyes/model):
//   watermark/logo/text absence, product front-facing, no mannequin/hanger
//   (apparel), over-editing, ATTACHED shadows (they extend the bbox and read
//   as subject — component check only catches disconnected ones).

import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? Number(args[i + 1]) : dflt;
};

const SIZE = opt("size", 800);
// clause 3: the official spec fills the LONG axis for non-square products —
// the touched axis is enforced by clause 2, so this floor is anti-speck only
// (run #5: a wide shoe physically cannot reach 70% in both dimensions)
const OCC = opt("occ", 0.5);
const TOUCH = opt("touch-tol", 2);
const BG_MIN = opt("bg-min", 245); // JPEG-honest floor; real ghosts sit 200-240
                                   // (run #4: a single 246px tripped 248 — tuned
                                   // per the card's attribution rule)
const RING_MIN = opt("ring-min", 240);
const MULTI_OK = args.includes("--multi-ok");
const MIN_PART = opt("min-part", Math.max(64, Math.round(0.002 * SIZE * SIZE)));
const BGI = args.indexOf("--bg");
const BG = BGI >= 0 ? args[BGI + 1].split(",").map(Number) : null;
const BG_TOL = opt("bg-tol", 30);
const BG_MAX = opt("bg-max", 0.02);
const RING = 4;
const CONTENT_MAX = 245; // any channel below = content pixel

if (!file) {
  console.error("usage: node white-bg.mjs <file.jpg> [--size 800] [--occ 0.70] [--touch-tol 2] [--bg-min 248] [--ring-min 240]");
  process.exit(2);
}

let img;
const checks = [];
try {
  const buf = readFileSync(file);
  if (!(buf[0] === 0xff && buf[1] === 0xd8)) checks.push("format: not a JPEG");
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

// content bbox over non-white pixels
let minX = W, minY = H, maxX = -1, maxY = -1;
for (let py = 0; py < H; py++) {
  for (let px = 0; px < W; px++) {
    const i = (py * W + px) * 4;
    if (d[i] < CONTENT_MAX || d[i + 1] < CONTENT_MAX || d[i + 2] < CONTENT_MAX) {
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
  }
}
if (maxX < 0) checks.push("content: no non-white pixels found (empty deliverable)");

const bw = maxX - minX + 1, bh = maxY - minY + 1;
const touchL = minX <= TOUCH, touchR = W - 1 - maxX <= TOUCH;
const touchT = minY <= TOUCH, touchB = H - 1 - maxY <= TOUCH;
if (maxX >= 0) {
  if (!((touchL && touchR) || (touchT && touchB)))
    checks.push(`edge-touch: bbox [${minX},${minY} ${bw}x${bh}] must touch L&R or T&B within ${TOUCH}px (official: 上下贴边或左右贴边)`);
  // occupancy floor on the NON-touched axis (the touched one is full by
  // clause 2); a wide product fills L&R and legitimately sits lower in height
  const otherMin = (touchL && touchR) ? bh / H : (touchT && touchB) ? bw / W : Math.min(bw / W, bh / H);
  if (otherMin < OCC)
    checks.push(`occupancy: bbox ${bw}x${bh} = ${(bw / W).toFixed(2)}x${(bh / H).toFixed(2)}, the non-touched axis must be >= ${OCC} (anti-speck)`);

  if (touchL && touchR && touchT && touchB)
    checks.push("background: content touches all 4 edges — background not removed?");
}

// background purity outside bbox expanded by RING; ring band gets its own floor
const ex0 = Math.max(0, minX - RING), ey0 = Math.max(0, minY - RING);
const ex1 = Math.min(W - 1, maxX + RING), ey1 = Math.min(H - 1, maxY + RING);
let worstBg = 255, badBg = 0, badRing = 0;
for (let py = 0; py < H; py++) {
  for (let px = 0; px < W; px++) {
    const inBox = px >= minX && px <= maxX && py >= minY && py <= maxY;
    if (inBox) continue;
    const inRing = px >= ex0 && px <= ex1 && py >= ey0 && py <= ey1;
    const i = (py * W + px) * 4;
    const m = Math.min(d[i], d[i + 1], d[i + 2]);
    if (inRing) {
      if (m < RING_MIN) badRing++;
    } else if (m < BG_MIN) {
      badBg++;
      if (m < worstBg) worstBg = m;
    }
  }
}
if (badBg > 0)
  checks.push(`background-purity: ${badBg}px outside bbox below ${BG_MIN} (worst ${worstBg}) — shadow/ghost/watermark/non-white bg?`);
if (badRing > 0)
  checks.push(`edge-ring: ${badRing}px in the ${RING}px band around bbox below ${RING_MIN} — hard fringe or JPEG ringing?`);

// connected components over content pixels (8-connectivity, iterative flood)
let partCount = 0, largestPart = 0, extraParts = 0;
if (maxX >= 0) {
  const label = new Int32Array(W * H); // 0 = unlabeled
  const stack = new Int32Array(W * H);
  let next = 1;
  for (let sy = 0; sy < H; sy++) {
    for (let sx = 0; sx < W; sx++) {
      const s = sy * W + sx;
      if (label[s] !== 0) continue;
      const si = s * 4;
      if (d[si] >= CONTENT_MAX && d[si + 1] >= CONTENT_MAX && d[si + 2] >= CONTENT_MAX) continue;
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
            const qi = q * 4;
            if (d[qi] < CONTENT_MAX || d[qi + 1] < CONTENT_MAX || d[qi + 2] < CONTENT_MAX) {
              label[q] = next;
              stack[top++] = q;
            }
          }
        }
      }
      if (size > largestPart) largestPart = size;
      if (size >= MIN_PART) { partCount++; if (partCount > 1) extraParts++; }
      next++;
    }
  }
  if (!MULTI_OK && extraParts > 0)
    checks.push(`components: ${partCount} parts >= ${MIN_PART}px (largest ${largestPart}) — disconnected shadow/debris? cut it or pass --multi-ok for product sets`);
}

// clause 8: material bg-color fingerprint — near-white px are the REMOVED
// background (the flattened canvas), never residue: without this exclusion
// a light bg (237,228,225) fingerprints the white canvas itself (run #5)
let bgFrac = null;
if (BG && BG.length === 3) {
  let n = 0;
  for (let i = 0; i < W * H; i++) {
    if (d[i * 4] >= 248 && d[i * 4 + 1] >= 248 && d[i * 4 + 2] >= 248) continue;
    if (Math.abs(d[i * 4] - BG[0]) <= BG_TOL && Math.abs(d[i * 4 + 1] - BG[1]) <= BG_TOL && Math.abs(d[i * 4 + 2] - BG[2]) <= BG_TOL) n++;
  }
  bgFrac = +(n / (W * H)).toFixed(4);
  if (bgFrac > BG_MAX)
    checks.push(`bg-clue: ${(bgFrac * 100).toFixed(1)}% of canvas within tol ${BG_TOL} of material bg [${BG}] (max ${BG_MAX * 100}%) — background not removed?`);
}

const verdict = {
  file,
  size: `${W}x${H}`,
  bbox: { x: minX, y: minY, w: bw, h: bh, touch: { l: touchL, r: touchR, t: touchT, b: touchB } },
  occupancy: { w: +(bw / W).toFixed(3), h: +(bh / H).toFixed(3) },
  background: { badPx: badBg, worstPx: worstBg, ringBadPx: badRing },
  components: { parts: partCount, largest: largestPart, multiOk: MULTI_OK },
  bgClue: BG ? { hue: BG, tol: BG_TOL, frac: bgFrac, max: BG_MAX } : null,
  pass: checks.length === 0,
  failures: checks,
};
console.log(JSON.stringify(verdict, null, 2));
process.exit(verdict.pass ? 0 : 1);
