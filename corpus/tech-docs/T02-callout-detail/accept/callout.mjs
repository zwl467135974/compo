#!/usr/bin/env node
// callout.mjs — T02 acceptance: the annotated detail judged as bands.
// usage: node callout.mjs <project-dir>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) { console.error("usage: callout.mjs <project-dir>"); process.exit(2); }
const SPEC = JSON.parse(readFileSync(join(dir, "callout-spec.json"), "utf8"));
const CROP = SPEC.hero.crop;
const luma = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];

const del = await loadImage(readFileSync(join(dir, "deliverable.jpg")));
const hero = await loadImage(readFileSync(join(dir, "images", "hero-full.jpg")));
const grab = async (img) => { const c = createCanvas(img.width, img.height); const x = c.getContext("2d"); x.drawImage(img, 0, 0); return { d: x.getImageData(0, 0, img.width, img.height).data, w: img.width }; };
const D = await grab(del), H = await grab(hero);
const get = (xx, yy) => { const i = (yy * D.w + xx) * 4; return [D.d[i], D.d[i + 1], D.d[i + 2]]; };

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });
check(`dims 900×900`, del.width === 900 && del.height === 900, `${del.width}×${del.height}`);

// 2. base fingerprint — the detail vs the hero's mapped crop (mean Δ≤10)
{
  let sum = 0, n = 0;
  for (let yy = CROP.y + 100; yy < CROP.y + CROP.h - 100; yy += 4) for (let xx = CROP.x + 100; xx < CROP.x + CROP.w - 100; xx += 4) {
    const p = get(xx - CROP.x, yy - CROP.y); const ri = (yy * H.w + xx) * 4;
    if (ri < 0) continue;
    sum += Math.max(Math.abs(p[0] - H.d[ri]), Math.abs(p[1] - H.d[ri + 1]), Math.abs(p[2] - H.d[ri + 2])); n++;
  }
  const mean = sum / n;
  check(`base fingerprint (mean Δ≤10)`, mean <= 10, `mean Δ${mean.toFixed(1)}`);
}

// 3-5. per callout: chip + leader + caption
for (const [i, c] of SPEC.callouts.entries()) {
  const cb = c.chip.box;
  // the chip: green share + white numeral ink
  let n = 0, green = 0, white = 0;
  for (let yy = cb[1]; yy < cb[1] + cb[3]; yy++) for (let xx = cb[0]; xx < cb[0] + cb[2]; xx++) {
    const p = get(xx, yy); n++;
    if (Math.abs(p[0] - c.chip.color[0]) <= 45 && Math.abs(p[1] - c.chip.color[1]) <= 45 && Math.abs(p[2] - c.chip.color[2]) <= 45) green++;
    if (p[0] > 225 && p[1] > 225 && p[2] > 225) white++;
  }
  check(`chip ${i + 1} green ≥${c.chip.shareMin * 100}%`, green / n >= c.chip.shareMin, `${((100 * green) / n).toFixed(1)}%`);
  check(`chip ${i + 1} numeral ≥${c.chip.numeralInkMin * 100}%`, white / n >= c.chip.numeralInkMin, `${((100 * white) / n).toFixed(1)}%`);

  // the leader line — dark ink along the declared path (sampled every 4px)
  const from = c.line.from, to = c.feature;
  const steps = Math.max(8, Math.round(Math.hypot(to[0] - from[0], to[1] - from[1]) / 4));
  let ln = 0, dark = 0;
  for (let k = 0; k <= steps; k++) {
    const t = k / steps;
    const xx = Math.round(from[0] + (to[0] - from[0]) * t), yy = Math.round(from[1] + (to[1] - from[1]) * t);
    ln++;
    if (luma(get(xx, yy)) <= 120) dark++;
  }
  check(`leader ${i + 1} ink ≥${c.line.inkMin * 100}%`, dark / ln >= c.line.inkMin, `${((100 * dark) / ln).toFixed(0)}%`);
  void ln;

  // caption ink — the gray EN+CN text layers
  const [wx, wy, ww, wh] = c.capWindow;
  let cn = 0, cin = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const l = luma(get(xx, yy)); cn++;
    if (l <= 200) cin++;
  }
  check(`caption ${i + 1} ink ≥${c.grayMin * 100}%`, cin / cn >= c.grayMin, `${((100 * cin) / cn).toFixed(1)}%`);
}

// 6. the features unobstructed — the windows around the feature points
// read watch (not chip-green)
for (const [i, c] of SPEC.callouts.entries()) {
  const [fx, fy] = c.feature;
  let n = 0, green = 0;
  for (let yy = fy - 30; yy <= fy + 30; yy += 2) for (let xx = fx - 30; xx <= fx + 30; xx += 2) {
    const p = get(xx, yy); n++;
    if (Math.abs(p[0] - 42) <= 45 && Math.abs(p[1] - 110) <= 45 && Math.abs(p[2] - 86) <= 45) green++;
  }
  check(`feature ${i + 1} unobstructed (chip-green ≤30%)`, green / n <= 0.3, `${((100 * green) / n).toFixed(0)}%`);
}

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ dir, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
