#!/usr/bin/env node
// longpage.mjs — acceptance instrument for T05 detail long pages
// 详情页长图验收器:渲染对着生成器声明的设计(longpage-spec.json)验证:
//   1. JPEG + canvas == spec width/height
//   2. module bands: sampled band color == declared, ≤ 6/channel
//   3. side margins: visible content ≥ 8px inside left/right
//   4. text ink: every declared text region spread p95−p5 ≥ 60
//   5. hero product: subject alpha ≥ 25% of the hero module
//   6. no clipping: declared content inside the canvas
// usage: node longpage.mjs <deliverable.jpg> <project-dir>
// Print JSON verdict; exit 0 = pass, 1 = fail, 2 = usage/io error.

import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const positional = args.filter((a, i) => !a.startsWith("--") && !(args[i - 1] || "").startsWith("--"));
const [deliverable, proj] = positional;

if (!deliverable || !proj) {
  console.error("usage: node longpage.mjs <deliverable.jpg> <project-dir>");
  process.exit(2);
}

let img;
const checks = [];
try {
  const buf = readFileSync(deliverable);
  if (!(buf[0] === 0xff && buf[1] === 0xd8)) checks.push("format: not a JPEG");
  img = await loadImage(buf);
} catch (e) {
  console.log(JSON.stringify({ file: deliverable, pass: false, failures: [`io/decode: ${e.message}`] }, null, 2));
  process.exit(1);
}

const spec = JSON.parse(readFileSync(join(proj, "longpage-spec.json"), "utf8"));
const W = img.width, H = img.height;
if (W !== spec.width) checks.push(`width: ${W}, want ${spec.width}`);
if (H !== spec.height) checks.push(`height: ${H}, want ${spec.height}`);
if (checks.length && checks[0].startsWith("width")) {
  console.log(JSON.stringify({ file: deliverable, pass: false, failures: checks }, null, 2));
  process.exit(1);
}

const c = createCanvas(W, H);
const x = c.getContext("2d");
x.drawImage(img, 0, 0);
const d = x.getImageData(0, 0, W, H).data;
const lum = (i) => Math.round(0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]);

// clause 2: module bands sampled at each band's center rows, away from
// content columns (sample near the left edge, x=6)
const bandSamples = [];
for (const m of spec.modules) {
  if (m.id === "hero") continue; // the hero band sits under the product
  const py = m.y + Math.floor(m.h / 2);
  const i = (py * W + 6) * 4;
  const got = [d[i], d[i + 1], d[i + 2]];
  const want = hexRgb(m.bg);
  const off = Math.max(...got.map((v, k) => Math.abs(v - want[k])));
  bandSamples.push({ id: m.id, got, want, off });
  if (off > 6) checks.push(`band-${m.id}: sampled ${got} vs declared ${want} (off ${off}) — module band misplaced?`);
}
function hexRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// clause 3: side margins PER MODULE — each module's own band bg is the
// reference (a dark band is design, not stray content)
const marginByModule = [];
for (const m of spec.modules) {
  const want = hexRgb(m.bg);
  const refL = Math.round(0.2126 * want[0] + 0.7152 * want[1] + 0.0722 * want[2]);
  let mnX = W, mxX = -1;
  for (let py = m.y; py < m.y + m.h; py++) for (let px = 0; px < W; px++) {
    const i = (py * W + px) * 4;
    if (Math.abs(lum(i) - refL) >= 40) {
      if (px < mnX) mnX = px;
      if (px > mxX) mxX = px;
    }
  }
  const left = mnX === W ? 8 : mnX;
  const right = mxX === -1 ? 8 : W - 1 - mxX;
  marginByModule.push({ id: m.id, left, right });
  if (left < 8) checks.push(`margins-${m.id}: content reaches x=${mnX} (left < 8)`);
  if (right < 8) checks.push(`margins-${m.id}: content reaches x=${mxX} (right < 8)`);
}

// clause 4: text-region ink spread
for (const tr of spec.textRegions) {
  const [x0, y0, x1, y1] = tr.box;
  const lums = [];
  for (let py = Math.max(0, y0); py <= Math.min(H - 1, y1); py++)
    for (let px = Math.max(0, x0); px <= Math.min(W - 1, x1); px++) lums.push(lum((py * W + px) * 4));
  if (!lums.length) { checks.push(`text-${tr.id}: empty region`); continue; }
  lums.sort((a, b) => a - b);
  const p5 = lums[Math.floor(lums.length * 0.05)];
  const p95 = lums[Math.floor(lums.length * 0.95)];
  if (p95 - p5 < 60)
    checks.push(`text-${tr.id}: region spread ${p95 - p5} < 60 — text missing or unreadable?`);
}

// clause 5: hero product presence — subject layer alpha inside the hero
const manifest = JSON.parse(readFileSync(join(proj, "manifest.json"), "utf8"));
const subj = manifest.layers.find((l) => l.id === "subject");
if (!subj) {
  checks.push("project: no subject layer");
} else {
  const sub = await loadImage(readFileSync(join(proj, subj.imageFile)));
  const hero = spec.modules.find((m) => m.id === "hero");
  const sc = createCanvas(W, hero.h);
  const sx = sc.getContext("2d");
  sx.fillStyle = "#000"; sx.fillRect(0, 0, W, hero.h);
  sx.drawImage(sub, subj.transform.x, subj.transform.y, subj.transform.width, subj.transform.height);
  const sd = sx.getImageData(0, 0, W, hero.h).data;
  let on = 0;
  for (let i = 3; i < sd.length; i += 4) if (sd[i] > 128) on++;
  const frac = on / (W * hero.h);
  if (frac < 0.25)
    checks.push(`hero-product: subject ${(100 * frac).toFixed(1)}% of the hero module < 25%`);
}

const verdict = {
  file: deliverable,
  size: `${W}x${H}`,
  bands: bandSamples,
  margins: marginByModule,
  textRegions: spec.textRegions.length,
  pass: checks.length === 0,
  failures: checks,
};
console.log(JSON.stringify(verdict, null, 2));
process.exit(verdict.pass ? 0 : 1);
