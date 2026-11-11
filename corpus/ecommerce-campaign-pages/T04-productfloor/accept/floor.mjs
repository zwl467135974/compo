#!/usr/bin/env node
// floor.mjs — T04 product-floor acceptance: declared-spec verification.
// usage: node floor.mjs <deliverable.png> <project-dir>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const del = process.argv[2];
const proj = process.argv[3];
if (!del || !proj) { console.error("usage: floor.mjs <deliverable.png> <project-dir>"); process.exit(2); }
const spec = JSON.parse(readFileSync(join(proj, "floor-spec.json"), "utf8"));
const { W, H } = spec.canvas;

const img = await loadImage(readFileSync(del));
const cv = createCanvas(img.width, img.height);
const x = cv.getContext("2d");
x.drawImage(img, 0, 0);
const d = x.getImageData(0, 0, img.width, img.height).data;
const px = (xx, yy) => {
  const i = (yy * img.width + xx) * 4;
  return [d[i], d[i + 1], d[i + 2]];
};
const regionMean = (x0, y0, x1, y1) => {
  let r = 0, g = 0, b = 0, n = 0;
  for (let yy = Math.max(0, y0); yy < Math.min(img.height, y1); yy++) for (let xx = Math.max(0, x0); xx < Math.min(img.width, x1); xx++) {
    const p = px(xx, yy);
    r += p[0]; g += p[1]; b += p[2]; n++;
  }
  return [r / n, g / n, b / n];
};
const dmax = (a, b) => Math.max(...[0, 1, 2].map((k) => Math.abs(a[k] - b[k])));
const hsvHue = (r, g, b) => {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), dd = mx - mn;
  if (dd === 0) return -1;
  let h = mx === r ? ((g - b) / dd) % 6 : mx === g ? (b - r) / dd + 2 : (r - g) / dd + 4;
  h *= 60; return h < 0 ? h + 360 : h;
};
const inHue = (h, lo, hi) => (lo <= hi ? h >= lo && h <= hi : h >= lo || h <= hi);
const med = (arr, k) => arr.map((q) => q[k]).sort((a, b) => a - b)[Math.floor(arr.length / 2)];

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });

check("dims 750×544", img.width === W && img.height === H, `${img.width}×${img.height}`);

// 2. field corners
const corners = [[4, 4], [W - 5, 4], [4, H - 5], [W - 5, H - 5]].map(([a, b]) => regionMean(a - 2, b - 2, a + 3, b + 3));
check("field corners == declared (≤6)", corners.every((c) => dmax(c, spec.bg) <= 6), corners.map((c) => dmax(c, spec.bg).toFixed(1)).join(","));

const { cols, rows, w: CW, h: CH, fill: FILL } = spec.card;
let cardOk = true, cornerOk = true, presOk = true, presDetail = "";
let fidOk = true, fidDetail = "";
let priceOk = true, priceDetail = "";
let badgeOk = true, badgeDetail = "";
let pillOk = true, pillDetail = "";

const LISTING = join(dirname(fileURLToPath(import.meta.url)), "../../../ecommerce-listing/T02-transparent/runs");

