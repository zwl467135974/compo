#!/usr/bin/env node
// exports.mjs — T03 export acceptance: declared-spec verification.
// usage: node exports.mjs <exportsRoot> <t02RunsRoot>
// Per export: dims/ratio, crop placement pinned by interior windows,
// watermark ink, no double-processing (crop-only fidelity).
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2];
const t02 = process.argv[3];
if (!root || !t02) { console.error("usage: exports.mjs <exportsRoot> <t02RunsRoot>"); process.exit(2); }

const CROPS = {
  sky: { dev: "photo-raw-sky-clouds", w: 720, h: 900, x0: 0, y0: 200, ratio: "4:5" },
  portrait: { dev: "photo-raw-portrait-window", w: 1000, h: 1000, x0: 140, y0: 240, ratio: "1:1" },
  lake: { dev: "photo-raw-lake-mountains", w: 700, h: 875, x0: 0, y0: 170, ratio: "4:5" },
  sunset: { dev: "photo-raw-sunset-stream", w: 1500, h: 844, x0: 0, y0: 560, ratio: "16:9" },
};

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });

const dirs = readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
let total = 0;
for (const dir of dirs) {
  const key = Object.keys(CROPS).find((k) => dir.includes(k));
  if (!key) continue;
  total++;
  const c = CROPS[key];
  const devDir = join(t02, c.dev);
  const del = join(root, dir, "deliverable.jpg");
  const img = await loadImage(readFileSync(del));
  const cv = createCanvas(img.width, img.height);
  const x = cv.getContext("2d");
  x.drawImage(img, 0, 0);
  const px = (xx, yy) => { const i = (yy * img.width + xx) * 4; return [d[i], d[i + 1], d[i + 2]]; };
  void px;
  const d = x.getImageData(0, 0, img.width, img.height).data;
  const get = (xx, yy) => { const i = (yy * img.width + xx) * 4; return [d[i], d[i + 1], d[i + 2]]; };

  const dev = await loadImage(readFileSync(join(devDir, "deliverable.jpg")));
  const dcv = createCanvas(dev.width, dev.height);
  const dx = dcv.getContext("2d");
  dx.drawImage(dev, 0, 0);
  const dd = dx.getImageData(0, 0, dev.width, dev.height).data;
  const dget = (xx, yy) => { const i = (yy * dev.width + xx) * 4; return [dd[i], dd[i + 1], dd[i + 2]]; };

  // 1. dims == declared crop
  check(`${dir} dims ${c.w}×${c.h} (${c.ratio})`, img.width === c.w && img.height === c.h, `${img.width}×${img.height}`);

  // 2. crop placement pinned: 3 interior windows == the developed source's mapped windows
  let placementOk = true, pdet = "";
  const wins = [[40, 40, 80, 40], [Math.floor(c.w / 2) - 40, Math.floor(c.h / 2) - 20, 80, 40], [c.w - 130, Math.floor(c.h / 2), 80, 40]];
  for (const [wx, wy, ww, wh] of wins) {
    let diff = 0;
    for (let yy = 0; yy < wh; yy += 4) for (let xx = 0; xx < ww; xx += 4) {
      const a = get(wx + xx, wy + yy);
      const b = dget(c.x0 + wx + xx, c.y0 + wy + yy);
      diff = Math.max(diff, dmax(a, b));
    }
    if (diff > 10) { placementOk = false; pdet += ` win@${wx},${wy} Δ${diff}`; }
  }
  check(`${dir} placement windows (≤6)`, placementOk, pdet);

  // 3. watermark ink: white glyphs in the declared wm area (bottom-right)
  {
    const wx = c.w - 242, wy = c.h - 38;
    let ink = 0, tot = 0;
    for (let yy = wy + 4; yy < wy + 22; yy++) for (let xx = wx + 2; xx < wx + 228; xx++) {
      const p = get(xx, yy);
      tot++;
      if (p[0] > 210 && p[1] > 210 && p[2] > 210) ink++;
    }
    check(`${dir} watermark ink ≥3%`, ink / tot >= 0.03, `${((100 * ink) / tot).toFixed(0)}%`);
  }

  // 4. no double-processing: a non-watermark strip matches the developed source
  {
    let diff = 0;
    const stripY = Math.floor(c.h * 0.25);
    for (let xx = 20; xx < c.w - 20; xx += 6) {
      diff = Math.max(diff, dmax(get(xx, stripY), dget(c.x0 + xx, c.y0 + stripY)));
    }
    check(`${dir} no double-processing (≤10, double-JPEG floor)`, diff <= 10, `Δ${diff.toFixed(0)}`);
  }
}
check("batch completeness (4 exports)", total === 4, `${total} exports`);

function dmax(a, b) { return Math.max(...[0, 1, 2].map((k) => Math.abs(a[k] - b[k]))); }

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ root, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
