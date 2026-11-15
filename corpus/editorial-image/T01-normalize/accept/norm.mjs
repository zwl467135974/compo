#!/usr/bin/env node
// norm.mjs — T01 acceptance: per-photo register + credit + the
// cross-photo unification. usage: node norm.mjs <photosRoot>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2];
if (!root) { console.error("usage: norm.mjs <root>"); process.exit(2); }
const lumaOf = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];

const stems = readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
const all = { root, photos: [], pass: true };
const measures = {};
let UNIFY_DECL = null;

for (const stem of stems) {
  const dir = join(root, stem);
  const SPEC = JSON.parse(readFileSync(join(dir, "spec.json"), "utf8"));
  const REG = SPEC.register;
  const del = await loadImage(readFileSync(join(dir, "deliverable.jpg")));
  const cv = createCanvas(del.width, del.height);
  const x = cv.getContext("2d");
  x.drawImage(del, 0, 0);
  const d = x.getImageData(0, 0, del.width, del.height).data;
  const get = (xx, yy) => { const i = (yy * del.width + xx) * 4; return [d[i], d[i + 1], d[i + 2]]; };
  const grabR = async (img) => { const c = createCanvas(img.width, img.height); const x2 = c.getContext("2d"); x2.drawImage(img, 0, 0); return { d: x2.getImageData(0, 0, img.width, img.height).data, w: img.width }; };
  const raw = await loadImage(readFileSync(join(dir, "images", SPEC.raw.file)));
  const R = await grabR(raw);

  let n = 0, lsum = 0, rbsum = 0, clip = 0;
  const hist = new Array(256).fill(0);
  for (let i = 0; i < d.length; i += 4) {
    const l = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    lsum += l; hist[Math.min(255, Math.max(0, Math.round(l)))]++;
    if (d[i] <= 2 || d[i + 1] <= 2 || d[i + 2] <= 2 || d[i] >= 253 || d[i + 1] >= 253 || d[i + 2] >= 253) clip++;
    const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]);
    rbsum += mx > 60 ? (d[i] - d[i + 2]) / (mx || 1) : 0;
    n++;
  }
  const meanLuma = lsum / n;
  let acc = 0, p90 = 255, p10 = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= n * 0.9) { p90 = v; break; } }
  acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= n * 0.1) { p10 = v; break; } }
  const spread = p90 - p10;
  const wb = Math.round((meanLuma > 0 ? 1 : 1) * 0) || ((() => { let r = 0, b = 0; for (let i = 0; i < d.length; i += 16) { r += d[i]; b += d[i + 2]; } return (r - b) / (r + b || 1) * 100; })());

  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok, detail });
  check(`dims ${SPEC.W}×${SPEC.H}`, del.width === SPEC.W && del.height === SPEC.H, `${del.width}×${del.height}`);
  check(`register luma ${REG.luma.join("..")}`, meanLuma >= REG.luma[0] && meanLuma <= REG.luma[1], meanLuma.toFixed(1));
  // WB neutrality: |R−B| mean ≤ 12 (in 0..255 units)
  let rbN = 0;
  for (let i = 0; i < d.length; i += 8) rbN += d[i] - d[i + 2];
  rbN = rbN / (d.length / 16);
  check(`WB neutrality |R−B| ≤12`, Math.abs(rbN) <= 12, `R−B ${rbN.toFixed(1)}`);
  check(`register spread ${REG.spread.join("..")}`, spread >= REG.spread[0] && spread <= REG.spread[1], `${spread}`);
  // the clipping DELTA: the deliverable's clipped share minus the RAW's —
  // the normalization cannot un-clip the source's blown sky (the inherited
  // clip is the source's state); the grade must not ADD clipping
  {
    let rclip = 0;
    for (let i = 0; i < R.d.length; i += 4) {
      if (R.d[i] <= 2 || R.d[i + 1] <= 2 || R.d[i + 2] <= 2 || R.d[i] >= 253 || R.d[i + 1] >= 253 || R.d[i + 2] >= 253) rclip++;
    }
    const dClip = clip / n - rclip / (R.d.length / 4);
    check(`clipping delta ≤0.5% (the grade added)`, dClip <= 0.005, `delta ${(100 * dClip).toFixed(2)}% (deliverable ${(100 * clip / n).toFixed(2)}%, raw ${(100 * rclip / (R.d.length / 4)).toFixed(2)}%)`);
  }

  // the credit strip — light ink in the declared window
  {
    const [wx, wy, ww, wh] = SPEC.credit.window;
    let cn = 0, ink = 0;
    for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
      const p = get(xx, yy); cn++;
      if (p[0] > 170 && p[1] > 170 && p[2] > 170) ink++;
    }
    check(`credit ink ≥${SPEC.credit.inkMin * 100}%`, ink / cn >= SPEC.credit.inkMin, `${((100 * ink) / cn).toFixed(1)}%`);
  }

  UNIFY_DECL = SPEC.unify;
  const pass = checks.every((c) => c.ok);
  all.pass = all.pass && pass;
  all.photos.push({ stem, pass, checks });
  measures[stem] = { meanLuma, wb: rbN };
  for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  [${stem}] ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
}

// the cross-photo unification
{
  const keys = Object.keys(measures);
  if (keys.length === 2) {
    const [a, b] = keys;
    const dl = Math.abs(measures[a].meanLuma - measures[b].meanLuma);
    const dw = Math.abs(measures[a].wb - measures[b].wb);
    const U = UNIFY_DECL || { luma: 25, wb: 8 };
    const ok = dl <= U.luma && dw <= U.wb;
    all.pass = all.pass && ok;
    all.photos.push({ stem: "unify", pass: ok, checks: [{ name: `unify |Δluma|≤${U.luma} |Δwb|≤${U.wb}`, ok, detail: `Δluma ${dl.toFixed(1)}, Δwb ${dw.toFixed(1)}` }] });
    console.error(`  unify: Δluma ${dl.toFixed(1)} (≤${U.luma}) · Δwb ${dw.toFixed(1)} (≤${U.wb})`);
  }
}

console.error(`\nVERDICT ${all.pass ? "PASS" : "FAIL"} ${all.photos.filter((p) => p.pass).length}/${all.photos.length} photos`);
console.log(JSON.stringify(all));
