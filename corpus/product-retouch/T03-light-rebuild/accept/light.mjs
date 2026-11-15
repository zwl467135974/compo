#!/usr/bin/env node
// light.mjs — T03 acceptance: the synthesized light judged as bands.
// usage: node light.mjs <project-dir>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) { console.error("usage: light.mjs <project-dir>"); process.exit(2); }
const SPEC = JSON.parse(readFileSync(join(dir, "light-spec.json"), "utf8"));
const SH = SPEC.shadow, RF = SPEC.reflection, W = SPEC.watch;

const del = await loadImage(readFileSync(join(dir, "deliverable.jpg")));
const raw = await loadImage(readFileSync(join(dir, "images", SPEC.raw.file)));
const grab = async (img) => { const c = createCanvas(img.width, img.height); const x = c.getContext("2d"); x.drawImage(img, 0, 0); return { d: x.getImageData(0, 0, img.width, img.height).data, w: img.width }; };
const D = await grab(del), R = await grab(raw);
const get = (D, xx, yy) => { const i = (yy * D.w + xx) * 4; return [D.d[i], D.d[i + 1], D.d[i + 2]]; };
const luma = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });
const fieldL = luma(SPEC.field);
check(`dims 1290×1290`, del.width === 1290 && del.height === 1290, `${del.width}×${del.height}`);

// 2. field
[[60, 60], [1230, 60], [60, 1230]].forEach(([px, py], i) => {
  const p = get(D, px, py);
  const ok = Math.abs(p[0] - SPEC.field[0]) <= 8 && Math.abs(p[1] - SPEC.field[1]) <= 8 && Math.abs(p[2] - SPEC.field[2]) <= 8;
  check(`field probe ${i}`, ok, `got [${p.map(Math.round).join(",")}]`);
});

// 3. watch fingerprints ×2 (dial + bracelet) — mean Δ≤10
const S = W.scale, OY = W.pos[1];
for (const [name, win] of [["dial", [620, 560, 180, 160]], ["bracelet", [330, 430, 160, 120]]]) {
  const [wx, wy, ww, wh] = win;
  let sum = 0, n = 0;
  const rc = createCanvas(ww, wh); const rx = rc.getContext("2d");
  rx.drawImage(raw, Math.round((wx - W.pos[0]) / S), Math.round((wy - W.pos[1]) / S), Math.round(ww / S), Math.round(wh / S), 0, 0, ww, wh);
  const rd = rx.getImageData(0, 0, ww, wh).data;
  for (let yy = 0; yy < wh; yy += 3) for (let xx = 0; xx < ww; xx += 3) {
    const p = get(D, wx + xx, wy + yy); const ri = (yy * ww + xx) * 4;
    sum += Math.max(Math.abs(p[0] - rd[ri]), Math.abs(p[1] - rd[ri + 1]), Math.abs(p[2] - rd[ri + 2])); n++;
  }
  check(`fingerprint ${name} (mean Δ≤10)`, sum / n <= 10, `mean Δ${(sum / n).toFixed(1)}`);
}

// 4. contact shadow present — the ellipse zone dips below the field
{
  const [zx, zy, zw, zh] = SH.window;
  let acc = 0, n = 0;
  for (let yy = zy; yy < zy + zh; yy += 2) for (let xx = zx; xx < zx + zw; xx += 2) { acc += luma(get(D, xx, yy)); n++; }
  const mean = acc / n;
  check(`contact shadow ≤ field−${SH.dipMin}`, mean <= fieldL - SH.dipMin, `mean ${mean.toFixed(1)} vs field ${fieldL}`);
}

// 5. shadow softness — a horizontal scanline across the ellipse: no hard step
{
  const scanY = SH.cy + 20;
  let maxStep = 0, prev = null;
  for (let xx = SH.cx - SH.rx + 10; xx <= SH.cx + SH.rx - 10; xx += 4) {
    const l = luma(get(D, xx, scanY));
    if (prev !== null) maxStep = Math.max(maxStep, Math.abs(l - prev));
    prev = l;
  }
  check(`shadow softness (step ≤${SH.maxStep})`, maxStep <= SH.maxStep, `max step ${maxStep.toFixed(1)}`);
}

// 6-7. reflection present + fade
{
  const [wx, wy, ww, wh] = RF.fadeWindow;
  let accU = 0, nU = 0, accL = 0, nL = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const l = luma(get(D, xx, yy));
    if (yy < wy + wh / 2) { accU += l; nU++; } else { accL += l; nL++; }
  }
  const upper = accU / nU, lower = accL / nL;
  const zoneMean = (upper + lower) / 2;
  check(`reflection present (${(fieldL - 40).toFixed(0)}..${(fieldL - 6).toFixed(0)})`, zoneMean >= fieldL - 40 && zoneMean <= fieldL - 6, `mean ${zoneMean.toFixed(1)}`);
  check(`reflection fade (lower ≥ upper+${RF.fadeMin})`, lower - upper >= RF.fadeMin, `lower ${lower.toFixed(1)} - upper ${upper.toFixed(1)} = ${(lower - upper).toFixed(1)}`);
}

// 8. crown extent
{
  const [px, py] = SPEC.crownProbe;
  const X = Math.round(px * W.scale), Y = Math.round(py * W.scale + W.pos[1]);
  const l = luma(get(D, X, Y));
  // on a LIGHT field the metal reads DARKER than the field — the clause is
  // "distinctly not field-colored" (the T02 dark-field version inverted)
  check(`crown reads metal (not field)`, Math.abs(l - fieldL) >= 15, `luma ${l.toFixed(0)} vs field ${fieldL.toFixed(0)}`);
}

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ dir, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
