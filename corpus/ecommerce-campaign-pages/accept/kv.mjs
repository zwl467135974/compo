#!/usr/bin/env node
// kv.mjs — T01 first-screen KV acceptance: declared-spec verification.
// usage: node kv.mjs <deliverable.jpg> <project-dir>
// Every clause runs at its real threshold (the quality bar); the spec
// (kv-spec.json) is the generator's declaration — render must match
// declaration.
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const del = process.argv[2];
const proj = process.argv[3];
if (!del || !proj) { console.error("usage: kv.mjs <deliverable.jpg> <project-dir>"); process.exit(2); }
const spec = JSON.parse(readFileSync(join(proj, "kv-spec.json"), "utf8"));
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
  for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) {
    const p = px(xx, yy);
    r += p[0]; g += p[1]; b += p[2]; n++;
  }
  return [r / n, g / n, b / n];
};
const lum = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];
const hsvHue = (r, g, b) => {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), dd = mx - mn;
  if (dd === 0) return -1;
  let h = mx === r ? ((g - b) / dd) % 6 : mx === g ? (b - r) / dd + 2 : (r - g) / dd + 4;
  h *= 60; return h < 0 ? h + 360 : h;
};

const failures = [];
const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });

// 1. dims
check("dims 750×600", img.width === W && img.height === H, `${img.width}×${img.height}`);

// 2. bg bands
const top = regionMean(20, 8, 130, 24)[0] !== undefined ? [
  ...[0, 1, 2].map((k) => (regionMean(20, 8, 130, 24)[k] + regionMean(W - 130, 8, W - 20, 24)[k]) / 2),
][0] !== undefined ? [
  (regionMean(20, 8, 130, 24)[0] + regionMean(W - 130, 8, W - 20, 24)[0]) / 2,
  (regionMean(20, 8, 130, 24)[1] + regionMean(W - 130, 8, W - 20, 24)[1]) / 2,
  (regionMean(20, 8, 130, 24)[2] + regionMean(W - 130, 8, W - 20, 24)[2]) / 2,
] : [0, 0, 0] : [0, 0, 0];
const bottom = regionMean(20, H - 24, Math.min(370, spec.slots.product.box[0] - 10), H - 8); // left of the product — the exposed bg
const dTop = Math.max(...top.map((v, i) => Math.abs(v - spec.bg.top[i])));
const dBot = Math.max(...bottom.map((v, i) => Math.abs(v - spec.bg.bottom[i])));
check("bg bands == declared (≤6)", dTop <= 6 && dBot <= 6, `top Δ${dTop.toFixed(1)} bottom Δ${dBot.toFixed(1)}`);

// 3. glow
const glowC = lum(regionMean(Math.round(spec.glow.cx) - 40, Math.round(spec.glow.cy) - 40, Math.round(spec.glow.cx) + 40, Math.round(spec.glow.cy) + 40));
const corner = Math.min(lum(px(12, 12)), lum(px(W - 13, 12)), lum(px(12, H - 13)), lum(px(W - 13, H - 13)));
check("glow ≥ corners + strength/3", glowC >= corner + spec.glow.strength / 3, `center ${glowC.toFixed(0)} vs corner ${corner.toFixed(0)}`);

// the ink stats over a slot (px far from the local bg = ink)
const slotStats = (box) => {
  const [x0, y0, x1, y1] = box;
  const lums = [];
  for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) lums.push({ l: lum(px(xx, yy)), r: px(xx, yy)[0], g: px(xx, yy)[1], b: px(xx, yy)[2] });
  lums.sort((a, b) => a.l - b.l);
  const p5 = lums[Math.floor(lums.length * 0.05)].l, p95 = lums[Math.floor(lums.length * 0.95)].l;
  return { lums, p5, p95 };
};

