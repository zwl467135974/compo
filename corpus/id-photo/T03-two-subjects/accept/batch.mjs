#!/usr/bin/env node
// batch.mjs — T03 acceptance: per-photo declared verification + a parsed
// BATCH verdict. usage: node batch.mjs <photosRoot>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2];
if (!root) { console.error("usage: batch.mjs <photosRoot>"); process.exit(2); }
const lumaOf = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];

const stems = readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
const all = { root, photos: [], pass: true };

for (const stem of stems) {
  const dir = join(root, stem);
  const SPEC = JSON.parse(readFileSync(join(dir, "spec.json"), "utf8"));
  const del = await loadImage(readFileSync(join(dir, "deliverable.jpg")));
  const raw = await loadImage(readFileSync(join(dir, "images", SPEC.raw.file)));
  const grab = async (img) => { const c = createCanvas(img.width, img.height); const x = c.getContext("2d"); x.drawImage(img, 0, 0); return { d: x.getImageData(0, 0, img.width, img.height).data, w: img.width }; };
  const D = await grab(del), R = await grab(raw);
  const get = (xx, yy) => { const i = (yy * D.w + xx) * 4; return [D.d[i], D.d[i + 1], D.d[i + 2]]; };
  const luma = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];
  const f = SPEC.fit;

  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok, detail });
  check(`dims ${SPEC.W}×${SPEC.H}`, del.width === SPEC.W && del.height === SPEC.H, `${del.width}×${del.height}`);

  // bg color — the probes are DECLARED PER SUBJECT (placed where the bg
  // genuinely shows: the woman's wavy hair reaches the right frame edge
  // below 0.2H, so her right probe sits at 0.16H; the bodies reach the
  // bottom edge by design, so no bottom probes)
  for (const [i, [px, py]] of SPEC.bgProbes.entries()) {
    const p = get(px, py);
    if (SPEC.whiteBg) check(`bg corner ${i} ≥250`, luma(p) >= 250, luma(p).toFixed(0));
    else {
      const ok = Math.abs(p[0] - SPEC.color[0]) <= SPEC.bgTol && Math.abs(p[1] - SPEC.color[1]) <= SPEC.bgTol && Math.abs(p[2] - SPEC.color[2]) <= SPEC.bgTol;
      check(`bg corner ${i} ≈ [${SPEC.color.join(",")}]`, ok, `got [${p.map(Math.round).join(",")}]`);
    }
  }

  // face fingerprints ×2 — mean Δ≤10
  for (const [name, win] of Object.entries(SPEC.fpWindows)) {
    const [wx, wy, ww, wh] = win;
    let sum = 0, n = 0;
    const rc = createCanvas(ww, wh); const rx = rc.getContext("2d");
    rx.drawImage(raw, Math.round((wx + f.x0) / f.scale), Math.round((wy + f.y0) / f.scale), Math.round(ww / f.scale), Math.round(wh / f.scale), 0, 0, ww, wh);
    const rd = rx.getImageData(0, 0, ww, wh).data;
    for (let yy = 0; yy < wh; yy += 2) for (let xx = 0; xx < ww; xx += 2) {
      const p = get(wx + xx, wy + yy); const ri = (yy * ww + xx) * 4;
      sum += Math.max(Math.abs(p[0] - rd[ri]), Math.abs(p[1] - rd[ri + 1]), Math.abs(p[2] - rd[ri + 2])); n++;
    }
    check(`fingerprint ${name} (mean Δ≤10)`, sum / n <= 10, `mean Δ${(sum / n).toFixed(1)}`);
  }

  // crown band
  {
    const cxx = SPEC.crownProbeX;
    let crownY = -1;
    for (let yy = 0; yy < SPEC.H; yy++) {
      const p = get(cxx, yy);
      if (SPEC.whiteBg ? luma(p) < 250 : Math.abs(p[0] - SPEC.color[0]) > SPEC.bgTol + 8 || Math.abs(p[1] - SPEC.color[1]) > SPEC.bgTol + 8) { crownY = yy; break; }
    }
    const t = crownY / SPEC.H;
    check(`crown band ${SPEC.crownBand.join("..")}`, t >= SPEC.crownBand[0] && t <= SPEC.crownBand[1], `crown at ${(t * 100).toFixed(1)}% (y ${crownY})`);
  }

  // no white fringe — the declared head-side bands (on blue/red)
  if (!SPEC.whiteBg) {
    let fringe = 0;
    for (const [bx, by, bw, bh] of SPEC.fringeRows) {
      for (let yy = by; yy < by + bh; yy += 2) for (let xx = bx; xx < bx + bw; xx += 2) {
        if (luma(get(xx, yy)) >= 240) fringe++;
      }
    }
    check(`no white fringe (0 px)`, fringe === 0, `${fringe} white px`);
  } else check("white bg — fringe clause n/a", true, "");

  // face energy — vs the page-resampled baseline
  {
    const [gx, gy, gw, gh] = SPEC.glassesWin;
    const pageWin = [Math.round(gx * f.scale - f.x0), Math.round(gy * f.scale - f.y0), Math.round(gw * f.scale), Math.round(gh * f.scale)];
    const energy = (G, [wx, wy, ww, wh]) => {
      const w = G.w, h = Math.round(G.d.length / 4 / G.w);
      const lum = new Float32Array(w * h);
      for (let i = 0, p = 0; i < G.d.length; i += 4, p++) lum[p] = 0.299 * G.d[i] + 0.587 * G.d[i + 1] + 0.114 * G.d[i + 2];
      const b3 = new Float32Array(w * h);
      for (let yy = 1; yy < h - 1; yy++) for (let xx = 1; xx < w - 1; xx++) {
        let acc = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) acc += lum[(yy + dy) * w + xx + dx];
        b3[yy * w + xx] = acc / 9;
      }
      let acc2 = 0, n2 = 0;
      for (let yy = wy; yy < wy + wh; yy += 2) for (let xx = wx; xx < wx + ww; xx += 2) { acc2 += Math.abs(lum[yy * w + xx] - b3[yy * w + xx]); n2++; }
      return acc2 / n2;
    };
    const scaled = createCanvas(SPEC.W, SPEC.H); const sx2 = scaled.getContext("2d");
    sx2.drawImage(raw, -f.x0, -f.y0, SPEC.raw.w * f.scale, SPEC.raw.h * f.scale);
    const sdata = sx2.getImageData(0, 0, SPEC.W, SPEC.H);
    const before = energy({ d: sdata.data, w: SPEC.W }, pageWin);
    const after = energy(D, pageWin);
    const ratio = after / before;
    check(`face energy ≥0.85× (page-resampled baseline)`, ratio >= 0.85, `ratio ${ratio.toFixed(2)}`);
  }

  const pass = checks.every((c) => c.ok);
  all.pass = all.pass && pass;
  all.photos.push({ stem, pass, checks });
  for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  [${stem}] ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
}

console.error(`\nVERDICT ${all.pass ? "PASS" : "FAIL"} ${all.photos.filter((p) => p.pass).length}/${all.photos.length} photos`);
console.log(JSON.stringify(all));
