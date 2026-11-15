#!/usr/bin/env node
// spread.mjs — T03 acceptance: the brochure spread judged as print
// geometry — the crossing band (continuous across the gutter,
// fingerprinted through the declared invert + source band), the
// gutter inset, the CJK type field's ink, the folios, and the
// declared 25px baseline grid.
// usage: node spread.mjs <project-dir>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) { console.error("usage: spread.mjs <project-dir>"); process.exit(2); }
const SPEC = JSON.parse(readFileSync(join(dir, "spread-spec.json"), "utf8"));
const { band, gutter, type, grid } = SPEC;

const del = await loadImage(readFileSync(join(dir, "deliverable.jpg")));
const cv = createCanvas(del.width, del.height);
const x = cv.getContext("2d");
x.drawImage(del, 0, 0);
const d = x.getImageData(0, 0, del.width, del.height).data;
const get = (xx, yy) => { const i = (yy * del.width + xx) * 4; return [d[i], d[i + 1], d[i + 2]]; };
const luma = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });
check(`dims ${del.width}×${del.height}`, del.width === SPEC.canvas.W && del.height === SPEC.canvas.H, `${del.width}×${del.height}`);

// 2. the crossing band — non-white ≥95% along full-width sample rows
for (const [i, yy] of [200, 400, 580].entries()) {
  let n = 0, ink = 0;
  for (let xx = 4; xx < del.width - 4; xx += 3) {
    n++;
    if (luma(get(xx, yy)) < 230) ink++;
  }
  check(`band row ${i + 1} crosses (non-white ≥95%)`, ink / n >= 0.95, `${((100 * ink) / n).toFixed(1)}%`);
}

// 3. band fingerprints — two windows vs the source band mapped through
// the declared invert, box-averaged (the transform's resampling modeled)
{
  const img = await loadImage(readFileSync(join(dir, "images", band.file)));
  const rc = createCanvas(img.width, img.height); const rx = rc.getContext("2d");
  rx.drawImage(img, 0, 0);
  const rd = rx.getImageData(0, 0, img.width, img.height).data;
  const sxr = band.src[2] / band.t.w, syr = band.src[3] / band.t.h;
  for (const [i, w] of band.windows.entries()) {
    const [wx, wy, ww, wh] = w;
    let sum = 0, n = 0;
    for (let yy = 0; yy < wh; yy += 3) for (let xx = 0; xx < ww; xx += 3) {
      const cx = band.src[0] + (wx + xx - band.t.x) * sxr;
      const cy = band.src[1] + (wy + yy - band.t.y) * syr;
      const bx0 = Math.max(0, Math.round(cx - sxr / 2)), by0 = Math.max(0, Math.round(cy - syr / 2));
      const bx1 = Math.min(img.width, Math.round(cx + sxr / 2)), by1 = Math.min(img.height, Math.round(cy + syr / 2));
      let r = 0, g = 0, b = 0, m = 0;
      for (let by = by0; by < by1; by += 2) for (let bx = bx0; bx < bx1; bx += 2) {
        const ri = (by * img.width + bx) * 4; r += rd[ri]; g += rd[ri + 1]; b += rd[ri + 2]; m++;
      }
      r /= m; g /= m; b /= m;
      const expected = 255 - luma([r, g, b]);
      sum += Math.abs(expected - luma(get(wx + xx, wy + yy))); n++;
    }
    const mean = sum / n;
    check(`band fingerprint ${i + 1} (|Δluma|≤12)`, mean <= 12, `mean ${mean.toFixed(1)}`);
  }
}

// 4. gutter inset — every text box on the left ends ≤ gutter−inset,
// every box on the right starts ≥ gutter+inset (geometry)
{
  const bad = [];
  const leftBoxes = [type.heading, type.sub, ...type.leftParas];
  for (const b of leftBoxes) {
    const wEst = b.window ? b.window[2] : 500;
    if (b.x + wEst > gutter.x - gutter.inset) bad.push("left:" + (b.text ?? "").slice(0, 6));
  }
  for (const c of type.rightCols) {
    if (c.x < gutter.x + gutter.inset) bad.push("right:" + c.text.slice(0, 6));
  }
  check(`gutter inset ${gutter.inset}px`, bad.length === 0, bad.length ? bad.join(",") : "respected");
}

// 5. heading ink
{
  const [wx, wy, ww, wh] = type.heading.window;
  let n = 0, ink = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const p = get(xx, yy); n++;
    if (p[0] < 120 && p[1] < 120 && p[2] < 130) ink++;
  }
  check(`heading ink ≥5%`, ink / n >= 0.05, `${((100 * ink) / n).toFixed(1)}%`);
}

// 6. body columns ink ≥3%
for (const [arr, label] of [[type.leftParas, "left"], [type.rightCols, "right"]]) {
  for (const [j, c] of arr.entries()) {
    const [wx, wy, ww, wh] = c.window;
    let n = 0, ink = 0;
    for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
      const l = luma(get(xx, yy)); n++;
      if (l <= 190) ink++;
    }
    check(`${label} col ${j + 1} ink ≥3%`, ink / n >= 0.03, `${((100 * ink) / n).toFixed(1)}%`);
  }
}

// 7. folios ink ≥2%
for (const [i, f] of type.folios.entries()) {
  const [wx, wy, ww, wh] = f.window;
  let n = 0, ink = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const p = get(xx, yy); n++;
    if (p[0] < 130 && p[1] < 130 && p[2] < 135) ink++;
  }
  check(`folio ${i + 1} ink ≥2%`, ink / n >= 0.02, `${((100 * ink) / n).toFixed(1)}%`);
}

// 8. baseline grid — every declared text y sits on the grid
{
  const off = [];
  const allY = [type.heading.y, type.sub.y, ...type.leftParas.map(p => p.y), ...type.rightCols.map(c => c.y)];
  for (const y of allY) if ((y - grid.origin) % grid.pitch !== 0) off.push(y);
  check(`baseline grid (pitch ${grid.pitch}, origin ${grid.origin})`, off.length === 0, off.length ? "off: " + off.join(",") : `${allY.length} blocks on grid`);
}

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ dir, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