for (const [i, p] of (spec.placements || []).entries()) {
  const [tx, ty] = p.card;
  // 3. card inner region (the band between image and price zones)
  const inner = regionMean(tx + 8, ty + CH - 8, tx + CW - 8, ty + CH - 6);
  if (dmax(inner, FILL) > 8) cardOk = false;
  // corner probes 3px in from each edge — for r=16 the arc leaves these
  // outside the card; corners COVERED BY A DECLARED OVERLAY (the corner
  // badge sits on the corner in real floors) are skipped — the badge box
  // explains the covering, the pixel check can't see under it
  for (const [dx, dy] of [[3, 3], [CW - 4, 3], [3, CH - 4], [CW - 4, CH - 4]]) {
    const covered = (spec.placements || []).some((q) => {
      const [qx, qy] = q.badge.at;
      return tx + dx >= qx - 2 && tx + dx <= qx + 66 && ty + dy >= qy - 2 && ty + dy <= qy + 28;
    });
    if (covered) continue;
    if (dmax(px(tx + dx, ty + dy), spec.bg) > 60) cornerOk = false;
  }
  // 4. product presence: non-field non-white share in the image box
  let non = 0, tot = 0;
  for (let yy = p.image.at[1]; yy < p.image.at[1] + p.image.h; yy += 2) for (let xx = p.image.at[0]; xx < p.image.at[0] + p.image.w; xx += 2) {
    const q = px(xx, yy);
    tot++;
    const isWhite = q[0] > 235 && q[1] > 235 && q[2] > 235;
    const isField = dmax(q, spec.bg) <= 10;
    if (!isWhite && !isField) non++;
  }
  if (non / Math.max(tot, 1) < 0.10) { presOk = false; presDetail += ` t${i} ${((100 * non) / tot).toFixed(0)}%`; }
  // 5. product fidelity: source composited over card fill, same window
  {
    const src = await loadImage(readFileSync(join(LISTING, `2026-11-08-${p.image.src}`, "deliverable-transparent.png")));
    const scv = createCanvas(src.width, src.height);
    const sx = scv.getContext("2d");
    sx.drawImage(src, 0, 0);
    const sd = sx.getImageData(0, 0, src.width, src.height).data;
    const S = p.image.w / src.width;
    const ins = Math.round(8 / S);
    let r = 0, g = 0, b = 0, n = 0;
    for (let yy = ins; yy < src.height - ins; yy++) for (let xx = ins; xx < src.width - ins; xx++) {
      const k = (yy * src.width + xx) * 4;
      if (sd[k + 3] < 128) { r += FILL[0]; g += FILL[1]; b += FILL[2]; }
      else { r += sd[k]; g += sd[k + 1]; b += sd[k + 2]; }
      n++;
    }
    const srcMean = [r / n, g / n, b / n];
    const m = regionMean(p.image.at[0] + 8, p.image.at[1] + 8, p.image.at[0] + p.image.w - 8, p.image.at[1] + p.image.h - 8);
    if (dmax(m, srcMean) > 10) { fidOk = false; fidDetail += ` t${i} Δ${dmax(m, srcMean).toFixed(1)}`; }
  }
  // 6. price ink: red-hue chromatic share + the big figure's spread
  {
    const [sx0, sy0, sw, sh] = p.price.slot;
    let redN = 0, slotN = 0;
    const lums = [];
    for (let yy = sy0; yy < sy0 + sh; yy++) for (let xx = sx0; xx < sx0 + sw; xx++) {
      const q = px(xx, yy);
      slotN++;
      const chroma = Math.max(q[0], q[1], q[2]) - Math.min(q[0], q[1], q[2]);
      const h = hsvHue(q[0], q[1], q[2]);
      if (chroma > 60 && q[0] > 120 && inHue(h, 345, 15)) redN++;
      lums.push(0.299 * q[0] + 0.587 * q[1] + 0.114 * q[2]);
    }
    lums.sort((a, b) => a - b);
    const spread = lums[Math.floor(lums.length * 0.95)] - lums[Math.floor(lums.length * 0.05)];
    if (redN / slotN < 0.12 || spread < 60) { priceOk = false; priceDetail += ` t${i} red${((100 * redN) / slotN).toFixed(0)}% spread${spread.toFixed(0)}`; }
  }
  // 7. badge: hue-band share ≥25% + chromatic MEDIAN == declared — the
  // band derives from the DECLARED color (the first run hard-coded the
  // red/orange families and read the green NEW badge as 0%)
  {
    const [bx, by] = p.badge.at;
    const declHue = hsvHue(p.badge.color[0], p.badge.color[1], p.badge.color[2]);
    const lo = (declHue - 25 + 360) % 360, hi = (declHue + 25) % 360;
    const reds = [];
    let share = 0, tot2 = 0;
    for (let yy = by; yy < by + 26; yy++) for (let xx = bx; xx < bx + 64; xx++) {
      const q = px(xx, yy);
      tot2++;
      const chroma = Math.max(q[0], q[1], q[2]) - Math.min(q[0], q[1], q[2]);
      const h = hsvHue(q[0], q[1], q[2]);
      const bright = Math.max(q[0], q[1], q[2]) > 100;
      if (chroma > 50 && bright && inHue(h, lo, hi)) { share++; reds.push(q); }
    }
    const disc = reds.length > 30 ? [med(reds, 0), med(reds, 1), med(reds, 2)] : [0, 0, 0];
    if (share / tot2 < 0.25 || dmax(disc, p.badge.color) > 14) { badgeOk = false; badgeDetail += ` t${i} share${((100 * share) / tot2).toFixed(0)}% Δ${reds.length > 30 ? dmax(disc, p.badge.color).toFixed(1) : "na"}`; }
  }
  // 8. CTA pill: top-strip mean + white glyph ink
  {
    const [px0, py0] = p.pill.at;
    const strip = regionMean(px0 + 12, py0 + 4, px0 + p.pill.w - 12, py0 + 8);
    if (dmax(strip, spec.pill.fill) > 16) { pillOk = false; pillDetail += ` t${i} stripΔ${dmax(strip, spec.pill.fill).toFixed(1)}`; }
    let ink = 0, tot3 = 0;
    for (let yy = py0 + 6; yy < py0 + p.pill.h - 6; yy++) for (let xx = px0 + 12; xx < px0 + p.pill.w - 12; xx++) {
      const q = px(xx, yy);
      tot3++;
      if (q[0] > 200 && q[1] > 200 && q[2] > 200) ink++;
    }
    if (ink / Math.max(tot3, 1) < 0.06) { pillOk = false; pillDetail += ` t${i} ink${((100 * ink) / tot3).toFixed(0)}%`; }
  }
}
check("cards white (≤8)", cardOk, "");
check("card corners show field", cornerOk, "");
check("product presence ≥10%", presOk, presDetail);
check("product fidelity over fill (≤10)", fidOk, fidDetail);
check("price red share ≥12% + spread ≥60", priceOk, priceDetail);
check("badge share ≥25% + median ≤14", badgeOk, badgeDetail);
check("CTA pills red + glyph ink ≥6%", pillOk, pillDetail);

// 9. grid consistency
for (const [r, ty] of rows.entries()) {
  const tops = [];
  for (const tx of cols) {
    let top = -1;
    for (let yy = ty - 8; yy < ty + 20 && top < 0; yy++) {
      let n = 0;
      for (let xx = tx + 20; xx < tx + CW - 20; xx += 2) if (dmax(px(xx, yy), FILL) <= 10) n++;
      if (n >= 50) top = yy;
    }
    tops.push(top);
  }
  check(`row ${r} tops ≤2px`, tops.every((t) => t >= 0) && Math.max(...tops) - Math.min(...tops) <= 2, tops.join(","));
}
check("margins ≥8px", cols[0] >= 8 && cols[cols.length - 1] + CW <= W - 8 && rows[0] >= 8 && rows[rows.length - 1] + CH <= H - 8, "");

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ file: del, size: `${img.width}x${img.height}`, rung: spec.rung, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
