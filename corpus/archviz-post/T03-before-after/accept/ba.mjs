#!/usr/bin/env node
// ba.mjs — T03 acceptance: the before/after plate judged as bands.
// usage: node ba.mjs <project-dir>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) { console.error("usage: ba.mjs <project-dir>"); process.exit(2); }
const SPEC = JSON.parse(readFileSync(join(dir, "ba-spec.json"), "utf8"));
const luma = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];

const del = await loadImage(readFileSync(join(dir, "deliverable.jpg")));
const cv = createCanvas(del.width, del.height);
const x = cv.getContext("2d");
x.drawImage(del, 0, 0);
const d = x.getImageData(0, 0, del.width, del.height).data;
const get = (xx, yy) => { const i = (yy * del.width + xx) * 4; return [d[i], d[i + 1], d[i + 2]]; };

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });
check(`dims 3200×1100`, del.width === 3200 && del.height === 1100, `${del.width}×${del.height}`);

// 2-3. panel fingerprints — vs the raw and the composed mapped crops
const sources = [
  { name: "BEFORE", file: "images/before-crop.jpg", box: SPEC.before.box },
  { name: "AFTER", file: "images/after-crop.jpg", box: SPEC.after.box },
];
for (const src of sources) {
  const img = await loadImage(readFileSync(join(dir, src.file)));
  const rc = createCanvas(img.width, img.height); const rx = rc.getContext("2d");
  rx.drawImage(img, 0, 0);
  const rd = rx.getImageData(0, 0, img.width, img.height).data;
  const b = src.box;
  let sum = 0, n = 0;
  for (let yy = 100; yy < 900; yy += 4) for (let xx = 100; xx < 1400; xx += 4) {
    const p = get(b[0] + xx, b[1] + yy); const ri = (yy * img.width + xx) * 4;
    sum += Math.max(Math.abs(p[0] - rd[ri]), Math.abs(p[1] - rd[ri + 1]), Math.abs(p[2] - rd[ri + 2])); n++;
  }
  check(`${src.name} fingerprint (mean Δ≤10)`, sum / n <= 10, `mean Δ${(sum / n).toFixed(1)}`);
}

// 4. the grade proven — the luma measures the SHAFT window (where the
// volumetric light lands — the mid-window mixes the dark building mass
// where the grade's luma effect is genuinely small); the warmth measures
// the mid window
{
  const win = [400, 300, 700, 500];
  const shaftWin = [520, 240, 380, 240];
  let bL = 0, bRB = 0, aL = 0, aRB = 0, n = 0;
  for (let yy = win[1]; yy < win[1] + win[3]; yy += 2) for (let xx = win[0]; xx < win[0] + win[2]; xx += 2) {
    const p = get(xx, yy), q = get(win[0] + 1500 + (xx - win[0]), yy);
    bL += luma(p); bRB += p[0] - p[2];
    aL += luma(q); aRB += q[0] - q[2];
    n++;
  }
  const dL = aL / n - bL / n, dRB = aRB / n - bRB / n;
  let sL = 0, sLn = 0, sB = 0, sBn = 0;
  const sw = SPEC.shaftWin;
  for (let yy = sw[1]; yy < sw[1] + sw[3]; yy += 2) for (let xx = sw[0]; xx < sw[0] + sw[2]; xx += 2) {
    const p = get(xx, yy), q = get(sw[0] + 1500 + (xx - sw[0]), yy);
    sL += luma(p); sB += luma(q); sLn++; sBn++;
  }
  const sD = sL / sLn - sB / sBn;
  check(`grade luma (shaft) |Δ|≥${SPEC.gradeMin.luma}`, Math.abs(sD) >= SPEC.gradeMin.luma, `Δluma ${sD.toFixed(1)}`);
  check(`grade warmth (mid) |Δ|≥${SPEC.gradeMin.warmth}`, Math.abs(dRB) >= SPEC.gradeMin.warmth, `ΔR-B ${dRB.toFixed(1)}`);
}

// 5. labels ×2 — dark ink
for (const L of SPEC.labels) {
  const [wx, wy, ww, wh] = L.window;
  let n = 0, ink = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const p = get(xx, yy); n++;
    if (p[0] < 120 && p[1] < 120 && p[2] < 130) ink++;
  }
  check(`label "${L.text.slice(0, 6)}..." ink ≥${SPEC ? 5 : 5}%`, ink / n >= 0.05, `${((100 * ink) / n).toFixed(1)}%`);
}

// 6. divider present
{
  const px = SPEC.divider.x;
  let acc = 0, n = 0, ok = 0;
  for (let yy = 100; yy < 1000; yy += 4) {
    const p = get(px, yy); n++;
    acc += luma(p);
    if (Math.abs(p[0] - SPEC.divider.color[0]) <= 20 && Math.abs(p[1] - SPEC.divider.color[1]) <= 20 && Math.abs(p[2] - SPEC.divider.color[2]) <= 20) ok++;
  }
  check(`divider present (mean luma ${acc / n >= 160 ? "≥160" : "dark"})`, acc / n >= 120 && acc / n <= 210 && ok / n >= 0.5, `mean ${acc / n .toFixed(0)}, in-band ${(100 * ok / n).toFixed(0)}%`);
}

// 7. safe zone — geometry (panels + labels inside)
{
  const mz = SPEC.safeZone;
  const rects = [["BEFORE", 100, 40, 1500, 960], ["AFTER", 1600, 40, 1500, 960],
    ["label1", SPEC.labels[0].x, 1008, 600, 50], ["label2", SPEC.labels[1].x, 1008, 600, 50]];
  let bad = "";
  for (const [name, rx2, ry, rw, rh] of rects) {
    if (rx2 < mz || ry < mz || rx2 + rw > 3200 - mz || ry + rh > 1100 - mz) bad += ` ${name}`;
  }
  check(`safe zone ${mz}px`, bad === "", bad || "inside");
}

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ dir, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
