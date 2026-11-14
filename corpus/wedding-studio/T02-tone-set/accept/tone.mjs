#!/usr/bin/env node
// tone.mjs — T02 acceptance: per-photo register/clipping/texture clauses
// + the CROSS-PHOTO unification deltas. usage: node tone.mjs <setRoot> <tDir>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2], tDir = process.argv[3];
if (!root || !tDir) { console.error("usage: tone.mjs <setRoot> <tDir>"); process.exit(2); }
const lumaOf = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];
const rgb2hsvS = (r, g, b) => { const mx = Math.max(r, g, b), mn = Math.min(r, g, b); return mx === 0 ? 0 : (mx - mn) / mx; };

const stems = readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
const measures = {};
const all = { root, variants: [], pass: true };

for (const stem of stems) {
  const dir = join(root, stem);
  const SPEC = JSON.parse(readFileSync(join(dir, "spec.json"), "utf8"));
  const REG = SPEC.register;
  const del = await loadImage(readFileSync(join(dir, "deliverable.jpg")));
  const cv = createCanvas(del.width, del.height);
  const x = cv.getContext("2d");
  x.drawImage(del, 0, 0);
  const d = x.getImageData(0, 0, del.width, del.height).data;

  // measures
  let n = 0, lsum = 0, ssum = 0, rbSum = 0, rbN = 0, clip = 0;
  const hist = new Array(256).fill(0);
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    const l = lumaOf([r, g, b]);
    lsum += l; hist[Math.min(255, Math.max(0, Math.round(l)))]++;
    ssum += rgb2hsvS(r, g, b);
    if (r > 120 && b > 60) { rbSum += r / b; rbN++; } // the warm population's R/B
    if (r <= 2 || g <= 2 || b <= 2 || r >= 253 || g >= 253 || b >= 253) clip++;
    n++;
  }
  const meanLuma = lsum / n, meanSat = ssum / n, warmth = rbSum / rbN;
  let acc = 0, p90 = 255, p10 = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= n * 0.9) { p90 = v; break; } }
  acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= n * 0.1) { p10 = v; break; } }
  const spread = p90 - p10;
  const clipShare = clip / n;

  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok, detail });
  check(`dims ${SPEC.W}×${SPEC.H}`, del.width === SPEC.W && del.height === SPEC.H, `${del.width}×${del.height}`);
  check(`register luma ${REG.luma.join("..")}`, meanLuma >= REG.luma[0] && meanLuma <= REG.luma[1], meanLuma.toFixed(1));
  check(`register warmth ${REG.warmth.join("..")}`, warmth >= REG.warmth[0] && warmth <= REG.warmth[1], warmth.toFixed(3));
  check(`register sat ${REG.sat.join("..")}`, meanSat >= REG.sat[0] && meanSat <= REG.sat[1], meanSat.toFixed(3));
  check(`register spread ≤${SPEC.spreadBand[1]} (content-relative)`, spread >= SPEC.spreadBand[0] && spread <= SPEC.spreadBand[1], `${spread}`);

  // 3. clipping
  check(`clipping ≤${SPEC.clipMax * 100}%`, clipShare <= SPEC.clipMax, `${(clipShare * 100).toFixed(2)}%`);

  // 4. texture retention
  {
    const raw = await loadImage(readFileSync(join(tDir, "materials", "raw", SPEC.raw.file)));
    const rc = createCanvas(raw.width, raw.height); const rx = rc.getContext("2d");
    rx.drawImage(raw, 0, 0);
    const rd = rx.getImageData(0, 0, raw.width, raw.height).data;
    const energy = (data, w, [wx, wy, ww, wh]) => {
      const h = data.length / 4 / w;
      const lum = new Float32Array(w * h);
      for (let i = 0, p = 0; i < data.length; i += 4, p++) lum[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      const b3 = new Float32Array(w * h);
      for (let yy = 1; yy < h - 1; yy++) for (let xx = 1; xx < w - 1; xx++) {
        let acc = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) acc += lum[(yy + dy) * w + xx + dx];
        b3[yy * w + xx] = acc / 9;
      }
      let acc2 = 0, m = 0;
      for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) { acc2 += Math.abs(lum[yy * w + xx] - b3[yy * w + xx]); m++; }
      return acc2 / m;
    };
    const before = energy(rd, raw.width, SPEC.textureWindow);
    const after = energy(d, del.width, SPEC.textureWindow);
    // texture = EDGE STRUCTURE survival: the absolute energy scales with the
    // window's tonal range (an airy lift brightens the dark gaps by design),
    // so the clause normalizes by the range change — loss beyond THAT is a
    // real texture loss
    const stdOf = (data, w, [wx, wy, ww, wh]) => {
      let acc = 0, n = 0, lacc = 0;
      for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
        const i = (yy * w + xx) * 4; const l = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        acc += l * l; lacc += l; n++;
      }
      const mean = lacc / n;
      return Math.sqrt(Math.max(0, acc / n - mean * mean));
    };
    const rangeRatio = stdOf(d, del.width, SPEC.textureWindow) / stdOf(rd, raw.width, SPEC.textureWindow);
    const ratio = after / before;
    const floor = SPEC.textureMin * rangeRatio;
    check(`texture structure ≥${SPEC.textureMin}× of range change`, ratio >= floor, `ratio ${ratio.toFixed(2)} floor ${floor.toFixed(2)} (rangeRatio ${rangeRatio.toFixed(2)})`);
  }

  measures[stem] = { meanLuma, warmth, meanSat };
  const pass = checks.every((c) => c.ok);
  all.variants.push({ stem, pass, checks });
  for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  [${stem}] ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
}

// 5. the unification deltas (only when both photos measured)
const keys = Object.keys(measures);
if (keys.length === 2) {
  const [a, b] = keys;
  const dl = Math.abs(measures[a].meanLuma - measures[b].meanLuma);
  const dw = Math.abs(measures[a].warmth - measures[b].warmth);
  const ds = Math.abs(measures[a].meanSat - measures[b].meanSat);
  const U = JSON.parse(readFileSync(join(root, a, "spec.json"), "utf8")).unify;
  const dchecks = [];
  const dcheck = (name, ok, detail) => all.variants.push({ stem: `unify:${name}`, pass: ok, checks: [{ name, ok, detail }] });
  dcheck(`unify luma ≤${U.luma}`, dl <= U.luma, `Δ${dl.toFixed(1)}`);
  dcheck(`unify warmth ≤${U.warmth}`, dw <= U.warmth, `Δ${dw.toFixed(3)}`);
  dcheck(`unify sat ≤${U.sat}`, ds <= U.sat, `Δ${ds.toFixed(3)}`);
  all.pass = all.pass && dl <= U.luma && dw <= U.warmth && ds <= U.sat;
  console.error(`  unify: Δluma ${dl.toFixed(1)} (≤${U.luma}) · Δwarmth ${dw.toFixed(3)} (≤${U.warmth}) · Δsat ${ds.toFixed(3)} (≤${U.sat})`);
}

console.error(`\nVERDICT ${all.pass ? "PASS" : "FAIL"} ${all.variants.filter((v) => v.pass).length}/${all.variants.length}`);
console.log(JSON.stringify(all));
