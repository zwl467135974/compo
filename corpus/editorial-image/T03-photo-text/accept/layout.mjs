#!/usr/bin/env node
// layout.mjs — T03 acceptance: the 图文版式 judged as bands.
// usage: node layout.mjs <project-dir>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) { console.error("usage: layout.mjs <project-dir>"); process.exit(2); }
const SPEC = JSON.parse(readFileSync(join(dir, "layout-spec.json"), "utf8"));
const HL = SPEC.headline, C = SPEC.credit;

const del = await loadImage(readFileSync(join(dir, "deliverable.jpg")));
const cv = createCanvas(del.width, del.height);
const x = cv.getContext("2d");
x.drawImage(del, 0, 0);
const d = x.getImageData(0, 0, del.width, del.height).data;
const get = (xx, yy) => { const i = (yy * del.width + xx) * 4; return [d[i], d[i + 1], d[i + 2]]; };
const luma = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];
const raw = await loadImage(readFileSync(join(dir, "images", SPEC.photo.file)));
const rc = createCanvas(raw.width, raw.height); const rx = rc.getContext("2d");
rx.drawImage(raw, 0, 0);
const rd = rx.getImageData(0, 0, raw.width, raw.height).data;

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });
check(`dims 1200×800`, del.width === 1200 && del.height === 800, `${del.width}×${del.height}`);

// 2. photo fingerprint — the photoband's window vs the normalized skyline mapped
{
  const f = SPEC.fit;
  const [wx, wy, ww, wh] = [200, 150, 500, 300];
  let sum = 0, n = 0;
  for (let yy = 0; yy < wh; yy += 3) for (let xx = 0; xx < ww; xx += 3) {
    // the band shows source rows y0..y0+BAND/scale at `scale`: source = y0 + page/scale
    const sx = Math.round(f.x0 + (wx + xx) / f.scale), sy = Math.round(f.y0 + (wy + yy) / f.scale);
    const p = get(wx + xx, wy + yy); const ri = (sy * raw.width + sx) * 4;
    sum += Math.max(Math.abs(p[0] - rd[ri]), Math.abs(p[1] - rd[ri + 1]), Math.abs(p[2] - rd[ri + 2])); n++;
  }
  check(`photo fingerprint (mean Δ≤10)`, sum / n <= 10, `mean Δ${(sum / n).toFixed(1)}`);
}

// 3. headline ink
{
  const [wx, wy, ww, wh] = HL.window;
  let n = 0, ink = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const p = get(xx, yy); n++;
    if (p[0] < 120 && p[1] < 120 && p[2] < 130) ink++;
  }
  check(`headline ink ≥${HL.inkMin * 100}%`, ink / n >= HL.inkMin, `${((100 * ink) / n).toFixed(1)}%`);
}

// 4. body lines ×2
for (const [i, b] of SPEC.body.entries()) {
  const [wx, wy, ww, wh] = b.window;
  let n = 0, ink = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const l = luma(get(xx, yy)); n++;
    if (l <= 190) ink++;
  }
  check(`body ${i + 1} ink ≥${b.grayMin * 100}%`, ink / n >= b.grayMin, `${((100 * ink) / n).toFixed(1)}%`);
}

// 5. credit ink
{
  const [wx, wy, ww, wh] = C.window;
  let n = 0, ink = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const p = get(xx, yy); n++;
    if (p[0] > 140 && p[1] > 140 && p[2] > 145 && luma(p) < 225) ink++;
  }
  check(`credit ink ≥${C.inkMin * 100}%`, ink / n >= C.inkMin, `${((100 * ink) / n).toFixed(1)}%`);
}

// 6. safe zone — geometry
{
  const mz = SPEC.safeZone;
  const bad = HL.x < mz || HL.y < mz || HL.x + 520 > 1200 - mz || SPEC.body[0].x < mz;
  check(`safe zone ${mz}px`, !bad, bad ? "crosses" : "inside");
}

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ dir, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
