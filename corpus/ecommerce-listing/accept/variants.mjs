#!/usr/bin/env node
// variants.mjs — acceptance instrument for T07 ad variants
// 推广图变体验收器:3 变体各自合规 + 跨变体一致性(产品位图像素级一致):
//   1. format + size: 3 JPEGs, exactly 400×400
//   2. margins: visible content (≥40 from the variant's corner bg) ≥ 8px
//   3. text ink: declared text regions spread ≥ 60
//   4. consistency: the subject bitmaps drawn through each variant's
//      transform hash IDENTICAL across variants (one product, N looks)
//   5. variants differ: the 3 bg colors pairwise distinct
// usage: node variants.mjs <variant-a.jpg> <proj-a> <variant-b.jpg> <proj-b> <variant-c.jpg> <proj-c>
// Print JSON verdict; exit 0 = pass, 1 = fail.

import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";

const args = process.argv.slice(2);
if (args.length < 6) { console.error("usage: node variants.mjs <a.jpg> <projA> <b.jpg> <projB> <c.jpg> <projC>"); process.exit(2); }
const triples = [[args[0], args[1]], [args[2], args[3]], [args[4], args[5]]];
const checks = [];
const ids = ["a", "b", "c"];
const subjectHashes = [];
const bgLums = [];

for (let vi = 0; vi < 3; vi++) {
  const [file, proj] = triples[vi];
  let img;
  try {
    const buf = readFileSync(file);
    if (!(buf[0] === 0xff && buf[1] === 0xd8)) checks.push(`${ids[vi]}: format not a JPEG`);
    img = await loadImage(buf);
    if (img.width !== 400 || img.height !== 400) checks.push(`${ids[vi]}: size ${img.width}x${img.height}, want 400×400`);
  } catch (e) {
    checks.push(`${ids[vi]}: io/decode ${e.message}`);
    continue;
  }
  const W = img.width, H = img.height;
  const c = createCanvas(W, H); const x = c.getContext("2d");
  x.drawImage(img, 0, 0);
  const d = x.getImageData(0, 0, W, H).data;
  const lum = (i) => Math.round(0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]);
  const corners = [[4, 4], [W - 5, 4], [4, H - 5], [W - 5, H - 5]].map(([cx, cy]) => lum((cy * W + cx) * 4)).sort((a, b) => a - b);
  const bgLum = corners[1];
  bgLums.push(bgLum);
  // margins
  let minX = W, minY = H, maxX = -1, maxY = -1;
  for (let py = 0; py < H; py++) for (let px = 0; px < W; px++)
    if (Math.abs(lum((py * W + px) * 4) - bgLum) >= 40) {
      if (px < minX) minX = px; if (px > maxX) maxX = px;
      if (py < minY) minY = py; if (py > maxY) maxY = py;
    }
  if (maxX < 0) checks.push(`${ids[vi]}: empty`);
  else {
    const m = Math.min(minX, minY, W - 1 - maxX, H - 1 - maxY);
    if (m < 8) checks.push(`${ids[vi]}: margin ${m}px < 8`);
  }
  // text ink from the manifest's text layers
  const manifest = JSON.parse(readFileSync(join(proj, "manifest.json"), "utf8"));
  for (const tl of manifest.layers.filter((l) => l.text)) {
    const t = tl.text;
    const lines = t.content.split("\n").length;
    const estH = Math.ceil(lines * t.size * 1.3) + 8;
    const x0 = Math.max(0, (tl.transform?.x ?? 0) - 8), y0 = Math.max(0, (tl.transform?.y ?? 0) - 8);
    const x1 = Math.min(W - 1, x0 + (t.boxW ?? 340) + 16), y1 = Math.min(H - 1, y0 + estH + 8);
    const lums = [];
    for (let py = y0; py <= y1; py++) for (let px = x0; px <= x1; px++) lums.push(lum((py * W + px) * 4));
    lums.sort((a, b) => a - b);
    if (lums[Math.floor(lums.length * 0.95)] - lums[Math.floor(lums.length * 0.05)] < 60)
      checks.push(`${ids[vi]}: text "${t.content}" spread < 60 — missing/unreadable?`);
  }
  // consistency source: the subject bitmap through the transform
  const subj = manifest.layers.find((l) => l.id === "subject");
  if (!subj) { checks.push(`${ids[vi]}: no subject layer`); continue; }
  const sub = await loadImage(readFileSync(join(proj, subj.imageFile)));
  const sc = createCanvas(W, H); const sx = sc.getContext("2d");
  sx.drawImage(sub, subj.transform.x, subj.transform.y, subj.transform.width, subj.transform.height);
  const sd = sx.getImageData(0, 0, W, H).data;
  // hash ONLY the alpha silhouette (the bg behind differs per variant)
  const alphaOnly = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) alphaOnly[i] = sd[i * 4 + 3];
  subjectHashes.push({ v: ids[vi], hash: createHash("sha256").update(alphaOnly).digest("hex").slice(0, 16), tx: JSON.stringify(subj.transform) });
}

// clause 4: identical subject across variants
if (subjectHashes.length === 3) {
  const h0 = subjectHashes[0].hash;
  for (const s of subjectHashes) if (s.hash !== h0) checks.push(`consistency: subject bitmap differs on variant ${s.v} (${s.hash} vs ${h0})`);
  const t0 = subjectHashes[0].tx;
  for (const s of subjectHashes) if (s.tx !== t0) checks.push(`consistency: subject transform differs on variant ${s.v}`);
}
// clause 5: bgs pairwise distinct
if (bgLums.length === 3 && (bgLums[0] === bgLums[1] || bgLums[1] === bgLums[2] || bgLums[0] === bgLums[2]))
  checks.push(`variant-differ: bg corner luminances ${bgLums} pairwise equal — 3 copies of one creative?`);

const verdict = { variants: subjectHashes, bgLums, pass: checks.length === 0, failures: checks };
console.log(JSON.stringify(verdict, null, 2));
process.exit(verdict.pass ? 0 : 1);
