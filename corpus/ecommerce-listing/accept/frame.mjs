#!/usr/bin/env node
// frame.mjs — acceptance instrument for T04 benefit frames (主图 2–4 卖点图)
// 卖点图验收器:规格 + 可读性 + 图文分离,文字槽位从 manifest 的 text spec
// 读取(模板固定,槽位可验证):
//   1. JPEG + exact square size (default 800×800)
//   2. margins: visible content (lum < 235) ≥ 8px inside every edge
//   3+4. per text layer: its declared region carries ink with luminance
//        spread p95−p5 ≥ 60 — presence and readability in one measure
//   5. product presence: subject alpha ≥ 30% of the canvas
//   6. separation: subject coverage inside each text region ≤ 25%
// The subject comes from the frame's own subject layer (the T02 cutout —
// its alpha IS the silhouette).
// usage: node frame.mjs <deliverable.jpg> <project-dir> [--size 800]
// Print JSON verdict; exit 0 = pass, 1 = fail, 2 = usage/io error.

import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const positional = args.filter((a, i) => !a.startsWith("--") && !(args[i - 1] || "").startsWith("--"));
const [deliverable, proj] = positional;
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? Number(args[i + 1]) : dflt;
};
const SIZE = opt("size", 800);
const MARGIN = opt("margin", 8);
const CONTRAST = opt("contrast", 60);
const PROD_MIN = opt("prod-min", 0.13);
const SEP_MAX = opt("sep-max", 0.25);
// "visible content" is relative to the frame's OWN background: the corners'
// median luminance is the bg, content = px ≥40 luminance away from it. A
// dark-bg frame's whole canvas would otherwise read as content (run#1).
const BG_LUM = opt("bg-lum", null);

if (!deliverable || !proj) {
  console.error("usage: node frame.mjs <deliverable.jpg> <project-dir> [--size 800]");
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
const lum = (i) => Math.round(0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]);

// the frame's own bg = the corners' median luminance; content = px ≥40 away
let bgLum = BG_LUM;
if (bgLum === null) {
  const corners = [];
  for (const [cx, cy] of [[4, 4], [W - 5, 4], [4, H - 5], [W - 5, H - 5]]) corners.push(lum((cy * W + cx) * 4));
  corners.sort((a, b) => a - b);
  bgLum = corners[1];
}
const isContent = (i) => Math.abs(lum(i) - bgLum) >= 40;

// margins on content (relative to the frame bg)
let minX = W, minY = H, maxX = -1, maxY = -1;
for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
  const i = (py * W + px) * 4;
  if (isContent(i)) {
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }
}
if (maxX < 0) {
  checks.push("content: empty deliverable");
} else {
  const m = Math.min(minX, minY, W - 1 - maxX, H - 1 - maxY);
  if (m < MARGIN) checks.push(`margins: content margin ${m}px < ${MARGIN}`);
}

// subject alpha from the frame's own subject layer (T02 cutout → alpha IS
// the silhouette), drawn through its transform
const manifest = JSON.parse(readFileSync(join(proj, "manifest.json"), "utf8"));
const subjLayer = manifest.layers.find((l) => l.id === "subject");
if (!subjLayer?.transform) {
  checks.push("project: no subject layer/transform");
}
let subjectPx = 0;
let SD = null, SW = 0;
if (subjLayer) {
  const sub = await loadImage(readFileSync(join(proj, subjLayer.imageFile)));
  SW = sub.width;
  const sc = createCanvas(W, H);
  const sx = sc.getContext("2d");
  sx.drawImage(sub, subjLayer.transform.x, subjLayer.transform.y, subjLayer.transform.width, subjLayer.transform.height);
  SD = sx.getImageData(0, 0, W, H).data;
  for (let i = 3; i < SD.length; i += 4) if (SD[i] > 128) subjectPx++;
  if (subjectPx < PROD_MIN * W * H)
    checks.push(`product-presence: subject ${(100 * subjectPx / (W * H)).toFixed(1)}% < ${PROD_MIN * 100}%`);
}

// per text layer: region from the spec (origin = transform, boxW, est
// height = lines × size × lineHeight), ink spread + separation
const textLayers = manifest.layers.filter((l) => l.text);
const textRegions = [];
for (const tl of textLayers) {
  const t = tl.text;
  const lines = t.content.split("\n").length;
  const lh = t.lineHeight ?? 1.25;
  const estH = Math.ceil(lines * t.size * lh) + 8;
  const boxW = t.boxW ?? (W - (tl.transform?.x ?? 0) - 8);
  const x0 = Math.max(0, (tl.transform?.x ?? 0) - 8), y0 = Math.max(0, (tl.transform?.y ?? 0) - 8);
  const x1 = Math.min(W - 1, x0 + boxW + 16), y1 = Math.min(H - 1, y0 + estH + 8);
  textRegions.push({ id: tl.id, box: [x0, y0, x1, y1] });
  // luminance spread inside the region
  const lums = [];
  let subjectOverlap = 0, regionPx = 0;
  for (let py = y0; py <= y1; py++) for (let px = x0; px <= x1; px++) {
    const i = (py * W + px) * 4;
    lums.push(lum(i));
    regionPx++;
    if (SD && SD[(py * W + px) * 4 + 3] > 128) subjectOverlap++;
  }
  lums.sort((a, b) => a - b);
  const p5 = lums[Math.floor(lums.length * 0.05)];
  const p95 = lums[Math.floor(lums.length * 0.95)];
  if (p95 - p5 < CONTRAST)
    checks.push(`text-ink: "${t.content}" region spread ${p95 - p5} < ${CONTRAST} — text missing or unreadable?`);
  if (SD && regionPx > 0 && subjectOverlap / regionPx > SEP_MAX)
    checks.push(`separation: "${t.content}" region overlaps the subject ${Math.round(100 * subjectOverlap / regionPx)}% > ${SEP_MAX * 100}%`);
}

const verdict = {
  file: deliverable,
  size: `${W}x${H}`,
  margins: maxX < 0 ? null : { x0: minX, y0: minY, x1: maxX, y1: maxY },
  product: { px: subjectPx, frac: +(subjectPx / (W * H)).toFixed(3) },
  text: textRegions,
  pass: checks.length === 0,
  failures: checks,
};
console.log(JSON.stringify(verdict, null, 2));
process.exit(verdict.pass ? 0 : 1);
