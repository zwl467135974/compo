#!/usr/bin/env node
// ratios.mjs — T04 acceptance: per-variant declared verification + a
// BATCH verdict. usage: node ratios.mjs <variantsRoot>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2];
if (!root) { console.error("usage: ratios.mjs <variantsRoot>"); process.exit(2); }

const variants = readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
const all = { root, variants: [], pass: true };

for (const stem of variants) {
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
  const rc = createCanvas(raw.width, raw.height);
  const rx = rc.getContext("2d");
  rx.drawImage(raw, 0, 0);
  const rd = rx.getImageData(0, 0, raw.width, raw.height).data;
  const rgetL = (xx, yy) => { const i = (yy * raw.width + xx) * 4; return 0.299 * rd[i] + 0.587 * rd[i + 1] + 0.114 * rd[i + 2]; };

  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok, detail });

  // 1. dims
  check(`dims ${SPEC.W}×${SPEC.H}`, del.width === SPEC.W && del.height === SPEC.H, `${del.width}×${del.height}`);

  // 2. fingerprint: mapped window ≈ raw (the fit transform is declared)
  {
    const f = SPEC.fit;
    const [wx, wy, ww, wh] = [Math.round(SPEC.W * 0.55), Math.round(SPEC.H * 0.2), Math.round(SPEC.W * 0.2), Math.round(SPEC.H * 0.2)];
    let dsum = 0, rsum = 0, n = 0;
    for (let yy = wy; yy < wy + wh; yy += 3) for (let xx = wx; xx < wx + ww; xx += 3) {
      const sx = Math.round((f.x0 + xx) / f.s), sy = Math.round((f.y0 + yy) / f.s);
      dsum += luma(get(xx, yy)); rsum += 0.299 * rd[(sy * raw.width + sx) * 4] + 0.587 * rd[(sy * raw.width + sx) * 4 + 1] + 0.114 * rd[(sy * raw.width + sx) * 4 + 2]; n++;
    }
    const ratio = dsum / n / (rsum / n);
    check(`fingerprint (${SPEC.ratioBand.join("≤r≤")})`, ratio >= SPEC.ratioBand[0] && ratio <= SPEC.ratioBand[1], `ratio ${ratio.toFixed(2)}`);
  }

  // 3. scrim
  {
    const [wx, wy, ww, wh] = SPEC.scrim.checkWindow;
    let dsum = 0, rsum = 0, n = 0;
    for (let yy = wy; yy < wy + wh; yy += 3) for (let xx = wx; xx < wx + ww; xx += 3) {
      const sx = Math.round((SPEC.fit.x0 + xx) / SPEC.fit.s), sy = Math.round((SPEC.fit.y0 + yy) / SPEC.fit.s);
      dsum += luma(get(xx, yy)); rsum += 0.299 * rd[(sy * raw.width + sx) * 4] + 0.587 * rd[(sy * raw.width + sx) * 4 + 1] + 0.114 * rd[(sy * raw.width + sx) * 4 + 2]; n++;
    }
    const delta = rsum / n - dsum / n;
    check(`scrim ≥${SPEC.scrim.minDelta}`, delta >= SPEC.scrim.minDelta, `delta ${delta.toFixed(1)}`);
  }

  // 4. title ink (window is generous — the vertical column lands inside)
  {
    const [wx, wy, ww, wh] = SPEC.title.window;
    let n = 0, ink = 0;
    for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
      const p = get(xx, yy); n++;
      if (p[0] > 205 && p[1] > 205 && p[2] > 205) ink++;
    }
    check(`title ink ≥${SPEC.title.inkMin * 100}%`, ink / n >= SPEC.title.inkMin, `${((100 * ink) / n).toFixed(1)}%`);
  }

  // 5. badge (declared null on the simplification variant)
  if (SPEC.badge) {
    const [wx, wy, ww, wh] = SPEC.badge.window;
    let n = 0, amber = 0, dark = 0;
    for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
      const p = get(xx, yy); n++;
      if (Math.abs(p[0] - SPEC.badge.color[0]) <= 40 && Math.abs(p[1] - SPEC.badge.color[1]) <= 40 && Math.abs(p[2] - SPEC.badge.color[2]) <= 40) amber++;
      if (luma(p) <= 70) dark++;
    }
    check(`badge amber ≥${SPEC.badge.shareMin * 100}%`, amber / n >= SPEC.badge.shareMin, `${((100 * amber) / n).toFixed(1)}%`);
    check(`badge label ink ≥${SPEC.badge.inkMin * 100}%`, dark / n >= SPEC.badge.inkMin, `${((100 * dark) / n).toFixed(1)}%`);
  } else check("badge absent (declared simplification)", true, "");

  // 6. safe zone — geometry over the declared text boxes (boxW when
  // declared; the vertical variant declares a per-glyph stack rect)
  {
    const mz = SPEC.safeZone;
    const rects = [];
    if (SPEC.title.glyphs) {
      const g = SPEC.title.glyphs;
      rects.push(["title", g.x, g.y0, Math.round(g.size * 1.3), Math.round((SPEC.title.text.length - 1) * g.pitch + g.size * 1.3)]);
    } else {
      rects.push(["title", SPEC.title.pos[0], SPEC.title.pos[1], SPEC.title.boxW ?? Math.round(SPEC.title.size * (SPEC.title.text.length + 1) * 1.3), Math.round(SPEC.title.size * 1.3)]);
    }
    if (SPEC.badge) rects.push(["badge", SPEC.badge.box[0], SPEC.badge.box[1], SPEC.badge.box[2], SPEC.badge.box[3]]);
    let bad = "";
    for (const [name, rx2, ry, rw, rh] of rects) {
      if (rx2 < mz || ry < mz || rx2 + rw > SPEC.W - mz || ry + rh > SPEC.H - mz) bad += ` ${name}`;
    }
    check(`safe zone ${mz}px`, bad === "", bad || "inside");
  }

  const pass = checks.every((c) => c.ok);
  all.pass = all.pass && pass;
  all.variants.push({ stem, pass, checks });
  for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  [${stem}] ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
}

check: ;
console.error(`\nVERDICT ${all.pass ? "PASS" : "FAIL"} ${all.variants.filter((v) => v.pass).length}/${all.variants.length} variants`);
console.log(JSON.stringify(all));
