#!/usr/bin/env node
// defringe-cutout.mjs — hue-family defringe for an industry cutout (the
// Doubao alphas carry real semi px, and some bake bg-colored spill OPAQUE
// inside the boundary: the headphones' yellow wash). One rule, per-material
// tuning: every px in the boundary band (within BAND of a transparent px)
// whose color is bg-hue-family (hue within HUE_TOL of the bg hue, sat ≥
// SAT_MIN) is recolored from an opaque non-family px within SRC_R — sources
// classified on a SNAPSHOT of the original data (a recolored px never
// becomes another's source; the first attempt's streaks were cascade
// artifacts). --source-mode darkest prefers the darkest candidate in each
// ring (for bright spill over a dark product: the true surface is darker
// than the spill); --fade drops unsourceable px toward transparent instead
// of leaving the spill. Product px far from the boundary are never touched
// (the sneaker-red knit stays red — bg≈product is the documented
// undecidable; matte provenance + visual review decide).
// usage: node defringe-cutout.mjs <in.png> <out.png> <bgR,bgG,bgB> [band=12] [srcR=8] [hueTol=25] [satMin=0.15] [--source-mode darkest] [--fade]
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const pos = args.filter((a) => !a.startsWith("--"));
const flags = new Set(args.filter((a) => a.startsWith("--")));
const modeIdx = args.indexOf("--source-mode");
const MODE = modeIdx >= 0 ? args[modeIdx + 1] : "nearest";
const DESAT = flags.has("--desat"); // keep V (the texture), kill the bg chroma — detail-preserving decontam
const KEEP_SAT = 0.12;
const FADE = flags.has("--fade");
const [inPath, outPath, hueStr] = pos;
if (!inPath || !outPath || !hueStr) { console.error("usage: defringe-cutout.mjs <in.png> <out.png> <bgR,bgG,bgB> [band] [srcR] [hueTol] [satMin] [--source-mode darkest] [--fade]"); process.exit(2); }
const [HR, HG, HB] = hueStr.split(",").map(Number);
const BAND = Number(pos[3] ?? 12);
const SRC_R = Number(pos[4] ?? 8);
const HUE_TOL = Number(pos[5] ?? 25);
const SAT_MIN = Number(pos[6] ?? 0.15);

const img = await loadImage(readFileSync(inPath));
const W = img.width, H = img.height;
const cv = createCanvas(W, H);
const x = cv.getContext("2d");
x.drawImage(img, 0, 0);
const id = x.getImageData(0, 0, W, H);
const d = id.data;
const orig = new Uint8ClampedArray(d); // the snapshot — sources never cascade

const hsv = (r, g, b) => {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), dd = mx - mn;
  let h = 0;
  if (dd > 0) { h = mx === r ? ((g - b) / dd) % 6 : mx === g ? (b - r) / dd + 2 : (r - g) / dd + 4; h *= 60; if (h < 0) h += 360; }
  return [h, mx === 0 ? 0 : dd / mx];
};
const hueDist = (a, b) => { const t = Math.abs(a - b) % 360; return t > 180 ? 360 - t : t; };
const [ph] = hsv(HR, HG, HB);
const familyOf = (data, i) => {
  if (data[i + 3] <= 8) return false;
  const [h, s] = hsv(data[i], data[i + 1], data[i + 2]);
  return hueDist(h, ph) <= HUE_TOL && s >= SAT_MIN;
};

// the boundary band: BAND px from any transparent (a≤8) px
const coords = [];
{
  const band = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (d[(y * W + x) * 4 + 3] > 8) continue;
    for (let dy = -BAND; dy <= BAND; dy++) for (let dx = -BAND; dx <= BAND; dx++) {
      const ny = y + dy, nx = x + dx;
      if (ny < 0 || ny >= H || nx < 0 || nx >= W) continue;
      const j = ny * W + nx;
      if (d[j * 4 + 3] > 8 && !band[j]) { band[j] = 1; coords.push(j); }
    }
  }
}

