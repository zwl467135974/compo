#!/usr/bin/env node
// shot.mjs — T01 acceptance: declared-spec verification of the store
// composite. usage: node shot.mjs <project-dir>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) { console.error("usage: shot.mjs <project-dir>"); process.exit(2); }
const SPEC = JSON.parse(readFileSync(join(dir, "shot-spec.json"), "utf8"));
const G = SPEC.gradient, C = SPEC.caption, SUB = SPEC.subtitle, CARD = SPEC.card;

const del = await loadImage(readFileSync(join(dir, "deliverable.jpg")));
const cv = createCanvas(del.width, del.height);
const x = cv.getContext("2d");
x.drawImage(del, 0, 0);
const d = x.getImageData(0, 0, del.width, del.height).data;
const get = (xx, yy) => { const i = (yy * del.width + xx) * 4; return [d[i], d[i + 1], d[i + 2]]; };
const luma = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });

// 1. dims
check(`dims 1290×2796`, del.width === 1290 && del.height === 2796, `${del.width}×${del.height}`);

// 2. brand gradient probes
{
  const wants = [G.top, G.bottom, G.mid];
  G.probes.forEach(([px, py], i) => {
    const p = get(px, py), want = wants[i]; // probe zones avoid the card (left margin / top / bottom)
    const ok = Math.abs(p[0] - want[0]) <= G.tol && Math.abs(p[1] - want[1]) <= G.tol && Math.abs(p[2] - want[2]) <= G.tol;
    check(`gradient probe ${i} ≈ [${want.join(",")}]`, ok, `got [${p.map(Math.round).join(",")}]`);
  });
}

// 3-4. caption + subtitle ink
const inkAt = ([wx, wy, ww, wh], test) => {
  let n = 0, ink = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const p = get(xx, yy); n++;
    if (test(p)) ink++;
  }
  return ink / n;
};
check(`caption ink ≥${C.inkMin * 100}%`, inkAt(C.window, (p) => p[0] > 220 && p[1] > 220 && p[2] > 220) >= C.inkMin, `${(inkAt(C.window, (p) => p[0] > 220 && p[1] > 220 && p[2] > 220) * 100).toFixed(1)}%`);
check(`subtitle ink ≥${SUB.inkMin * 100}%`, inkAt(SUB.window, (p) => p[0] > 195 && p[1] > 205 && p[2] > 210) >= SUB.inkMin, `${(inkAt(SUB.window, (p) => p[0] > 195 && p[1] > 205 && p[2] > 210) * 100).toFixed(1)}%`);

// 5-6. card fingerprint + corner rounding
{
  const raw = await loadImage(readFileSync(join(dir, "images", SPEC.raw.file)));
  const b = CARD.box;
  const interior = [200, 1000, 220, 140]; // card-local
  let diff = 0;
  const rc = createCanvas(interior[2], interior[3]); const rx = rc.getContext("2d");
  rx.drawImage(raw, (interior[0]) / CARD.scale, (interior[1]) / CARD.scale, interior[2] / CARD.scale, interior[3] / CARD.scale, 0, 0, interior[2], interior[3]);
  const rd = rx.getImageData(0, 0, interior[2], interior[3]).data;
  for (let yy = 0; yy < interior[3]; yy += 4) for (let xx = 0; xx < interior[2]; xx += 4) {
    const p = get(b[0] + interior[0] + xx, b[1] + interior[1] + yy);
    const ri = (yy * interior[2] + xx) * 4;
    diff = Math.max(diff, Math.abs(p[0] - rd[ri]), Math.abs(p[1] - rd[ri + 1]), Math.abs(p[2] - rd[ri + 2]));
  }
  check(`card fingerprint (Δ≤18)`, diff <= 18, `Δ${diff.toFixed(0)}`);
  // corner: just inside the bbox corner but outside the r48 rounding → the
  // bg gradient AT THAT Y (the local ramp, shadow-inclusive band ±30 — the
  // blur tail darkens this ring)
  const cornerProbe = get(b[0] + 8, b[1] + 8);
  const t = (b[1] + 8) / 2796;
  const want = [0, 1, 2].map((k) => G.top[k] + (G.bottom[k] - G.top[k]) * t);
  const isBg = Math.abs(cornerProbe[0] - want[0]) <= 30 && Math.abs(cornerProbe[1] - want[1]) <= 30 && Math.abs(cornerProbe[2] - want[2]) <= 30;
  check(`corner rounding (probe reads bg, shadow-inclusive)`, isBg, `got [${cornerProbe.map(Math.round).join(",")}] want≈[${want.map(Math.round).join(",")}]`);
}

// 7. card shadow — the strip under the card's bottom edge reads darker than bg
{
  const b = CARD.box;
  const stripY = b[1] + b[3] + 30;
  let dsum = 0, n = 0;
  for (let xx = b[0] + 100; xx < b[0] + b[2] - 100; xx += 8) { dsum += luma(get(xx, stripY)); n++; }
  const t = stripY / 2796; // the LOCAL gradient luma at this y is the honest baseline
  const bgLocal = [0, 1, 2].reduce((acc, k) => acc + (G.top[k] + (G.bottom[k] - G.top[k]) * t) * [0.299, 0.587, 0.114][k], 0);
  check(`shadow strip ≤ local-bg−6`, dsum / n <= bgLocal - 6, `strip ${(dsum / n).toFixed(0)} vs local bg ${bgLocal.toFixed(0)}`);
}

// 8. safe zone — geometry
{
  const mz = SPEC.safeZone;
  const b = CARD.box;
  const rects = [["card", b[0], b[1], b[2], b[3]]];
  let bad = "";
  for (const [name, rx2, ry, rw, rh] of rects) {
    if (rx2 < mz || ry < mz || rx2 + rw > 1290 - mz || ry + rh > 2796 - mz) bad += ` ${name}`;
  }
  check(`safe zone ${mz}px (card centered)`, bad === "", bad || "inside");
}

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ dir, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
