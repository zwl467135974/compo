#!/usr/bin/env node
// batch-report.mjs — T06 batch acceptance: independently re-verify every
// batch deliverable (the checks inlined from accept/white-bg.mjs — no
// subprocess parsing) and compile batch-report.json. The stored run
// verdicts are advisory; this re-pass is authoritative.
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync, writeFileSync, statSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..", "..", "..");
const WORK = process.env.WORK || join(process.env.TEMP || "", "compo-t01");
const MATERIALS = {
  "perfume-pink-bg":      { hue: [244, 125, 141], tol: 60 },
  "headphones-yellow-bg": { hue: [224, 186, 46],  tol: 60 },
  "sneaker-red-bg":       { hue: [203, 4, 27],    tol: 40, fringeUndecidable: true, bgUndecidable: true },
  "sneaker-soft-bg":      { hue: [237, 228, 225], tol: 45, fringeUndecidable: true },
  "display-multi-object": { hue: [182, 164, 144], tol: 45, multiOk: true, bgUndecidable: true },
};
const sha256 = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const CONTENT_MAX = 245, BG_MIN = 245, RING = 4, RING_MIN = 240, TOUCH = 2, OCC = 0.5;
const BG_CLUE_MAX = 0.02, MIN_PART = 1280, CONTENT_A = 8;

const outDir = join(REPO, "corpus", "ecommerce-listing", "T06-batch", "deliverables");
if (!existsSync(outDir)) process.exit(2);
const rows = [];
for (const [stem, m] of Object.entries(MATERIALS)) {
  const checks = [];
  const src = join(WORK, "out-" + stem, "deliverable-white.jpg");
  if (!existsSync(src)) {
    rows.push({ material: stem, pass: false, failures: ["batch: no deliverable produced"] });
    continue;
  }
  const dst = join(outDir, stem + ".jpg");
  writeFileSync(dst, readFileSync(src));
  const buf = readFileSync(dst);
  if (!(buf[0] === 0xff && buf[1] === 0xd8)) checks.push("format: not a JPEG");
  const img = await loadImage(buf);
  const W = img.width, H = img.height;
  if (W !== 800 || H !== 800) checks.push("size: " + W + "x" + H + ", want 800x800");
  const c = createCanvas(W, H);
  const x = c.getContext("2d");
  x.drawImage(img, 0, 0);
  const d = x.getImageData(0, 0, W, H).data;

  let minX = W, minY = H, maxX = -1, maxY = -1;
  for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
    const i = (py * W + px) * 4;
    if (d[i] < CONTENT_MAX || d[i + 1] < CONTENT_MAX || d[i + 2] < CONTENT_MAX) {
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
  }
  if (maxX < 0) checks.push("content: empty");
  const bw = maxX - minX + 1, bh = maxY - minY + 1;
  const touchL = minX <= TOUCH, touchR = W - 1 - maxX <= TOUCH;
  const touchT = minY <= TOUCH, touchB = H - 1 - maxY <= TOUCH;
  if (maxX >= 0) {
    if (!((touchL && touchR) || (touchT && touchB)))
      checks.push("edge-touch: bbox [" + minX + "," + minY + " " + bw + "x" + bh + "] must touch L&R or T&B within " + TOUCH + "px");
    if (bw < OCC * W || bh < OCC * H)
      checks.push("occupancy: " + (bw / W).toFixed(2) + "x" + (bh / H).toFixed(2) + " < " + OCC + " both dims");
    if (touchL && touchR && touchT && touchB) checks.push("background: content touches all 4 edges");
  }
  const ex0 = Math.max(0, minX - RING), ey0 = Math.max(0, minY - RING);
  const ex1 = Math.min(W - 1, maxX + RING), ey1 = Math.min(H - 1, maxY + RING);
  let badBg = 0, worstBg = 255, badRing = 0;
  for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
    const inBox = px >= minX && px <= maxX && py >= minY && py <= maxY;
    if (inBox) continue;
    const inRing = px >= ex0 && px <= ex1 && py >= ey0 && py <= ey1;
    const i = (py * W + px) * 4;
    const mn = Math.min(d[i], d[i + 1], d[i + 2]);
    if (inRing) { if (mn < RING_MIN) badRing++; }
    else if (mn < BG_MIN) { badBg++; if (mn < worstBg) worstBg = mn; }
  }
  if (badBg > 0) checks.push("background-purity: " + badBg + "px below " + BG_MIN + " (worst " + worstBg + ")");
  if (badRing > 0) checks.push("edge-ring: " + badRing + "px below " + RING_MIN);
  let bgFrac = null;
  if (!m.bgUndecidable) {
    let n = 0;
    for (let i = 0; i < W * H; i++) {
      if (d[i * 4] >= 248 && d[i * 4 + 1] >= 248 && d[i * 4 + 2] >= 248) continue;
      if (Math.abs(d[i * 4] - m.hue[0]) <= m.tol && Math.abs(d[i * 4 + 1] - m.hue[1]) <= m.tol && Math.abs(d[i * 4 + 2] - m.hue[2]) <= m.tol) n++;
    }
    bgFrac = +(n / (W * H)).toFixed(4);
    if (bgFrac > BG_CLUE_MAX) checks.push("bg-clue: " + (bgFrac * 100).toFixed(1) + "% > 2% — background not removed?");
  }
  rows.push({
    material: stem,
    pass: checks.length === 0,
    size: W + "x" + H,
    bytes: statSync(dst).size,
    inputSha256: sha256(join(REPO, "corpus", "ecommerce-listing", "materials", "raw", stem + ".jpg")),
    outputSha256: sha256(dst),
    bgClueFrac: bgFrac,
    failures: checks,
  });
}
const report = {
  generated: new Date().toISOString(),
  task: "T06 batch normalize",
  pipeline: "run-material.sh TARGET=white → independent re-verification (inlined white-bg checks)",
  rows,
  pass: rows.every((r) => r.pass),
};
writeFileSync(join(REPO, "corpus", "ecommerce-listing", "T06-batch", "batch-report.json"), JSON.stringify(report, null, 2));
console.log("batch: " + rows.filter((r) => r.pass).length + "/" + rows.length + " pass");
rows.forEach((r) => console.log("  " + r.material + ": " + (r.pass ? "pass" : "FAIL") + " " + r.size + " " + (r.bytes / 1024).toFixed(0) + "KB"));
if (!report.pass) process.exit(1);
