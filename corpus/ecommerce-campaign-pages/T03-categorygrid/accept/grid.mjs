#!/usr/bin/env node
// grid.mjs — T03 category-grid acceptance: declared-spec verification.
// usage: node grid.mjs <deliverable.png> <project-dir>
// Every clause at its real threshold; grid-spec.json is the declaration.
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const del = process.argv[2];
const proj = process.argv[3];
if (!del || !proj) { console.error("usage: grid.mjs <deliverable.png> <project-dir>"); process.exit(2); }
const spec = JSON.parse(readFileSync(join(proj, "grid-spec.json"), "utf8"));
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

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });

// 1. dims
check("dims 750×390", img.width === W && img.height === H, `${img.width}×${img.height}`);

// 2. page field (corners + the row gaps between tiles)
const corners = [[4, 4], [W - 5, 4], [4, H - 5], [W - 5, H - 5]].map(([a, b]) => regionMean(a - 2, b - 2, a + 3, b + 3));
check("field corners == declared (≤6)", corners.every((c) => dmax(c, spec.bg) <= 6), corners.map((c) => dmax(c, spec.bg).toFixed(1)).join(","));

const { cols, rows } = spec.tile;
let elemOk = true, elemDetail = "";
let scaleOk = true;
let pillOk = true, pillDetail = "";
let tileOk = true, cornerOk = true;

