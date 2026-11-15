#!/usr/bin/env node
// plate.mjs — T01 acceptance: the step plate judged as bands.
// usage: node plate.mjs <project-dir>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) { console.error("usage: plate.mjs <project-dir>"); process.exit(2); }
const SPEC = JSON.parse(readFileSync(join(dir, "plate-spec.json"), "utf8"));
const luma = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];

const del = await loadImage(readFileSync(join(dir, "deliverable.jpg")));
const cv = createCanvas(del.width, del.height);
const x = cv.getContext("2d");
x.drawImage(del, 0, 0);
const d = x.getImageData(0, 0, del.width, del.height).data;
const get = (xx, yy) => { const i = (yy * del.width + xx) * 4; return [d[i], d[i + 1], d[i + 2]]; };

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });
check(`dims 3000×1600`, del.width === 3000 && del.height === 1600, `${del.width}×${del.height}`);

// header: title + subtitle ink
{
  const [wx, wy, ww, wh] = SPEC.header.title.window;
  let n = 0, ink = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const p = get(xx, yy); n++;
    if (p[0] < 120 && p[1] < 120 && p[2] < 130) ink++;
  }
  check(`header title ink ≥${SPEC.header.title.inkMin * 100}%`, ink / n >= SPEC.header.title.inkMin, `${((100 * ink) / n).toFixed(1)}%`);
}
{
  const [wx, wy, ww, wh] = SPEC.header.sub.window;
  let n = 0, ink = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const p = get(xx, yy); n++;
    if (p[0] < 190 && p[1] < 190 && p[2] < 200) ink++;
  }
  check(`header sub ink ≥${SPEC.header.sub.inkMin * 100}%`, ink / n >= SPEC.header.sub.inkMin, `${((100 * ink) / n).toFixed(1)}%`);
}

// per panel: badge chips (green share + white numeral) + name ink
const panelSrcs = SPEC.stages.map((s, i) => ({ f: join(dir, "images", `panel${i + 1}.png`), i }));
for (let i = 0; i < 3; i++) {
  const box = SPEC.panels[i].box;
  // badge windows (declared per badge)
  const bw = SPEC.badge.windows[i];
  let n = 0, green = 0, white = 0;
  for (let yy = bw[1]; yy < bw[1] + bw[3]; yy++) for (let xx = bw[0]; xx < bw[0] + bw[2]; xx++) {
    const p = get(xx, yy); n++;
    if (Math.abs(p[0] - SPEC.badge.color[0]) <= 45 && Math.abs(p[1] - SPEC.badge.color[1]) <= 45 && Math.abs(p[2] - SPEC.badge.color[2]) <= 45) green++;
    if (p[0] > 225 && p[1] > 225 && p[2] > 225) white++;
  }
  check(`badge ${i + 1} green ≥${SPEC.badge.shareMin * 100}%`, green / n >= SPEC.badge.shareMin, `${((100 * green) / n).toFixed(1)}%`);
  check(`badge ${i + 1} numeral ≥${SPEC.badge.numeralInkMin * 100}% (digit-ink varies)`, white / n >= SPEC.badge.numeralInkMin, `${((100 * white) / n).toFixed(1)}%`);

  // name ink (dark)
  const nm = SPEC.names[i];
  {
    const [wx, wy, ww, wh] = nm.window;
    let n2 = 0, ink = 0;
    for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
      const p = get(xx, yy); n2++;
      if (p[0] < 120 && p[1] < 120 && p[2] < 130) ink++;
    }
    check(`name ${i + 1} ink ≥${nm.darkMin * 100}%`, ink / n2 >= nm.darkMin, `${((100 * ink) / n2).toFixed(1)}%`);
  }
}

// captions — gray ink per caption zone
for (const [i, c] of SPEC.captions.entries()) {
  const [wx, wy, ww, wh] = c.window;
  let n = 0, ink = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const p = get(xx, yy); n++;
    if (luma(p) <= 190) ink++;
  }
  check(`caption ${i + 1} ink ≥${c.grayMin * 100}%`, ink / n >= c.grayMin, `${((100 * ink) / n).toFixed(1)}%`);
}

// panel fingerprints — the panels carry their stage images
for (let i = 0; i < 3; i++) {
  const srcImg = await loadImage(readFileSync(join(dir, "images", `stage${i + 1}.png`)));
  const box = SPEC.panels[i].box;
  const sc = Math.max(box[2] / srcImg.width, box[3] / srcImg.height);
  const rc = createCanvas(box[2], box[3]); const rx = rc.getContext("2d");
  rx.drawImage(srcImg, (box[2] - srcImg.width * sc) / 2, (box[3] - srcImg.height * sc) / 2, srcImg.width * sc, srcImg.height * sc);
  const rd = rx.getImageData(0, 0, box[2], box[3]).data;
  let sum = 0, n = 0;
  for (let yy = 40; yy < box[3] - 40; yy += 4) for (let xx = 60; xx < box[2] - 60; xx += 4) {
    const p = get(box[0] + xx, box[1] + yy); const ri = (yy * box[2] + xx) * 4;
    sum += Math.max(Math.abs(p[0] - rd[ri]), Math.abs(p[1] - rd[ri + 1]), Math.abs(p[2] - rd[ri + 2])); n++;
  }
  const mean = sum / n;
  check(`panel ${i + 1} fingerprint (mean Δ≤10)`, mean <= 10, `mean Δ${mean.toFixed(1)}`);
}

// safe zone — geometry
{
  const mz = SPEC.safeZone;
  const rects = SPEC.panels.map((p, i) => [`panel${i + 1}`, p.box[0], p.box[1], p.box[2], p.box[3]]);
  let bad = "";
  for (const [name, rx2, ry, rw, rh] of rects) {
    if (rx2 < mz || ry < mz || rx2 + rw > 3000 - mz || ry + rh > 1600 - mz) bad += ` ${name}`;
  }
  check(`safe zone ${mz}px (panels inside)`, bad === "", bad || "inside");
}

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ dir, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
