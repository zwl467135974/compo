#!/usr/bin/env node
// compare-rembg-doubao.mjs — the head-to-head reference-source comparison
// Per material: normalize BOTH transparent cutouts to the same 800×800 frame
// (alpha-bbox trim + long-axis fit), then measure the SAME edge metrics on
// each: boundary, mid-alpha (transition), fringe (bg-family color at the
// edge), components (debris). Output: the comparison table + side-by-side
// panels (rembg | doubao) on mid-gray for the human gate.
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..", "..", "..");
const RAW = join(REPO, "corpus", "ecommerce-listing", "materials", "raw");
const OUT = join(HERE, "comparison");
if (!existsSync(OUT)) process.exit(2);

const MATERIALS = {
  "headphones-yellow-bg": { hue: [224, 186, 46], tol: 60 },
  "perfume-pink-bg": { hue: [244, 125, 141], tol: 60 },
  "sneaker-red-bg": { hue: [203, 4, 27], tol: 40, undecidable: true },
  "sneaker-soft-bg": { hue: [237, 228, 225], tol: 45, undecidable: true },
  "display-multi-object": { hue: [182, 164, 144], tol: 45, undecidable: true },
  "watch-gray-bg": { hue: [218, 218, 218], tol: 30 },
  "sneaker-urban-bg": { hue: [48, 41, 29], tol: 40, undecidable: true },
};
const FRAME = 800, SEMI_LO = 8, SEMI_HI = 248;

function metrics(img, hue, tol) {
  const c = createCanvas(img.width, img.height);
  const x = c.getContext("2d");
  x.drawImage(img, 0, 0);
  const d = x.getImageData(0, 0, img.width, img.height).data;
  const W = img.width, H = img.height;
  const A = (px, py) => (px < 0 || px >= W || py < 0 || py >= H) ? 0 : d[(py * W + px) * 4 + 3];
  let boundary = 0, midAlpha = 0, fringe = 0;
  for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
    const a = A(px, py);
    if (a <= SEMI_LO) continue;
    const interior = A(px - 1, py) > SEMI_LO && A(px + 1, py) > SEMI_LO && A(px, py - 1) > SEMI_LO && A(px, py + 1) > SEMI_LO;
    if (interior) continue;
    boundary++;
    if (a < SEMI_HI) {
      midAlpha++;
      const i = (py * W + px) * 4;
      const dr = Math.abs(d[i] - hue[0]), dg = Math.abs(d[i + 1] - hue[1]), db = Math.abs(d[i + 2] - hue[2]);
      if (dr <= tol && dg <= tol && db <= tol) fringe++;
    }
  }
  // components (debris) over alpha > SEMI_LO
  const label = new Int32Array(W * H);
  const stack = new Int32Array(W * H);
  let parts = 0, largest = 0, next = 0;
  for (let s0 = 0; s0 < W * H; s0++) {
    if (label[s0] || d[s0 * 4 + 3] <= SEMI_LO) continue;
    next++; let top = 0, n = 0;
    stack[top++] = s0; label[s0] = next;
    while (top > 0) {
      const p = stack[--top]; n++;
      const py = (p / W) | 0, px = p - py * W;
      for (let ny = Math.max(0, py - 1); ny <= Math.min(H - 1, py + 1); ny++)
        for (let nx = Math.max(0, px - 1); nx <= Math.min(W - 1, px + 1); nx++) {
          const q = ny * W + nx;
          if (d[q * 4 + 3] > SEMI_LO && !label[q]) { label[q] = next; stack[top++] = q; }
        }
    }
    parts++;
    if (n > largest) largest = n;
  }
  return { boundary, midAlpha, fringe, parts, largest };
}

function normalize(img) {
  // trim to alpha bbox, fit the long axis to FRAME, center
  const c0 = createCanvas(img.width, img.height);
  const x0 = c0.getContext("2d");
  x0.drawImage(img, 0, 0);
  const d0 = x0.getImageData(0, 0, img.width, img.height).data;
  let minX = img.width, minY = img.height, maxX = -1, maxY = -1;
  for (let py = 0; py < img.height; py++) for (let px = 0; px < img.width; px++)
    if (d0[(py * img.width + px) * 4 + 3] > SEMI_LO) {
      if (px < minX) minX = px; if (px > maxX) maxX = px;
      if (py < minY) minY = py; if (py > maxY) maxY = py;
    }
  if (maxX < 0) return null;
  const bw = maxX - minX + 1, bh = maxY - minY + 1;
  const scale = FRAME / Math.max(bw, bh);
  const nw = Math.round(bw * scale), nh = Math.round(bh * scale);
  const out = createCanvas(FRAME, FRAME);
  const ox = out.getContext("2d");
  ox.imageSmoothingQuality = "high";
  ox.drawImage(img, minX, minY, bw, bh, Math.round((FRAME - nw) / 2), Math.round((FRAME - nh) / 2), nw, nh);
  return out;
}

const rows = [];
for (const [stem, m] of Object.entries(MATERIALS)) {
  const rembgP = join(HERE, "rembg", `${stem}-transparent-ref.png`);
  const doubaoP = join(HERE, "doubao", stem, `${stem}-cutout.png`);
  if (!existsSync(rembgP) || !existsSync(doubaoP)) { rows.push({ material: stem, error: "missing file" }); continue; }
  const rembg = await loadImage(readFileSync(rembgP));
  const doubao = await loadImage(readFileSync(doubaoP));
  const nR = normalize(rembg), nD = normalize(doubao);
  const mR = metrics(nR, m.hue, m.tol);
  const mD = metrics(nD, m.hue, m.tol);
  rows.push({
    material: stem,
    rembg: { ...mR, fringeRatio: m.undecidable ? "n/a (undecidable)" : +(mR.fringe / Math.max(1, mR.boundary)).toFixed(3) },
    doubao: { ...mD, fringeRatio: m.undecidable ? "n/a (undecidable)" : +(mD.fringe / Math.max(1, mD.boundary)).toFixed(3) },
  });
  // side-by-side panel: rembg | doubao on mid-gray
  const panel = createCanvas(FRAME * 2 + 20, FRAME);
  const px = panel.getContext("2d");
  px.fillStyle = "#606060"; px.fillRect(0, 0, panel.width, panel.height);
  px.drawImage(nR, 0, 0); px.drawImage(nD, FRAME + 20, 0);
  writeFileSync(join(OUT, `panel-${stem}.png`), panel.toBuffer("image/png"));
}
console.log(JSON.stringify(rows, null, 2));
writeFileSync(join(OUT, "head-to-head.json"), JSON.stringify(rows, null, 2));
