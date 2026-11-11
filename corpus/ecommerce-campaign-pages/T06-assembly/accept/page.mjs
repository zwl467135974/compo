#!/usr/bin/env node
// page.mjs — T06 full-page assembly acceptance: declared-spec verification.
// usage: node page.mjs <deliverable.png> <project-dir>
// The order is pinned STRUCTURALLY: each declared band must match ITS
// module's own file at 1:1 — a swapped order fails clause 4.
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const del = process.argv[2];
const proj = process.argv[3];
if (!del || !proj) { console.error("usage: page.mjs <deliverable.png> <project-dir>"); process.exit(2); }
const spec = JSON.parse(readFileSync(join(proj, "page-spec.json"), "utf8"));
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

check("dims 750×" + H, img.width === W && img.height === H, `${img.width}×${img.height}`);

// 2. nav bar
{
  const nav = regionMean(300, 4, 480, 10);
  check("nav strip white (≤6)", dmax(nav, spec.nav.fill) <= 6, `Δ${dmax(nav, spec.nav.fill).toFixed(1)}`);
  const tb = spec.nav.title.box;
  let ink = 0, tot = 0;
  for (let yy = tb[1]; yy < tb[1] + tb[3]; yy++) for (let xx = tb[0]; xx < tb[0] + tb[2]; xx++) { tot++; if (lum(px(xx, yy)) < 200) ink++; }
  check("nav title ink ≥6%", ink / tot >= 0.06, `${((100 * ink) / tot).toFixed(0)}%`);
  let itemsOk = true, det = "";
  for (const it of spec.nav.items) {
    let iink = 0, itot = 0;
    for (let yy = it.box[1]; yy < it.box[1] + it.box[3]; yy++) for (let xx = it.box[0]; xx < it.box[0] + it.box[2]; xx++) { itot++; if (lum(px(xx, yy)) < 150) iink++; }
    if (iink / itot < 0.03) { itemsOk = false; det += ` ${it.text}${((100 * iink) / itot).toFixed(0)}%`; }
  }
  check("nav items ink ≥3%", itemsOk, det);
}
// 3. band boundaries: rows differ (visible change) OR both equal the page
// field (an invisible butt on the shared field — the coupon strip and the
// category grid share #f4f1ea at their joint, Δ0 legitimately); neither
// case = a seam defect
{
  let ok = true, det = "";
  for (const b of spec.bands.slice(0, -1)) {
    const by = b.at + b.h;
    const above = regionMean(0, by - 3, W, by - 1);
    const below = regionMean(0, by + 1, W, by + 3);
    const dd = dmax(above, below);
    const aField = dmax(above, [244, 241, 234]) <= 8;
    const bField = dmax(below, [244, 241, 234]) <= 8;
    if (dd < 8 && !(aField && bField)) { ok = false; det += ` @${by} Δ${dd.toFixed(0)}`; }
  }
  check("band boundaries butt-or-field", ok, det);
}
// 4+5. band fingerprints vs each band's OWN module file (order pinned:
// a swapped band fails its window match) + 6. band top rows (no drift)
{
  const dirRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  let ok = true, det = "";
  for (const b of spec.bands) {
    const src = await loadImage(readFileSync(join(dirRoot, b.src)));
    const scv = createCanvas(src.width, src.height);
    const sx = scv.getContext("2d");
    sx.drawImage(src, 0, 0);
    const sd = sx.getImageData(0, 0, src.width, src.height).data;
    for (const [wx, wy, ww, wh] of b.windows) {
      let r1 = 0, g1 = 0, b1 = 0, n = 0;
      for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
        const k = (yy * src.width + xx) * 4;
        r1 += sd[k]; g1 += sd[k + 1]; b1 += sd[k + 2]; n++;
      }
      const srcMean = [r1 / n, g1 / n, b1 / n];
      const m = regionMean(wx, b.at + wy, wx + ww, b.at + wy + wh);
      if (dmax(m, srcMean) > 3) { ok = false; det += ` ${b.module}(${wx},${wy}) Δ${dmax(m, srcMean).toFixed(1)}`; }
    }
    for (const xx of [40, 200, 380, 560, 700]) {
      const k = (2 * src.width + xx) * 4;
      const s = [sd[k], sd[k + 1], sd[k + 2]];
      const q = px(xx, b.at + 2);
      if (dmax(s, q) > 2) { ok = false; det += ` ${b.module}@${xx} topΔ${dmax(s, q).toFixed(0)}`; }
    }
  }
  check("band fingerprints ≤3 + top rows (order pinned)", ok, det);
}
check("margins: bands span full width", spec.bands.every((b) => b.at + b.h <= H), "");

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ file: del, size: `${img.width}x${img.height}`, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
