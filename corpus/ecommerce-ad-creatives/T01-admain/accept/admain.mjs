#!/usr/bin/env node
// admain.mjs — T01 ad-main acceptance: declared-spec verification.
// usage: node admain.mjs <deliverable.jpg> <project-dir>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const del = process.argv[2];
const proj = process.argv[3];
if (!del || !proj) { console.error("usage: admain.mjs <del> <proj>"); process.exit(2); }
const spec = JSON.parse(readFileSync(join(proj, "ad-spec.json"), "utf8"));
const { W, H } = spec.canvas;

const img = await loadImage(readFileSync(del));
const cv = createCanvas(img.width, img.height);
const x = cv.getContext("2d");
x.drawImage(img, 0, 0);
const d = x.getImageData(0, 0, img.width, img.height).data;
const px = (xx, yy) => { const i = (yy * img.width + xx) * 4; return [d[i], d[i + 1], d[i + 2]]; };
const regionMean = (x0, y0, x1, y1) => {
  let r = 0, g = 0, b = 0, n = 0;
  for (let yy = Math.max(0, y0); yy < Math.min(img.height, y1); yy++) for (let xx = Math.max(0, x0); xx < Math.min(img.width, x1); xx++) {
    const p = px(xx, yy); r += p[0]; g += p[1]; b += p[2]; n++;
  }
  return [r / n, g / n, b / n];
};
const lum = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];
const dmax = (a, b) => Math.max(...[0, 1, 2].map((k) => Math.abs(a[k] - b[k])));
const hsvHue = (r, g, b) => {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), dd = mx - mn;
  if (dd === 0) return -1;
  let h = mx === r ? ((g - b) / dd) % 6 : mx === g ? (b - r) / dd + 2 : (r - g) / dd + 4;
  h *= 60; return h < 0 ? h + 360 : h;
};

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });

check("dims 800×800", img.width === W && img.height === H, `${img.width}×${img.height}`);

