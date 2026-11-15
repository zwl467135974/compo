#!/usr/bin/env node
// three.mjs — T01 acceptance: per-bg declared verification + a parsed
// BATCH verdict. usage: node three.mjs <photosRoot>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2];
if (!root) { console.error("usage: three.mjs <photosRoot>"); process.exit(2); }
const lumaOf = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];

const stems = readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
const all = { root, variants: [], pass: true };

for (const stem of stems) {
  const dir = join(root, stem);
  const SPEC = JSON.parse(readFileSync(join(dir, "spec.json"), "utf8"));
  const del = await loadImage(readFileSync(join(dir, "deliverable.jpg")));
  const cv = createCanvas(del.width, del.height);
  const x = cv.getContext("2d");
  x.drawImage(del, 0, 0);
  const d = x.getImageData(0, 0, del.width, del.height).data;
  const get = (xx, yy) => { const i = (yy * del.width + xx) * 4; return [d[i], d[i + 1], d[i + 2]]; };
  const luma = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];
  const raw = await loadImage(readFileSync(join(dir, "images", SPEC.raw.file)));
  const rc = createCanvas(raw.width, raw.height); const rx = rc.getContext("2d");
  rx.drawImage(raw, 0, 0);
  const rd = rx.getImageData(0, 0, raw.width, raw.height).data;
  const grabR = (img) => { const c = createCanvas(img.width, img.height); const x2 = c.getContext("2d"); x2.drawImage(img, 0, 0); return { d: x2.getImageData(0, 0, img.width, img.height).data, w: img.width }; };
  const R = grabR(raw);
  const D = await grabR(del);

  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok, detail });
  check(`dims ${SPEC.W}×${SPEC.H}`, del.width === SPEC.W && del.height === SPEC.H, `${del.width}×${del.height}`);

  // 2. bg color — 4 corner probes (declared ±12; white ≥250)
  for (const [i, [px, py]] of [[30, 30], [SPEC.W - 30, 30], [30, SPEC.H - 30], [SPEC.W - 30, SPEC.H - 30]].entries()) {
    const p = get(px, py);
    if (SPEC.whiteBg) check(`bg corner ${i} ≥250`, luma(p) >= 250, luma(p).toFixed(0));
    else {
      const ok = Math.abs(p[0] - SPEC.color[0]) <= SPEC.bgTol && Math.abs(p[1] - SPEC.color[1]) <= SPEC.bgTol && Math.abs(p[2] - SPEC.color[2]) <= SPEC.bgTol;
      check(`bg corner ${i} ≈ [${SPEC.color.join(",")}]`, ok, `got [${p.map(Math.round).join(",")}]`);
    }
  }

  // 3. face fingerprints ×2 — mean Δ≤10
  for (const [name, win] of Object.entries(SPEC.fpWindows)) {
    const [wx, wy, ww, wh] = win;
    let sum = 0, n = 0;
    const f = SPEC.fit;
    const rc2 = createCanvas(ww, wh); const rx2 = rc2.getContext("2d");
    rx2.drawImage(raw, Math.round((wx + f.x0) / f.scale), Math.round((wy + f.y0) / f.scale), Math.round(ww / f.scale), Math.round(wh / f.scale), 0, 0, ww, wh);
    const rd2 = rx2.getImageData(0, 0, ww, wh).data;
    for (let yy = 0; yy < wh; yy += 2) for (let xx = 0; xx < ww; xx += 2) {
      const p = get(wx + xx, wy + yy); const ri = (yy * ww + xx) * 4;
      sum += Math.max(Math.abs(p[0] - rd2[ri]), Math.abs(p[1] - rd2[ri + 1]), Math.abs(p[2] - rd2[ri + 2])); n++;
    }
    check(`fingerprint ${name} (mean Δ≤10)`, sum / n <= 10, `mean Δ${(sum / n).toFixed(1)}`);
  }

  // 4. crown band — the first non-bg px down the probe column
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

  // 5. no white fringe — on blue/red: the head's side band at the crown/cheek
  // rows contains no ≥240-luma px (the old white bg didn't follow the hair)
  if (!SPEC.whiteBg) {
    const rows = [[150, 400, 60, 160], [590, 400, 60, 160]]; // the actual head-side boundaries (the man's head spans page x ~150..640)
    let fringe = 0, n = 0;
    for (const [bx, by, bw, bh] of rows) {
      for (let yy = by; yy < by + bh; yy += 2) for (let xx = bx; xx < bx + bw; xx += 2) {
        if (luma(get(bx === bx ? xx : xx, yy)) >= 240) fringe++;
        n++;
      }
    }
    void n;
    check(`no white fringe on ${stem}`, fringe === 0, `${fringe} white px`);
  } else check("white bg — fringe clause n/a", true, "");

  // 6. face intact — the glasses/eyes window energy ≥ 0.85× the raw's
  {
    const win = [430, 400, 220, 90]; // the glasses zone (raw-mapped to page)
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
    const f = SPEC.fit;
    const pageWin = [Math.round(win[0] * f.scale - f.x0), Math.round(win[1] * f.scale - f.y0), Math.round(win[2] * f.scale), Math.round(win[3] * f.scale)];
    // the baseline: the raw RESAMPLED to the page scale (the 0.8 downscale
    // smooths pixel-level detail — comparing against the full-res raw
    // measures the resample artifact, not a texture loss)
    const scaled = createCanvas(SPEC.W, SPEC.H); const sx2 = scaled.getContext("2d");
    sx2.drawImage(raw, -f.x0, -f.y0, raw.width * f.scale, raw.height * f.scale);
    const sdata = sx2.getImageData(0, 0, SPEC.W, SPEC.H);
    const scaledGrab = { d: sdata.data, w: SPEC.W }; // ImageData has no .length — wrap its .data (the Uint8ClampedArray)
    const before = energy(scaledGrab, pageWin);
    const after = energy(D, pageWin);
    const ratio = after / before;
    check(`face energy ≥${SPEC ? 0.85 : 0.85}×`, ratio >= 0.85, `ratio ${ratio.toFixed(2)}`);
  }

  const pass = checks.every((c) => c.ok);
  all.pass = all.pass && pass;
  all.variants.push({ stem, pass, checks });
  for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  [${stem}] ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
}

console.error(`\nVERDICT ${all.pass ? "PASS" : "FAIL"} ${all.variants.filter((v) => v.pass).length}/${all.variants.length} versions`);
console.log(JSON.stringify(all));
