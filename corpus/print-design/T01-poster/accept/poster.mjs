#!/usr/bin/env node
// poster.mjs — T01 acceptance: the full-bleed poster judged at PRINT
// discipline (bleed coverage, safe zone) + the declared composition.
// usage: node poster.mjs <project-dir>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) { console.error("usage: poster.mjs <project-dir>"); process.exit(2); }
const SPEC = JSON.parse(readFileSync(join(dir, "poster-spec.json"), "utf8"));
const { TRIM, BLEED, SAFE, bg, paint, frame, type } = SPEC;

const del = await loadImage(readFileSync(join(dir, "deliverable.jpg")));
const cv = createCanvas(del.width, del.height);
const x = cv.getContext("2d");
x.drawImage(del, 0, 0);
const d = x.getImageData(0, 0, del.width, del.height).data;
const get = (xx, yy) => { const i = (yy * del.width + xx) * 4; return [d[i], d[i + 1], d[i + 2]]; };
const luma = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });
check(`dims ${del.width}×${del.height}`, del.width === TRIM.w + 2 * BLEED && del.height === TRIM.h + 2 * BLEED, `${del.width}×${del.height}`);

// 2. bleed coverage — no white slivers: every edge's bleed ring is artwork
{
  const worst = [];
  const rows = [0, BLEED - 1, del.height - BLEED, del.height - 1];
  const cols = [0, BLEED - 1, del.width - BLEED, del.width - 1];
  for (const yy of rows) { let s = 0; for (let xx = 0; xx < del.width; xx += 4) s += luma(get(xx, yy)); worst.push(["row", yy, s / (del.width / 4)]); }
  for (const xx of cols) { let s = 0; for (let yy = 0; yy < del.height; yy += 4) s += luma(get(xx, yy)); worst.push(["col", xx, s / (del.height / 4)]); }
  const bad = worst.filter(([, , m]) => m >= 245);
  check(`bleed coverage (ring luma <245)`, bad.length === 0, bad.length ? JSON.stringify(bad.map(([k, v, m]) => `${k}${v}=${m.toFixed(0)}`)) : "all rings artwork");
}

// 3. bg fingerprint — the placement pinned by STRUCTURE through the
// DECLARED recipe: invert flips luma (255−L_src), then the paper grain
// multiplies ((255−L_src) × L_paper/255); compare vs delivered luma.
// Plus the declared teal band (the inverted red reads teal: R << G,B)
{
  const img = await loadImage(readFileSync(join(dir, "images", bg.file)));
  const rc = createCanvas(img.width, img.height); const rx = rc.getContext("2d");
  rx.drawImage(img, 0, 0);
  const rd = rx.getImageData(0, 0, img.width, img.height).data;
  const pp = await loadImage(readFileSync(join(dir, "images", SPEC.paper.file)));
  const pc = createCanvas(pp.width, pp.height); const px2 = pc.getContext("2d");
  px2.drawImage(pp, 0, 0);
  const pd = px2.getImageData(0, 0, pp.width, pp.height).data;
  const [wx, wy, ww, wh] = bg.window;
  let sum = 0, n = 0;
  for (let yy = 0; yy < wh; yy += 3) for (let xx = 0; xx < ww; xx += 3) {
    const sx = Math.min(img.width - 1, Math.round((wx + xx + bg.xoff) / bg.scale));
    const sy = Math.min(img.height - 1, Math.round((wy + yy + bg.yoff) / bg.scale));
    const p = get(wx + xx, wy + yy);
    const ri = (sy * img.width + sx) * 4;
    let expected = luma([rd[ri], rd[ri + 1], rd[ri + 2]]);
    if (bg.invert) expected = 255 - expected;
    if (SPEC.paper.opacity > 0) {
      const px2s = Math.min(pp.width - 1, Math.round((wx + xx + SPEC.paper.xoff) / SPEC.paper.scale));
      const py2s = Math.min(pp.height - 1, Math.round((wy + yy + SPEC.paper.yoff) / SPEC.paper.scale));
      const pj = (py2s * pp.width + px2s) * 4;
      const lp = luma([pd[pj], pd[pj + 1], pd[pj + 2]]);
      expected = expected * (1 - SPEC.paper.opacity) + expected * (lp / 255) * SPEC.paper.opacity;
    }
    sum += Math.abs(expected - luma(p)); n++;
  }
  check(`bg fingerprint (mean |Δluma|≤12)`, sum / n <= 12, `mean Δ${(sum / n).toFixed(1)}`);
  const [tx, ty, tw, th] = bg.tealCheck.window;
  let m = 0, nn = 0;
  for (let yy = ty; yy < ty + th; yy += 2) for (let xx = tx; xx < tx + tw; xx += 2) {
    const p = get(xx, yy); m += p[0] - Math.min(p[1], p[2]); nn++;
  }
  const rGap = m / nn;
  check(`bg teal band (R−min(G,B) ≤ −${bg.tealCheck.rGap})`, rGap <= -bg.tealCheck.rGap, `R−min=${rGap.toFixed(1)}`);
}

