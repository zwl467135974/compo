#!/usr/bin/env node
// white.mjs v2 — T01 acceptance: the ML-matte pure-cutout judged AT the
// edge. usage: node white.mjs <project-dir>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) { console.error("usage: white.mjs <project-dir>"); process.exit(2); }
const SPEC = JSON.parse(readFileSync(join(dir, "white-spec.json"), "utf8"));

const del = await loadImage(readFileSync(join(dir, "deliverable.jpg")));
const raw = await loadImage(readFileSync(join(dir, "images", SPEC.raw.file)));
const grab = async (img) => { const c = createCanvas(img.width, img.height); const x = c.getContext("2d"); x.drawImage(img, 0, 0); return { d: x.getImageData(0, 0, img.width, img.height).data, w: img.width }; };
const D = await grab(del), R = await grab(raw);
const get = (D, xx, yy) => { const i = (yy * D.w + xx) * 4; return [D.d[i], D.d[i + 1], D.d[i + 2]]; };
const luma = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });

// 1. dims
check(`dims 1600×2000`, del.width === 1600 && del.height === 2000, `${del.width}×${del.height}`);

// 2. bg whiteness — 6 zones (the canvas fill + no matte residue)
for (const [i, z] of SPEC.bgZones.entries()) {
  let acc = 0, n = 0;
  for (let yy = z[1]; yy < z[1] + z[3]; yy += 2) for (let xx = z[0]; xx < z[0] + z[2]; xx += 2) { acc += luma(get(D, xx, yy)); n++; }
  check(`bg zone ${i} ≥252`, acc / n >= 252, `${(acc / n).toFixed(1)}`);
}

// 3. shoe protection — interior windows vs the raw (the matte keeps interior px)
for (const [name, win] of Object.entries(SPEC.shoeWindows)) {
  let mx = 0;
  for (let yy = win[1]; yy < win[1] + win[3]; yy += 2) for (let xx = win[0]; xx < win[0] + win[2]; xx += 2) {
    const a = get(D, xx, yy), b = get(R, xx, yy);
    mx = Math.max(mx, Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
  }
  check(`protect ${name} Δ≤10`, mx <= 10, `Δ${mx.toFixed(0)}`);
}

// 4. bright-texture retention — the sole window's ≥230 share
{
  const share = (G) => {
    const win = SPEC.soleBrightWindow; let n = 0, bright = 0;
    for (let yy = win[1]; yy < win[1] + win[3]; yy += 2) for (let xx = win[0]; xx < win[0] + win[2]; xx += 2) {
      n++; if (luma(get(G, xx, yy)) >= 230) bright++;
    }
    return bright / n;
  };
  const rb = share(R), ra = share(D);
  check(`sole bright-texture ±5%`, Math.abs(ra - rb) <= 0.05, `raw ${(rb * 100).toFixed(1)}% → ${(ra * 100).toFixed(1)}%`);
}

// 5. subject extent holds — the matte didn't eat the toe/heel tips (4 extent probes read shoe, not white)
{
  const [ex, ey, ew, eh] = SPEC.subjectExtent;
  // probe THICK body points (not thin edges — the matte edge legitimately
  // clips 1-2px of silhouette boundary)
  const probes = [[ex + 170, ey + 350, "left-shoe body"], [ex + 920, ey + 550, "right-shoe body"], [ex + 270, ey + 900, "left tread"], [ex + 1000, ey + 1000, "right sole/toe"]];
  for (const [px, py, name] of probes) {
    const p = get(D, px, py);
    check(`extent ${name} reads shoe`, luma(p) < 250, `luma ${luma(p).toFixed(0)}`);
  }
}

// 6. no shadow/matte residue — the band under the shoes reads white (the
// pure-cutout convention: the shadow is REMOVED, declared)
{
  const [ex, ey, ew, eh] = SPEC.subjectExtent;
  let acc = 0, n = 0, bad = 0;
  for (let xx = ex; xx < ex + ew; xx += 6) for (let yy = ey + eh - 40; yy < ey + eh + 120; yy += 6) {
    if (yy >= 2000) continue;
    const l = luma(get(D, xx, yy)); acc += l; n++;
    if (l < 235) bad++;
  }
  check(`no shadow residue under subject (≥235: ${(100 * (n - bad) / n).toFixed(0)}%)`, bad / n <= 0.02, `${bad}/${n} dark px`);
}

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ dir, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
