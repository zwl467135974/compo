#!/usr/bin/env node
// kv.mjs — T01 acceptance: the campaign KV judged as bands.
// usage: node kv.mjs <project-dir>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) { console.error("usage: kv.mjs <project-dir>"); process.exit(2); }
const SPEC = JSON.parse(readFileSync(join(dir, "kv-spec.json"), "utf8"));
const T = SPEC.title, SUB = SPEC.subtitle, B = SPEC.badge, BR = SPEC.brand, SC = SPEC.scrim;

const del = await loadImage(readFileSync(join(dir, "deliverable.jpg")));
const raw = await loadImage(readFileSync(join(dir, "images", SPEC.raw.file)));
const grab = async (img) => { const c = createCanvas(img.width, img.height); const x = c.getContext("2d"); x.drawImage(img, 0, 0); return { d: x.getImageData(0, 0, img.width, img.height).data, w: img.width }; };
const D = await grab(del), R = await grab(raw);
const get = (D, xx, yy) => { const i = (yy * D.w + xx) * 4; return [D.d[i], D.d[i + 1], D.d[i + 2]]; };
const luma = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });
check(`dims 1080×1440`, del.width === 1080 && del.height === 1440, `${del.width}×${del.height}`);

// 2. hero fingerprint — the latte-art window vs the raw mapped
{
  const f = SPEC.fit;
  const [wx, wy, ww, wh] = [300, 350, 380, 220]; // the latte-art zone (page coords)
  let sum = 0, n = 0;
  const rc = createCanvas(ww, wh); const rx = rc.getContext("2d");
  rx.drawImage(raw, Math.round((wx + f.x0) / f.scale), Math.round((wy + f.y0) / f.scale), Math.round(ww / f.scale), Math.round(wh / f.scale), 0, 0, ww, wh);
  const rd = rx.getImageData(0, 0, ww, wh).data;
  for (let yy = 0; yy < wh; yy += 3) for (let xx = 0; xx < ww; xx += 3) {
    const p = get(D, wx + xx, wy + yy); const ri = (yy * ww + xx) * 4;
    sum += Math.max(Math.abs(p[0] - rd[ri]), Math.abs(p[1] - rd[ri + 1]), Math.abs(p[2] - rd[ri + 2])); n++;
  }
  check(`hero fingerprint (mean Δ≤10)`, sum / n <= 10, `mean Δ${(sum / n).toFixed(1)}`);
}

// 3. scrim + title legibility — white ink + the strip above the title darkened
{
  const [wx, wy, ww, wh] = T.window;
  let n = 0, ink = 0, stripSum = 0, stripN = 0;
  const [sx, sy, sw, sh] = T.stripAbove.box;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const p = get(D, xx, yy); n++;
    if (p[0] > 225 && p[1] > 225 && p[2] > 225) ink++;
  }
  for (let yy = sy; yy < sy + sh; yy += 2) for (let xx = sx; xx < sx + sw; xx += 2) {
    stripSum += luma(get(D, xx, yy)); stripN++;
  }
  const fieldL = luma([237, 235, 232]);
  check(`title white ink ≥${T.inkMin * 100}%`, ink / n >= T.inkMin, `${((100 * ink) / n).toFixed(1)}%`);
  check(`scrim darkens the title strip (≤ field+25)`, stripSum / stripN <= fieldL + 25, `${(stripSum / stripN).toFixed(0)} vs field ${fieldL.toFixed(0)}`);
}

// 4. subtitle ink
{
  const [wx, wy, ww, wh] = SUB.window;
  let n = 0, ink = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const p = get(D, xx, yy); n++;
    if (p[0] > 200 && p[1] > 205 && p[2] > 210) ink++;
  }
  check(`subtitle ink ≥${SUB.inkMin * 100}%`, ink / n >= SUB.inkMin, `${((100 * ink) / n).toFixed(1)}%`);
}

// 5. dates badge — green share + white label
{
  const [wx, wy, ww, wh] = B.window;
  let n = 0, green = 0, white = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const p = get(D, xx, yy); n++;
    if (Math.abs(p[0] - B.color[0]) <= 45 && Math.abs(p[1] - B.color[1]) <= 45 && Math.abs(p[2] - B.color[2]) <= 45) green++;
    if (p[0] > 225 && p[1] > 225 && p[2] > 225) white++;
  }
  check(`badge green ≥${B.shareMin * 100}%`, green / n >= B.shareMin, `${((100 * green) / n).toFixed(1)}%`);
  check(`badge label ≥${B.inkMin * 100}%`, white / n >= B.inkMin, `${((100 * white) / n).toFixed(1)}%`);
}

// 6. brand mark ink
{
  const [wx, wy, ww, wh] = BR.window;
  let n = 0, ink = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const p = get(D, xx, yy); n++;
    if (p[0] > 175 && p[1] > 180 && p[2] > 185 && luma(p) < 235) ink++;
  }
  check(`brand ink ≥${BR.inkMin * 100}%`, ink / n >= BR.inkMin, `${((100 * ink) / n).toFixed(1)}%`);
}

// 7. safe zone — geometry
{
  const mz = SPEC.safeZone;
  // centered text: the INK extent (len×size centered), not the full-width raster box
  const titleW = Math.round(T.text.length * T.size * 1.05);
  const brandW = Math.round(BR.text.length * BR.size * 1.05);
  const rects = [["title", Math.round((1080 - titleW) / 2), T.pos[1], titleW, Math.round(T.size * 1.3)],
    ["chip", B.box[0], B.box[1], B.box[2], B.box[3]],
    ["brand", Math.round((1080 - brandW) / 2), BR.pos[1], brandW, Math.round(BR.size * 1.3)]];
  let bad = "";
  for (const [name, rx2, ry, rw, rh] of rects) {
    if (rx2 < mz || ry < mz || rx2 + rw > 1080 - mz || ry + rh > 1440 - mz) bad += ` ${name}`;
  }
  check(`safe zone ${mz}px`, bad === "", bad || "inside");
}

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ dir, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
