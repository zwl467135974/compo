#!/usr/bin/env node
// phases.mjs — T03 acceptance: per-phase declared verification + a parsed
// BATCH verdict. usage: node phases.mjs <variantsRoot>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2];
if (!root) { console.error("usage: phases.mjs <variantsRoot>"); process.exit(2); }
const lumaOf = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];

const stems = readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
const all = { root, variants: [], pass: true };

for (const stem of stems) {
  const dir = join(root, stem);
  const SPEC = JSON.parse(readFileSync(join(dir, "spec.json"), "utf8"));
  const T = SPEC.title, SUB = SPEC.subtitle, B = SPEC.badge, BR = SPEC.brand;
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

  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok, detail });
  check(`dims ${SPEC.W}×${SPEC.H}`, del.width === SPEC.W && del.height === SPEC.H, `${del.width}×${del.height}`);

  // hero fingerprint (the latte-art window vs the raw mapped)
  {
    const f = SPEC.fit;
    const [wx, wy, ww, wh] = [300, 350, 380, 220];
    let sum = 0, n = 0;
    for (let yy = 0; yy < wh; yy += 3) for (let xx = 0; xx < ww; xx += 3) {
      const sx = Math.round((wx + xx + f.x0) / f.scale), sy = Math.round((wy + yy + f.y0) / f.scale);
      const p = get(wx + xx, wy + yy); const ri = (sy * raw.width + sx) * 4;
      sum += Math.max(Math.abs(p[0] - rd[ri]), Math.abs(p[1] - rd[ri + 1]), Math.abs(p[2] - rd[ri + 2])); n++;
    }
    check(`hero fingerprint (mean Δ≤10)`, sum / n <= 10, `mean Δ${(sum / n).toFixed(1)}`);
  }

  // title ink
  {
    const [wx, wy, ww, wh] = T.window;
    let n = 0, ink = 0;
    for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
      const p = get(xx, yy); n++;
      if (p[0] > 225 && p[1] > 225 && p[2] > 225) ink++;
    }
    check(`title ink ≥${T.inkMin * 100}%`, ink / n >= T.inkMin, `${((100 * ink) / n).toFixed(1)}%`);
  }

  // subtitle ink (the per-phase text)
  {
    const [wx, wy, ww, wh] = SUB.window;
    let n = 0, ink = 0;
    for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
      const p = get(xx, yy); n++;
      if (p[0] > 200 && p[1] > 205 && p[2] > 210) ink++;
    }
    check(`subtitle ink ≥${SUB.inkMin * 100}%`, ink / n >= SUB.inkMin, `${((100 * ink) / n).toFixed(1)}%`);
  }

  // badge — the phase color share + white label ink
  {
    const [wx, wy, ww, wh] = B.window;
    let n = 0, phase = 0, white = 0;
    for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
      const p = get(xx, yy); n++;
      if (Math.abs(p[0] - B.color[0]) <= 45 && Math.abs(p[1] - B.color[1]) <= 45 && Math.abs(p[2] - B.color[2]) <= 45) phase++;
      if (p[0] > 225 && p[1] > 225 && p[2] > 225) white++;
    }
    check(`badge share ≥${B.shareMin * 100}%`, phase / n >= B.shareMin, `${((100 * phase) / n).toFixed(1)}%`);
    check(`badge label ≥${B.labelInkMin * 100}%`, white / n >= B.labelInkMin, `${((100 * white) / n).toFixed(1)}%`);
  }

  // brand ink
  {
    const [wx, wy, ww, wh] = BR.window;
    let n = 0, ink = 0;
    for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
      const p = get(xx, yy); n++;
      if (p[0] > 175 && p[1] > 180 && p[2] > 185 && luma(p) < 235) ink++;
    }
    check(`brand ink ≥${BR.inkMin * 100}%`, ink / n >= BR.inkMin, `${((100 * ink) / n).toFixed(1)}%`);
  }

  // safe zone — geometry
  {
    const mz = SPEC.safeZone;
    const bad = B.box[0] < mz || B.box[1] < mz || B.box[0] + B.box[2] > SPEC.W - mz || B.box[1] + B.box[3] > SPEC.H - mz;
    check(`safe zone ${mz}px (badge inside)`, !bad, bad ? "badge crosses" : "inside");
  }

  const pass = checks.every((c) => c.ok);
  all.pass = all.pass && pass;
  all.variants.push({ stem, pass, checks });
  for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  [${stem}] ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
}

console.error(`\nVERDICT ${all.pass ? "PASS" : "FAIL"} ${all.variants.filter((v) => v.pass).length}/${all.variants.length} phases`);
console.log(JSON.stringify(all));