// 4-6. the gold title — ONE ink set (the slot's brightest quartile: the
// glyphs over the glow-lit field), positions kept for the gradient check
const ts = spec.slots.title;
const t = slotStats(ts.box);
check("title ink spread ≥60", t.p95 - t.p5 >= 60, `p95−p5 = ${(t.p95 - t.p5).toFixed(0)}`);
const q25 = t.lums[Math.floor(t.lums.length * 0.75)].l;
const ink = [];
for (let yy = ts.box[1]; yy < ts.box[3]; yy++) for (let xx = ts.box[0]; xx < ts.box[2]; xx++) {
  const p = px(xx, yy);
  if (lum(p) >= q25) ink.push({ x: xx, y: yy, r: p[0], g: p[1], b: p[2], l: lum(p) });
}
const golds = ink.filter((p) => {
  const h = hsvHue(p.r, p.g, p.b);
  return h >= spec.goldHue[0] && h <= spec.goldHue[1];
});
check("gold hue share ≥60%", ink.length && golds.length / ink.length >= 0.6, `${((100 * golds.length) / Math.max(ink.length, 1)).toFixed(0)}% of ${ink.length}`);
const midY = (ts.box[1] + ts.box[3]) / 2;
let upV = 0, upN = 0, dnV = 0, dnN = 0;
for (const p of ink) {
  if (p.y < midY) { upV += p.l; upN++; } else { dnV += p.l; dnN++; }
}
check("gold gradient light→dark downward", upV / Math.max(upN, 1) > dnV / Math.max(dnN, 1), `up ${(upV / Math.max(upN, 1)).toFixed(0)} vs down ${(dnV / Math.max(dnN, 1)).toFixed(0)}`);

// 7. date + benefit ink
for (const [name, key] of [["date", "date"], ["benefit", "benefit"]]) {
  const s = slotStats(spec.slots[key].box);
  check(`${name} ink spread ≥60`, s.p95 - s.p5 >= 60, `p95−p5 = ${(s.p95 - s.p5).toFixed(0)}`);
}

// 8. product presence (the product slot's share of px that are neither
//    bg-red nor glow-bright: the product is dark/desaturated against the
//    red field)
const ps = spec.slots.product;
let prod = 0, pn = 0;
for (let yy = ps.box[1]; yy < ps.box[3]; yy++) for (let xx = ps.box[0]; xx < ps.box[2]; xx++) {
  const [r, g, b] = px(xx, yy);
  pn++;
  const isBg = (r > 90 && r > g * 1.8 && r > b * 1.8) || (r > 200 && g > 150 && b < 130); // the red field or the gold glow
  if (!isBg) prod++;
}
check("product presence ≥15%", prod / pn >= 0.15, `${((100 * prod) / pn).toFixed(1)}%`);

// 9. product shadow: rows under the product, left of it (the shadow band)
// the shadow reads in the RED channel (the shoe's semi edge is pale — its
// luminance matches the bg; the shadow's dark red drops R specifically)
const underR = regionMean(ps.box[0] + 60, Math.min(H - 1, ps.box[3] + 2), ps.box[0] + 200, Math.min(H - 1, ps.box[3] + 26))[0];
const bgR = regionMean(60, Math.min(H - 1, ps.box[3] + 2), 180, Math.min(H - 1, ps.box[3] + 26))[0];
check("product shadow present", underR < bgR - 12, `under R ${underR.toFixed(0)} vs bg R ${bgR.toFixed(0)}`);

// 10. margins: every declared content slot ≥8px inside the canvas
// (spec-driven — the full-bleed bg makes pixel-strip checks meaningless)
let marginOk = true, marginDetail = "";
for (const [name, skey] of [["title", "title"], ["date", "date"], ["benefit", "benefit"], ["product", "product"]]) {
  const b = spec.slots[skey].box;
  if (b[0] < 8 || b[1] < 8 || b[2] > W - 8 || b[3] > H - 8) { marginOk = false; marginDetail = `${name} box ${b}`; }
}
check("margins ≥8px (declared slots)", marginOk, marginDetail);

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
const out = {
  file: del, size: `${img.width}x${img.height}`,
  pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`),
  checks,
};
console.log(JSON.stringify(out));
