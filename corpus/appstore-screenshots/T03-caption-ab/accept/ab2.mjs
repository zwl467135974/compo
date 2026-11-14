#!/usr/bin/env node
// ab2.mjs — T03 acceptance: per-variant declared verification + a parsed
// BATCH verdict. usage: node ab2.mjs <variantsRoot>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2];
if (!root) { console.error("usage: ab2.mjs <variantsRoot>"); process.exit(2); }
const lumaOf = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];
const gradAt = (G, y, H) => { const t = y / H; return [0, 1, 2].map((k) => G.top[k] + (G.bottom[k] - G.top[k]) * t); };

// the frame constant (same for every variant — declared in each spec, verified once per variant)
const stems = readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
const all = { root, variants: [], pass: true };

for (const stem of stems) {
  const dir = join(root, stem);
  const SPEC = JSON.parse(readFileSync(join(dir, "spec.json"), "utf8"));
  const G = SPEC.gradient, C = SPEC.caption, SUB = SPEC.subtitle, B = SPEC.badge, b = SPEC.card.box;
  const del = await loadImage(readFileSync(join(dir, "deliverable.jpg")));
  const cv = createCanvas(del.width, del.height);
  const x = cv.getContext("2d");
  x.drawImage(del, 0, 0);
  const d = x.getImageData(0, 0, del.width, del.height).data;
  const get = (xx, yy) => { const i = (yy * del.width + xx) * 4; return [d[i], d[i + 1], d[i + 2]]; };
  const inkAt = ([wx, wy, ww, wh], test) => {
    let n = 0, ink = 0;
    for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
      const p = get(xx, yy); n++;
      if (test(p)) ink++;
    }
    return ink / n;
  };

  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok, detail });
  check(`dims ${SPEC.W}×${SPEC.H}`, del.width === SPEC.W && del.height === SPEC.H, `${del.width}×${del.height}`);

  // gradient ×3 (computed lerp baselines)
  [[60, 100, G.top], [60, SPEC.H - 150, G.bottom], [60, Math.round(SPEC.H / 2), gradAt(G, Math.round(SPEC.H / 2), SPEC.H)]].forEach(([px, py, want], i) => {
    const p = get(px, py);
    const ok = Math.abs(p[0] - want[0]) <= G.tol && Math.abs(p[1] - want[1]) <= G.tol && Math.abs(p[2] - want[2]) <= G.tol;
    check(`gradient probe ${i}`, ok, `got [${p.map(Math.round).join(",")}]`);
  });

  // caption + subtitle (per-variant declared windows)
  const capInk = inkAt(C.window, (p) => p[0] > 220 && p[1] > 220 && p[2] > 220);
  check(`caption ink ≥${C.inkMin * 100}%`, capInk >= C.inkMin, `${(capInk * 100).toFixed(1)}%`);
  const subInk = inkAt(SUB.window, (p) => p[0] > 195 && p[1] > 205 && p[2] > 210);
  check(`subtitle ink ≥${SUB.inkMin * 100}%`, subInk >= SUB.inkMin, `${(subInk * 100).toFixed(1)}%`);

  // badge (declared null on the control-style variants)
  if (B) {
    const [wx, wy, ww, wh] = B.box;
    let n = 0, dev = 0, white = 0;
    for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
      const p = get(xx, yy); n++;
      if (Math.abs(p[0] - B.color[0]) <= 45 && Math.abs(p[1] - B.color[1]) <= 45 && Math.abs(p[2] - B.color[2]) <= 45) dev++;
      if (p[0] > 225 && p[1] > 225 && p[2] > 225) white++;
    }
    check(`badge share ≥${B.shareMin * 100}%`, dev / n >= B.shareMin, `${((100 * dev) / n).toFixed(1)}%`);
    check(`badge label ≥${B.inkMin * 100}%`, white / n >= B.inkMin, `${((100 * white) / n).toFixed(1)}%`);
  } else check("badge absent (declared)", true, "");

  // the constant frame: card fingerprint + corner + shadow
  {
    const raw = await loadImage(readFileSync(join(dir, "images", SPEC.raw.file)));
    const interior = [200, 1000, 220, 140];
    const rc = createCanvas(interior[2], interior[3]); const rx = rc.getContext("2d");
    rx.drawImage(raw, interior[0] / SPEC.card.scale, interior[1] / SPEC.card.scale, interior[2] / SPEC.card.scale, interior[3] / SPEC.card.scale, 0, 0, interior[2], interior[3]);
    const rd = rx.getImageData(0, 0, interior[2], interior[3]).data;
    let diff = 0;
    for (let yy = 0; yy < interior[3]; yy += 4) for (let xx = 0; xx < interior[2]; xx += 4) {
      const p = get(b[0] + interior[0] + xx, b[1] + interior[1] + yy);
      const ri = (yy * interior[2] + xx) * 4;
      diff = Math.max(diff, Math.abs(p[0] - rd[ri]), Math.abs(p[1] - rd[ri + 1]), Math.abs(p[2] - rd[ri + 2]));
    }
    check(`card fingerprint (Δ≤18)`, diff <= 18, `Δ${diff.toFixed(0)}`);
    const corner = get(b[0] + 8, b[1] + 8);
    const want = gradAt(G, b[1] + 8, SPEC.H);
    check(`corner rounding`, Math.abs(corner[0] - want[0]) <= 30 && Math.abs(corner[1] - want[1]) <= 30 && Math.abs(corner[2] - want[2]) <= 30, `got [${corner.map(Math.round).join(",")}]`);
    const stripY = b[1] + b[3] + 30;
    let dsum = 0, n = 0;
    for (let xx = b[0] + 100; xx < b[0] + b[2] - 100; xx += 8) { dsum += lumaOf(get(xx, stripY)); n++; }
    check(`shadow ≤ local-bg−6`, dsum / n <= lumaOf(gradAt(G, stripY, SPEC.H)) - 6, `strip ${(dsum / n).toFixed(0)}`);
  }

  // safe zone — geometry over the ink extents
  {
    const mz = SPEC.safeZone;
    const rects = [["card", ...b], ["caption", C.window[0], C.window[1], C.window[2], C.window[3]]];
    if (B) rects.push(["badge", ...B.box]);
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

console.error(`\nVERDICT ${all.pass ? "PASS" : "FAIL"} ${all.variants.filter((v) => v.pass).length}/${all.variants.length} variants`);
console.log(JSON.stringify(all));
