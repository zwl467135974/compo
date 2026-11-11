#!/usr/bin/env node
// theme.mjs — T07 theme acceptance: declared-spec verification.
// usage: node theme.mjs <deliverable.png> <project-dir> <source-page.png>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const del = process.argv[2];
const proj = process.argv[3];
const srcPage = process.argv[4];
if (!del || !proj || !srcPage) { console.error("usage: theme.mjs <del> <proj> <source-page>"); process.exit(2); }
const spec = JSON.parse(readFileSync(join(proj, "theme-spec.json"), "utf8"));
const { W, H } = spec.canvas;

const img = await loadImage(readFileSync(del));
const cv = createCanvas(img.width, img.height);
const x = cv.getContext("2d");
x.drawImage(img, 0, 0);
const d = x.getImageData(0, 0, img.width, img.height).data;
const src = await loadImage(readFileSync(srcPage));
const scv = createCanvas(src.width, src.height);
const sx = scv.getContext("2d");
sx.drawImage(src, 0, 0);
const sd = sx.getImageData(0, 0, src.width, src.height).data;

const px = (xx, yy) => { const i = (yy * img.width + xx) * 4; return [d[i], d[i + 1], d[i + 2]]; };
const spx = (xx, yy) => { const i = (yy * src.width + xx) * 4; return [sd[i], sd[i + 1], sd[i + 2]]; };
const regionMeanFrom = (get, imgW, x0, y0, x1, y1) => {
  let r = 0, g = 0, b = 0, n = 0;
  for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { const p = get(xx, yy); r += p[0]; g += p[1]; b += p[2]; n++; }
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

check("dims 750×2134", img.width === W && img.height === H, `${img.width}×${img.height}`);

// 2+3. per swap: hit/residue measured over the swap's declared FLAT
// window (a patch of the from-surface) — whole-band windows count photos
// and content into the denominator (the first run's floor-prices read 0%
// because the red sneaker dominated its band window)
{
  let hitOk = true, resOk = true, det = "";
  for (const s of spec.swaps) {
    if (s.mode === "color") {
      // low-chroma surface swaps (warm field → cool field) are invisible to
      // hue bands — measure the window MEAN against the declared to-color
      let r = 0, g = 0, b = 0, n = 0;
      for (let yy = s.win[1]; yy < s.win[1] + s.win[3]; yy++) for (let xx = s.win[0]; xx < s.win[0] + s.win[2]; xx++) {
        const p = px(xx, yy);
        r += p[0]; g += p[1]; b += p[2]; n++;
      }
      const m = [r / n, g / n, b / n];
      if (dmax(m, s.to) > 8) { hitOk = false; det += ` ${s.name} meanΔ${dmax(m, s.to).toFixed(1)}`; }
      continue;
    }
    const toHue = hsvHue(s.to[0], s.to[1], s.to[2]);
    const fromHue = hsvHue(s.from[0], s.from[1], s.from[2]);
    const lo = (toHue - 25 + 360) % 360, hi = (toHue + 25) % 360;
    const flo = (fromHue - 25 + 360) % 360, fhi = (fromHue + 25) % 360;
    let toN = 0, fromN = 0, chroma = 0;
    for (let yy = s.win[1]; yy < s.win[1] + s.win[3]; yy++) for (let xx = s.win[0]; xx < s.win[0] + s.win[2]; xx++) {
      const p = px(xx, yy);
      const c = Math.max(p[0], p[1], p[2]) - Math.min(p[0], p[1], p[2]);
      if (c < 25) continue; // near-neutral px are neither family — the
      // DENOMINATOR is the chromatic count (the first runs divided by all
      // window px: a mostly-white window read a working swap as 36%)
      chroma++;
      const h = hsvHue(p[0], p[1], p[2]);
      if (inHue(h, lo, hi)) toN++;
      // residue counts SOLID px only (chroma > 60): the glyph's antialiased
      // ring is a red↔bg transition band, not a color population (the
      // standing T02/T05 lesson — measure the feature where it lives)
      if (inHue(h, flo, fhi) && c > 60) fromN++;
    }
    const toShare = toN / Math.max(chroma, 1), fromShare = fromN / Math.max(chroma, 1);
    if (toShare < 0.4) { hitOk = false; det += ` ${s.name} hit${(100 * toShare).toFixed(0)}%`; }
    if (fromShare > 0.05) { resOk = false; det += ` ${s.name} res${(100 * fromShare).toFixed(0)}%`; }
  }
  check("swap windows hit TO family ≥40% (chromatic denominator)", hitOk, det);
  check("color-mode windows mean == declared; no FROM residue ≤5%", resOk, det);
}
// 4. kept windows == source (≤3/channel)
{
  let ok = true, det = "";
  for (const k of spec.kept) {
    const m1 = regionMeanFrom(px, img.width, k.win[0], k.win[1], k.win[0] + k.win[2], k.win[1] + k.win[3]);
    const m2 = regionMeanFrom(spx, src.width, k.win[0], k.win[1], k.win[0] + k.win[2], k.win[1] + k.win[3]);
    if (dmax(m1, m2) > 3) { ok = false; det += ` ${k.name} Δ${dmax(m1, m2).toFixed(1)}`; }
  }
  check("kept windows untouched (≤3)", ok, det);
}
// 5. layout identical: geometry carriers — the white card/tile windows at
// their EXACT declared positions still match the source's whites (a band
// shift moves them); canvas dims checked above
{
  let ok = true, det = "";
  for (const [wx, wy] of [[25, 1240], [210, 1240], [395, 1240], [580, 1240], [80, 1624], [450, 1624], [80, 1873], [450, 1873]]) {
    const m1 = regionMeanFrom(px, img.width, wx, wy, wx + 40, wy + 14);
    const m2 = regionMeanFrom(spx, src.width, wx, wy, wx + 40, wy + 14);
    if (dmax(m1, m2) > 2) { ok = false; det += ` (${wx},${wy}) Δ${dmax(m1, m2).toFixed(1)}`; }
    if (dmax(m1, [255, 255, 255]) > 8) { ok = false; det += ` (${wx},${wy}) white${dmax(m1, [255, 255, 255]).toFixed(0)}`; }
  }
  check("geometry carriers: whites at declared positions (≤2)", ok, det);
}

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ file: del, size: `${img.width}x${img.height}`, theme: spec.theme, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