let recolored = 0, faded = 0, desaturated = 0;
for (const j of coords) {
  const i = j * 4;
  if (!familyOf(d, i)) continue;
  if (DESAT) {
    // detail-preserving decontam: the spill is chroma over the product's
    // own luminance — desaturate toward neutral, keep V (grain, shading,
    // perforations survive). Soft weight by hue distance avoids a hard
    // seam against the non-family neighbors.
    const [h, s2] = hsv(d[i], d[i + 1], d[i + 2]);
    const w = 1 - Math.min(1, Math.max(0, (hueDist(h, ph) - (HUE_TOL - 12)) / 12)); // 1 at the bg hue → 0 at tol+12
    const f = 1 - w * (1 - KEEP_SAT);
    const mx = Math.max(d[i], d[i + 1], d[i + 2]);
    const S = mx === 0 ? 0 : (mx - Math.min(d[i], d[i + 1], d[i + 2])) / mx;
    const S2 = S * f; // chroma scaled toward neutral, V untouched
    d[i] = mx;
    d[i + 1] = Math.round(mx - (mx - d[i + 1]) * (S2 / (S || 1)));
    d[i + 2] = Math.round(mx - (mx - d[i + 2]) * (S2 / (S || 1)));
    desaturated++;
    continue;
  }
  const cy = j / W | 0, cx = j % W;
  let fi = -1;
  if (MODE === "median") {
    // median of ALL non-family opaque px within SRC_R (growing square —
    // one pass, no ring ordering bias): resists outlier pull and keeps the
    // local tone (the first attempts' streaks/blocks came from nearest/
    // darkest single-source picks)
    const rs = [], gs = [], bs = [];
    for (let dy = -SRC_R; dy <= SRC_R; dy++) for (let dx = -SRC_R; dx <= SRC_R; dx++) {
      const ny = cy + dy, nx = cx + dx;
      if (ny < 0 || ny >= H || nx < 0 || nx >= W) continue;
      const k = (ny * W + nx) * 4;
      if (orig[k + 3] <= 230 || familyOf(orig, k)) continue;
      rs.push(orig[k]); gs.push(orig[k + 1]); bs.push(orig[k + 2]);
    }
    if (rs.length) {
      const med = (a) => { a.sort((p, q) => p - q); return a[a.length >> 1]; };
      d[i] = med(rs); d[i + 1] = med(gs); d[i + 2] = med(bs);
      recolored++;
      continue;
    }
  } else {
    for (let r = 1; r <= SRC_R && fi < 0; r++) {
      let best = -1, bestLum = MODE === "darkest" ? 1e9 : 0;
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const ny = cy + dy, nx = cx + dx;
        if (ny < 0 || ny >= H || nx < 0 || nx >= W) continue;
        const k = (ny * W + nx) * 4;
        if (orig[k + 3] <= 230 || familyOf(orig, k)) continue;
        const lum = 0.299 * orig[k] + 0.587 * orig[k + 1] + 0.114 * orig[k + 2];
        if (MODE === "darkest" ? lum < bestLum : true) { best = k; bestLum = lum; if (MODE === "nearest") { fi = k; break; } }
      }
      if (MODE === "darkest" && best >= 0) fi = best;
    }
  }
  if (fi >= 0) {
    d[i] = orig[fi]; d[i + 1] = orig[fi + 1]; d[i + 2] = orig[fi + 2];
    recolored++;
  } else if (FADE) {
    d[i + 3] = Math.min(d[i + 3], 60);
    faded++;
  }
}
x.putImageData(id, 0, 0);
writeFileSync(outPath, cv.encodeSync("png"));
console.log(JSON.stringify({ in: inPath, band: BAND, srcR: SRC_R, mode: MODE, fade: FADE, desat: DESAT, hue: [HR, HG, HB], recolored, faded, desaturated }));
