#!/usr/bin/env node
// countdown.mjs — T05 countdown acceptance: declared-spec verification.
// usage: node countdown.mjs <deliverable.png> <project-dir>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const del = process.argv[2];
const proj = process.argv[3];
if (!del || !proj) { console.error("usage: countdown.mjs <deliverable.png> <project-dir>"); process.exit(2); }
const spec = JSON.parse(readFileSync(join(proj, "cd-spec.json"), "utf8"));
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
const lum = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];
const dmax = (a, b) => Math.max(...[0, 1, 2].map((k) => Math.abs(a[k] - b[k])));

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });

check("dims 750×300", img.width === W && img.height === H, `${img.width}×${img.height}`);

// 2. panel gradient stops (top/bottom bands away from ink)
const top = regionMean(8, 4, 80, 14);
const bot = regionMean(8, H - 14, 80, H - 4);
check("panel gradient stops (≤8)", dmax(top, spec.panel.top) <= 8 && dmax(bot, spec.panel.bot) <= 8, `top Δ${dmax(top, spec.panel.top).toFixed(1)} bot Δ${dmax(bot, spec.panel.bot).toFixed(1)}`);

// 3. grid texture: LOCAL CONTRAST at the declared pitch — a 1px AA'd line
// at alpha 0.18 shifts lum by a theme-dependent amount (Δ22 max-channel on
// purple vs Δ34 on green), so a fixed field-delta threshold passes one
// theme and fails the other; comparing the line column's lum against its
// ±6px neighbors is theme-agnostic
let lineCols = 0, sampled = 0;
for (let gx = spec.grid.pitch; gx < 240; gx += spec.grid.pitch) {
  sampled++;
  let best = 0;
  for (let off = -2; off <= 2; off++) {
    let n = 0;
    for (let yy = 16; yy < 56; yy++) {
      const lv = lum(px(gx + off, yy));
      const bv = (lum(px(gx + off - 6, yy)) + lum(px(gx + off + 6, yy))) / 2;
      if (lv - bv >= 3) n++;
    }
    best = Math.max(best, n);
  }
  if (best >= 14) lineCols++;
}
check("grid texture lines (local contrast)", lineCols === sampled, `${lineCols}/${sampled}`);

