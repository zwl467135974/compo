#!/usr/bin/env node
// entourage.mjs v3 — T02 acceptance: the foliage-framing device judged as
// bands. usage: node entourage.mjs <project-dir> <t01Deliverable>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2], t01 = process.argv[3];
if (!dir || !t01) { console.error("usage: entourage.mjs <project-dir> <t01Deliverable>"); process.exit(2); }
const SPEC = JSON.parse(readFileSync(join(dir, "entourage-spec.json"), "utf8"));
const luma = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];

const del = await loadImage(readFileSync(join(dir, "deliverable.jpg")));
const grab = async (img) => { const c = createCanvas(img.width, img.height); const x = c.getContext("2d"); x.drawImage(img, 0, 0); return { d: x.getImageData(0, 0, img.width, img.height).data, w: img.width }; };
const D = await grab(del);
const T01 = await grab(await loadImage(readFileSync(t01)));
const get = (xx, yy) => { const i = (yy * D.w + xx) * 4; return [D.d[i], D.d[i + 1], D.d[i + 2]]; };

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });
check(`dims ${SPEC.canvas.W}×${SPEC.canvas.H}`, del.width === SPEC.canvas.W && del.height === SPEC.canvas.H, `${del.width}×${del.height}`);

// 2. the SILHOUETTE framing — the corner's dark-foliage mass (the
// material's rain-wet dark mood defines the device: the leaves frame the
// bright scene as a dark silhouette, the standard vignette-by-foliage)
{
  const [wx, wy, ww, wh] = SPEC.cornerWindow;
  let n = 0, dark = 0;
  for (let yy = wy; yy < wy + wh; yy += 2) for (let xx = wx; xx < wx + ww; xx += 2) {
    if (luma(get(xx, yy)) <= 120) dark++; n++;
  }
  check(`silhouette mass ≥${SPEC.darkFoliageMin * 100}%`, dark / n >= SPEC.darkFoliageMin, `${((100 * dark) / n).toFixed(1)}%`);
}

// 3. fade — the green share decays across the three bands (no hard boundary)
{
  const means = [];
  for (const [bx, by, bw, bh] of SPEC.fadeBands) {
    let n = 0, dark = 0;
    for (let yy = by; yy < by + bh; yy += 2) for (let xx = bx; xx < bx + bw; xx += 2) {
      if (luma(get(xx, yy)) <= 120) dark++; n++;
    }
    means.push(dark / n);
  }
  const declining = means[0] > means[1] && means[1] > means[2];
  check(`fade declines (corner > mid > inner)`, declining && means[0] - means[2] >= SPEC.fadeDeclineMin / 100, `${means.map((m) => (m * 100).toFixed(0) + "%").join(" → ")}`);
}

// 4. scene center untouched — vs the T01 deliverable
{
  const [wx, wy, ww, wh] = SPEC.centerWindow;
  let sum = 0, n = 0;
  for (let yy = wy; yy < wy + wh; yy += 2) for (let xx = wx; xx < wx + ww; xx += 2) {
    const p = get(xx, yy); const q = (() => { const i = (yy * T01.w + xx) * 4; return [T01.d[i], T01.d[i + 1], T01.d[i + 2]]; })();
    sum += Math.max(Math.abs(p[0] - q[0]), Math.abs(p[1] - q[1]), Math.abs(p[2] - q[2])); n++;
  }
  check(`scene center untouched (mean Δ≤6)`, sum / n <= 6, `mean Δ${(sum / n).toFixed(1)}`);
}

// 5. T01 atmosphere held — the facade warmth + the volumetric shaft
{
  const facade = [420, 780, 260, 180], shaft = [520, 240, 380, 240];
  let warmNow = 0, wn = 0;
  for (let yy = facade[1]; yy < facade[1] + facade[3]; yy += 2) for (let xx = facade[0]; xx < facade[0] + facade[2]; xx += 2) {
    const p = get(xx, yy); wn++; warmNow += p[0] - p[2];
  }
  let shNow = 0, sn = 0;
  for (let yy = shaft[1]; yy < shaft[1] + shaft[3]; yy += 2) for (let xx = shaft[0]; xx < shaft[0] + shaft[2]; xx += 2) {
    const p = get(xx, yy); sn++; shNow += luma(p);
  }
  check(`atmosphere held (facade warm ≥10, shaft lit)`, warmNow / wn >= 10 && shNow / sn >= 40, `facade R-B ${(warmNow / wn).toFixed(0)}, shaft luma ${(shNow / sn).toFixed(0)}`);
}

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ dir, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