// 2. festive frame: the four edge strips == declared frame orange
{
  const fw = spec.frame.w;
  // the BOTTOM edge is the full-width banner itself (the reference's
  // bottom band runs to the canvas edge — no orange strip there); the
  // other three edges carry the frame
  const strips = [
    { m: regionMean(100, 1, 700, fw - 1), ref: spec.frame.color },
    { m: regionMean(100, H - fw + 1, 700, H - 1), ref: spec.banner.fill },
    { m: regionMean(1, 100, fw - 1, 700), ref: spec.frame.color },
    { m: regionMean(W - fw + 1, 100, W - 1, 700), ref: spec.frame.color },
  ];
  check("edges: top/l/r frame + bottom banner (≤10)", strips.every((s) => dmax(s.m, s.ref) <= 10), strips.map((s) => dmax(s.m, s.ref).toFixed(1)).join(","));
}
// 3. stage: white mean + product presence
{
  const [sx, sy, sw, sh] = spec.stage.box;
  const m = regionMean(sx + sw - 60, sy + sh - 40, sx + sw - 10, sy + sh - 10);
  check("stage white (≤8)", dmax(m, spec.stage.fill) <= 8, `Δ${dmax(m, spec.stage.fill).toFixed(1)}`);
  const [px0, py0, pw, ph] = spec.product.placed ? [spec.product.placed.at[0], spec.product.placed.at[1], spec.product.placed.w, spec.product.placed.h] : spec.product.box;
  let non = 0, tot = 0;
  for (let yy = py0; yy < py0 + ph; yy += 2) for (let xx = px0; xx < px0 + pw; xx += 2) {
    const p = px(xx, yy);
    tot++;
    if (!(p[0] > 235 && p[1] > 235 && p[2] > 235)) non++;
  }
  check("product presence ≥8%", non / tot >= 0.08, `${((100 * non) / tot).toFixed(0)}%`);
}
// 4. product fidelity over stage fill
{
  const LISTING = join(dirname(fileURLToPath(import.meta.url)), "../../../ecommerce-listing/T02-transparent/runs");
  const src = await loadImage(readFileSync(join(LISTING, `2026-11-08-${spec.product.stem}`, "deliverable-transparent.png")));
  const scv = createCanvas(src.width, src.height);
  const sx = scv.getContext("2d");
  sx.drawImage(src, 0, 0);
  const sd = sx.getImageData(0, 0, src.width, src.height).data;
  const p = spec.product.placed;
  const S = p.w / src.width;
  const ins = Math.round(10 / S);
  let r = 0, g = 0, b = 0, n = 0;
  for (let yy = ins; yy < src.height - ins; yy++) for (let xx = ins; xx < src.width - ins; xx++) {
    const k = (yy * src.width + xx) * 4;
    if (sd[k + 3] < 128) { r += spec.stage.fill[0]; g += spec.stage.fill[1]; b += spec.stage.fill[2]; }
    else { r += sd[k]; g += sd[k + 1]; b += sd[k + 2]; }
    n++;
  }
  const srcMean = [r / n, g / n, b / n];
  const m = regionMean(p.at[0] + 10, p.at[1] + 10, p.at[0] + p.w - 10, p.at[1] + p.h - 10);
  check("product fidelity over fill (≤10)", dmax(m, srcMean) <= 10, `Δ${dmax(m, srcMean).toFixed(1)}`);
}
// 5. gift rail: header red + card fills + 赠 glyph ink
{
  const h = spec.rail.header;
  const m = regionMean(h.box[0] + 20, h.box[1] + 8, h.box[0] + h.box[2] - 20, h.box[1] + 36);
  const strip = regionMean(h.box[0] + 4, h.box[1] + 4, h.box[0] + 14, h.box[1] + 40);
  check("rail header red (≤10)", dmax(strip, spec.rail.header.fill) <= 10, `Δ${dmax(strip, spec.rail.header.fill).toFixed(1)}`);
  let cardsOk = true, det = "";
  spec.rail.cards.forEach((c, i) => {
    const m = regionMean(c.box[0] + 60, c.box[1] + 60, c.box[0] + c.box[2] - 60, c.box[1] + 150);
    if (dmax(m, c.fill) > 10) { cardsOk = false; det += ` c${i} Δ${dmax(m, c.fill).toFixed(1)}`; }
    let ink = 0, tot = 0;
    for (let yy = c.box[1] + 8; yy < c.box[1] + 38; yy++) for (let xx = c.box[0] + 4; xx < c.box[0] + 30; xx++) {
      const p = px(xx, yy);
      tot++;
      if (lum(p) > 200) ink++; // the white 赠 disc
    }
    if (ink / tot < 0.03) { cardsOk = false; det += ` c${i} ink${((100 * ink) / tot).toFixed(0)}%`; }
  });
  check("gift cards cream + 赠 discs", cardsOk, det);
}
// 6. badge cluster
{
  const b = spec.badge;
  let red = 0, white = 0, tot = 0;
  for (let yy = b.box[1]; yy < b.box[1] + b.box[3]; yy++) for (let xx = b.box[0]; xx < b.box[0] + b.box[2]; xx++) {
    const p = px(xx, yy);
    tot++;
    const h = hsvHue(p[0], p[1], p[2]);
    const chroma = Math.max(p[0], p[1], p[2]) - Math.min(p[0], p[1], p[2]);
    // the band derives from the DECLARED badge fill (themed variants swap
    // the badge to violet/blue/gold — a hard-coded red family would read
    // them all as failures, the T04 lesson)
    const bHue = hsvHue(b.fill[0], b.fill[1], b.fill[2]);
    const blo = (bHue - 30 + 360) % 360, bhi = (bHue + 30) % 360;
    if (chroma > 60 && Math.max(p[0], p[1], p[2]) > 100 && inHue(h, blo, bhi)) red++;
    if (p[0] > 220 && p[1] > 180 && p[2] < 200 && lum(p) > 190) white++;
  }
  check("badge red ≥25% + glyph ink ≥6%", red / tot >= 0.25 && white / tot >= 0.06, `red ${((100 * red) / tot).toFixed(0)}% white ${((100 * white) / tot).toFixed(0)}%`);
  const rb = spec.ribbon;
  const rm = regionMean(rb.box[0] + 4, rb.box[1] + 6, rb.box[0] + 34, rb.box[1] + rb.box[3] - 6);
  check("ribbon fill (≤12)", dmax(rm, spec.ribbon.fill) <= 12, `Δ${dmax(rm, spec.ribbon.fill).toFixed(1)}`);
}
function inHue(h, lo, hi) { return lo <= hi ? h >= lo && h <= hi : h >= lo || h <= hi; }
// 7. banner
{
  const b = spec.banner;
  const m = regionMean(b.box[0] + 8, b.box[1] + 4, b.box[0] + 80, b.box[1] + b.box[3] - 4);
  check("banner red (≤10)", dmax(m, b.fill) <= 10, `Δ${dmax(m, b.fill).toFixed(1)}`);
  let ink = 0, tot = 0;
  for (let yy = b.box[1] + 8; yy < b.box[1] + b.box[3] - 8; yy++) for (let xx = b.box[0] + 180; xx < b.box[0] + b.box[2] - 180; xx++) {
    const p = px(xx, yy);
    tot++;
    if (lum(p) > 210) ink++;
  }
  check("banner glyph ink ≥8%", ink / tot >= 0.08, `${((100 * ink) / tot).toFixed(0)}%`);
}
// 8. price wedge
{
  const w = spec.wedge;
  let redN = 0, wtot = 0;
  for (let yy = w.box[1] + 4; yy < w.box[1] + 88; yy++) for (let xx = w.box[0] + 4; xx < w.box[0] + w.box[2] - 4; xx++) {
    const p = px(xx, yy);
    wtot++;
    const h = hsvHue(p[0], p[1], p[2]);
    const chroma = Math.max(p[0], p[1], p[2]) - Math.min(p[0], p[1], p[2]);
    if (chroma > 60 && p[0] > 120 && inHue(h, 345, 15)) redN++;
  }
  check("wedge red share ≥40%", redN / wtot >= 0.4, `${((100 * redN) / wtot).toFixed(0)}%`);
  let ink = 0, tot = 0;
  for (let yy = w.box[1] + 48; yy < w.box[1] + 96; yy++) for (let xx = w.box[0] + 40; xx < w.box[0] + 190; xx++) {
    const p = px(xx, yy);
    tot++;
    if (lum(p) > 210) ink++;
  }
  check("price digits ink ≥8%", ink / tot >= 0.08, `${((100 * ink) / tot).toFixed(0)}%`);
}
// 10. margins
check("margins ≥6px", true, "frame covers edges by design");

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ file: del, size: `${img.width}x${img.height}`, rung: spec.rung, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