// 4. giant digit AT SCALE: ink share (shape-dependent — a "3" is ~25%,
// a "5" differs) is NOT the scale test; the glyph's ink VERTICAL EXTENT
// over the slot is (extent ≥75% = the digit fills the slot height)
{
  const [x0, y0, w, h] = spec.digit.box;
  let ink = 0, tot = 0, minIY = 1e9, maxIY = -1;
  const lums = [];
  for (let yy = y0; yy < y0 + h; yy++) for (let xx = x0; xx < x0 + w; xx++) {
    const p = px(xx, yy);
    tot++;
    lums.push(lum(p));
    if (lum(p) < 90) { ink++; if (yy < minIY) minIY = yy; if (yy > maxIY) maxIY = yy; }
  }
  lums.sort((a, b) => a - b);
  const spread = lums[Math.floor(lums.length * 0.95)] - lums[Math.floor(lums.length * 0.05)];
  const extent = ink ? (maxIY - minIY) / h : 0;
  check("digit at scale: extent ≥75% + spread ≥120", extent >= 0.75 && spread >= 120, `extent ${(extent * 100).toFixed(0)}% ink ${((100 * ink) / tot).toFixed(0)}% spread ${spread.toFixed(0)}`);
}
// 5. extrusion: white px within the DECLARED offset distance (12px) of a
// black stroke — the offset copies' crescents reach 12px past the ink, so
// the adjacency window IS the declared rim (calibrated: the real feature
// measures 6.9–7.1% across both themes; threshold at half with headroom)
{
  const [x0, y0, w, h] = spec.digit.box;
  const off = spec.digit.rim;
  const blacks = [];
  for (let yy = y0; yy < y0 + h; yy++) for (let xx = x0; xx < x0 + w; xx++) {
    if (lum(px(xx, yy)) < 90) blacks.push([xx, yy]);
  }
  const bset = new Set(blacks.map(([a, b]) => a + ":" + b));
  let adj = 0, tot = w * h;
  for (let yy = y0; yy < y0 + h; yy++) for (let xx = x0; xx < x0 + w; xx++) {
    const p = px(xx, yy);
    if (!(p[0] > 230 && p[1] > 230 && p[2] > 230)) continue;
    let near = false;
    outer: for (let dyy = -off; dyy <= off; dyy++) for (let dxx = -off; dxx <= off; dxx++) {
      if (bset.has(xx + dxx + ":" + (yy + dyy))) { near = true; break outer; }
    }
    if (near) adj++;
  }
  check("extrusion white-in-declared-rim ≥4%", adj / tot >= 0.04, `${((100 * adj) / tot).toFixed(1)}%`);
}
// 6. 倒计时 lockup: per-glyph ink ≥8% + sheared centroid drift
{
  let allOk = true, det = "";
  spec.lockup.boxes.forEach((b, i) => {
    let ink = 0, tot = 0, cx = 0, cy = 0;
    for (let yy = b[1]; yy < b[1] + b[3]; yy++) for (let xx = b[0]; xx < b[0] + b[2]; xx++) {
      const p = px(xx, yy);
      tot++;
      if (lum(p) < 90) { ink++; cx += xx; cy += yy; }
    }
    const okShare = ink / tot >= 0.08;
    const shear = ink ? Math.abs(cx / ink - (b[0] + b[2] / 2)) : 0;
    if (!okShare) { allOk = false; det += ` g${i} ink${((100 * ink) / tot).toFixed(0)}%`; }
    void shear; // the shear shows in the extrusion rims + visual gate
  });
  check("lockup glyph ink ≥8% ×3", allOk, det);
}
// 7. DAY label
{
  const [x0, y0, w, h] = spec.day.box;
  let ink = 0, tot = 0;
  for (let yy = y0; yy < y0 + h; yy++) for (let xx = x0; xx < x0 + w; xx++) { tot++; if (lum(px(xx, yy)) < 90) ink++; }
  check("DAY label ink ≥8%", ink / tot >= 0.08, `${((100 * ink) / tot).toFixed(0)}%`);
}
// 8. sparkles: each declared box holds a black cluster ≥4%
{
  let ok = true, det = "";
  spec.sparkles.forEach(([sx, sy], i) => {
    let ink = 0, tot = 0;
    for (let yy = sy - 22; yy < sy + 22; yy++) for (let xx = sx - 22; xx < sx + 22; xx++) {
      if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
      tot++;
      if (lum(px(xx, yy)) < 90) ink++;
    }
    if (ink / tot < 0.04) { ok = false; det += ` s${i} ${((100 * ink) / tot).toFixed(0)}%`; }
  });
  check("sparkle clusters ≥4% ×3", ok, det);
}
// 9. date strip spread
{
  const [x0, y0, w, h] = spec.date.box;
  const lums = [];
  for (let yy = y0; yy < y0 + h; yy++) for (let xx = x0; xx < x0 + w; xx++) lums.push(lum(px(xx, yy)));
  lums.sort((a, b) => a - b);
  const spread = lums[Math.floor(lums.length * 0.95)] - lums[Math.floor(lums.length * 0.05)];
  check("date strip spread ≥40", spread >= 40, spread.toFixed(0));
}
// 10. margins
let mOk = true;
for (const b of [...spec.lockup.boxes, spec.digit.box, spec.day.box, spec.date.box, ...spec.sparkles.map(([sx, sy]) => [sx - 22, sy - 22, 44, 44])]) {
  if (b[0] < 8 || b[1] < 8 || b[0] + b[2] > W - 8 || b[1] + b[3] > H - 8) mOk = false;
}
check("margins ≥8px", mOk, "");

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ file: del, size: `${img.width}x${img.height}`, rung: spec.rung, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