// 4. paint sweep — orange share + R−B in the declared windows
for (const [i, w] of paint.windows.entries()) {
  const [wx, wy, ww, wh] = w;
  let n = 0, orange = 0;
  for (let yy = wy; yy < wy + wh; yy += 2) for (let xx = wx; xx < wx + ww; xx += 2) {
    const p = get(xx, yy); n++;
    if (p[0] > p[1] && p[1] > p[2] && p[0] - p[2] >= paint.rbMin) orange++;
  }
  check(`paint sweep ${i + 1} (orange ≥${paint.shareMin * 100}%, R−B≥${paint.rbMin})`, orange / n >= paint.shareMin, `${((100 * orange) / n).toFixed(1)}%`);
}

// 5. frame stroke — white coverage along each declared frame edge window
for (const [i, w] of frame.edgeWindows.entries()) {
  const [wx, wy, ww, wh] = w;
  let n = 0, white = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const p = get(xx, yy); n++;
    if (p[0] > 225 && p[1] > 225 && p[2] > 225) white++;
  }
  check(`frame edge ${i + 1} white ≥${frame.whiteMin * 100}%`, white / n >= frame.whiteMin, `${((100 * white) / n).toFixed(1)}%`);
}

// 6. headline ink — white glyph share
{
  const [wx, wy, ww, wh] = type.headline.window;
  let n = 0, ink = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const p = get(xx, yy); n++;
    if (p[0] > 235 && p[1] > 235 && p[2] > 235) ink++;
  }
  check(`headline ink ≥${type.headline.inkMin * 100}%`, ink / n >= type.headline.inkMin, `${((100 * ink) / n).toFixed(1)}%`);
}

// 7. type discipline — tracked caps + artist columns ink
for (const [i, t] of type.small.entries()) {
  const [wx, wy, ww, wh] = t.window;
  let n = 0, ink = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const p = get(xx, yy); n++;
    if (p[0] > 225 && p[1] > 225 && p[2] > 225) ink++;
  }
  check(`${t.name} ink ≥${t.inkMin * 100}%`, ink / n >= t.inkMin, `${((100 * ink) / n).toFixed(1)}%`);
}

// 8. safe zone — every type block inside the declared safe window
{
  const bad = [];
  for (const b of type.blocks) {
    if (b.x < SAFE.x || b.y < SAFE.y || b.x + b.w > SAFE.x + SAFE.w || b.y + b.h > SAFE.y + SAFE.h) bad.push(b.name);
  }
  check(`safe zone (${SAFE.x},${SAFE.y},${SAFE.w}×${SAFE.h})`, bad.length === 0, bad.length ? bad.join(",") + " outside" : "all type inside");
}

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ dir, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