for (const [i, p] of (spec.placements || []).entries()) {
  const [tx, ty] = p.tile;
  // 3. tile inner region: the band between the element/pill zones
  const inner = regionMean(tx + 6, ty + spec.tile.h - 8, tx + spec.tile.w - 6, ty + spec.tile.h - 6);
  if (dmax(inner, spec.tile.fill) > 8) { tileOk = false; }
  // 4. the four corner probes (r=14 rounding shows the field)
  for (const [dx, dy] of [[4, 4], [spec.tile.w - 5, 4], [4, spec.tile.h - 5], [spec.tile.w - 5, spec.tile.h - 5]]) {
    const m = px(tx + dx, ty + dy);
    if (dmax(m, spec.bg) > 60) cornerOk = false;
  }
  // 5. element fingerprint: the placed inset-window mean == the source
  // COMPOSITED OVER THE DECLARED TILE FILL (transparent source px show the
  // white card beneath in the flat render — the opaque-only source mean
  // reads saturated colors and diverges by construction; run-1 proved the
  // model: expected-over-white (181.6,224.5,245.9) vs render (181.2,224.4,245.9))
  if (p.elem) {
    const src = await loadImage(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../materials/tutorial/web-t03/tiles", p.elem.src)));
    const scv = createCanvas(src.width, src.height);
    const sx = scv.getContext("2d");
    sx.drawImage(src, 0, 0);
    const sd = sx.getImageData(0, 0, src.width, src.height).data;
    const S = p.elem.w / src.width;
    const inset = Math.round((p.elem.probeInset || 8) / S);
    let r = 0, g = 0, b = 0, n = 0;
    for (let yy = inset; yy < src.height - inset; yy++) for (let xx = inset; xx < src.width - inset; xx++) {
      const k = (yy * src.width + xx) * 4;
      if (sd[k + 3] < 128) { r += spec.tile.fill[0]; g += spec.tile.fill[1]; b += spec.tile.fill[2]; }
      else { r += sd[k]; g += sd[k + 1]; b += sd[k + 2]; }
      n++;
    }
    const srcMean = [r / n, g / n, b / n];
    const ins = p.elem.probeInset || 8;
    const m = regionMean(p.elem.at[0] + ins, p.elem.at[1] + ins, p.elem.at[0] + p.elem.w - ins, p.elem.at[1] + p.elem.h - ins);
    if (dmax(m, srcMean) > 8) { elemOk = false; elemDetail += ` t${i} Δ${dmax(m, srcMean).toFixed(1)}`; }
    if (Math.abs(p.elem.h - spec.elemH) > 1) scaleOk = false;
  } else if (p.mark) {
    // R2's own vocabulary: the mark disc's chromatic MEDIAN == declared
    // color (median — the glyph's antialiased boundary poisons means,
    // the T02 badge lesson) + white glyph ink present
    const [mx, my] = p.mark.at;
    const reds = [];
    let inkN = 0, boxN = 0;
    for (let yy = my; yy < my + p.mark.d; yy++) for (let xx = mx; xx < mx + p.mark.d; xx++) {
      const q = px(xx, yy);
      boxN++;
      const chroma = Math.max(q[0], q[1], q[2]) - Math.min(q[0], q[1], q[2]);
      if (q[0] > 210 && q[1] > 210 && q[2] > 210) inkN++;
      const dc = Math.hypot(xx - (mx + p.mark.d / 2), yy - (my + p.mark.d / 2));
      if (dc <= p.mark.d / 2 - 6 && chroma > 40) reds.push(q);
    }
    const med = (arr, k) => arr.map((q) => q[k]).sort((a, b) => a - b)[Math.floor(arr.length / 2)];
    const disc = reds.length > 40 ? [med(reds, 0), med(reds, 1), med(reds, 2)] : [0, 0, 0];
    if (reds.length <= 40 || dmax(disc, p.mark.color) > 14 || inkN / Math.max(boxN, 1) < 0.04) {
      elemOk = false;
      elemDetail += ` t${i} discΔ${reds.length > 40 ? dmax(disc, p.mark.color).toFixed(1) : "n/a"} ink${((100 * inkN) / Math.max(boxN, 1)).toFixed(0)}%`;
    }
  }
  // 7. CTA pill: top-strip mean == red; white glyph ink share
  const [px0, py0] = p.pill.at;
  const strip = regionMean(px0 + 10, py0 + 3, px0 + p.pill.w - 10, py0 + 7);
  if (dmax(strip, spec.pill.fill) > 12) { pillOk = false; pillDetail += ` t${i} stripΔ${dmax(strip, spec.pill.fill).toFixed(1)}`; }
  let ink = 0, tot = 0;
  for (let yy = py0 + 4; yy < py0 + p.pill.h - 4; yy++) for (let xx = px0 + 8; xx < px0 + p.pill.w - 8; xx++) {
    const q = px(xx, yy);
    tot++;
    if (q[0] > 200 && q[1] > 200 && q[2] > 200) ink++;
  }
  if (ink / Math.max(tot, 1) < 0.06) { pillOk = false; pillDetail += ` t${i} ink${((100 * ink) / tot).toFixed(0)}%`; }
}
check("tile cards white (≤8)", tileOk, "");
check("tile corners show field", cornerOk, "");
check("element fingerprints (≤8)", elemOk, elemDetail);
check("element scale == declared (±1)", scaleOk, "");
check("CTA pills red + glyph ink ≥6%", pillOk, pillDetail);

// 8. grid consistency: per row, tile tops equal (the cards are white —
// probe the card's left edge x at its row's y band for white onset)
for (const [r, ty] of rows.entries()) {
  const tops = [];
  for (const [c, tx] of cols.entries()) {
    let top = -1;
    for (let yy = ty - 8; yy < ty + 20 && top < 0; yy++) {
      let n = 0;
      for (let xx = tx + 10; xx < tx + spec.tile.w - 10; xx += 2) if (dmax(px(xx, yy), spec.tile.fill) <= 10) n++;
      if (n >= 40) top = yy;
    }
    tops.push(top);
  }
  check(`row ${r} tops ≤2px`, tops.every((t) => t >= 0) && Math.max(...tops) - Math.min(...tops) <= 2, tops.join(","));
}

// 9. margins: outer tile boxes sit ≥8px inside
check("margins ≥8px", cols[0] >= 8 && cols[cols.length - 1] + spec.tile.w <= W - 8 && rows[0] >= 8 && rows[rows.length - 1] + spec.tile.h <= H - 8, "");

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ file: del, size: `${img.width}x${img.height}`, rung: spec.rung, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
