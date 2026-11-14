#!/usr/bin/env node
// soften.mjs — T01 acceptance: the smooth-vs-plastic axis as declared
// measured bands. usage: node soften.mjs <project-dir>
// Energy = mean |px − boxBlur3(px)| per window, BEFORE (raw) vs AFTER
// (deliverable).
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) { console.error("usage: soften.mjs <project-dir>"); process.exit(2); }
const SPEC = JSON.parse(readFileSync(join(dir, "soften-spec.json"), "utf8"));

const del = await loadImage(readFileSync(join(dir, "deliverable.jpg")));
const raw = await loadImage(readFileSync(join(dir, "images", SPEC.raw.file)));

const grab = async (img) => {
  const cv = createCanvas(img.width, img.height);
  const x = cv.getContext("2d");
  x.drawImage(img, 0, 0);
  return { d: x.getImageData(0, 0, img.width, img.height).data, w: img.width, h: img.height };
};
const D = await grab(del), R = await grab(raw);

// energy: mean luma |px − blur3| over a window
const energy = ({ d, w }, [wx, wy, ww, wh]) => {
  const h = d.length / 4 / w;
  const lum = new Float32Array(w * h);
  for (let i = 0, p = 0; i < d.length; i += 4, p++) lum[p] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  const b3 = new Float32Array(w * h);
  for (let yy = 1; yy < h - 1; yy++) for (let xx = 1; xx < w - 1; xx++) {
    let acc = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) acc += lum[(yy + dy) * w + xx + dx];
    b3[yy * w + xx] = acc / 9;
  }
  let acc = 0, n = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    acc += Math.abs(lum[yy * w + xx] - b3[yy * w + xx]); n++;
  }
  return acc / n;
};
const meanLuma = ({ d, w }, [wx, wy, ww, wh]) => {
  let acc = 0, n = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const i = (yy * w + xx) * 4;
    acc += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; n++;
  }
  return acc / n;
};
const maxDelta = ({ d, w }, [wx, wy, ww, wh]) => {
  let m = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const i = (yy * w + xx) * 4;
    const dd = Math.max(Math.abs(d[i] - rawBytes[i]), Math.abs(d[i + 1] - rawBytes[i + 1]), Math.abs(d[i + 2] - rawBytes[i + 2]));
    m = Math.max(m, dd);
  }
  return m;
};
const rcv = createCanvas(raw.width, raw.height); const rcx = rcv.getContext("2d");
rcx.drawImage(raw, 0, 0);
const rawBytes = rcx.getImageData(0, 0, raw.width, raw.height).data;

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });

check(`dims ${SPEC.canvas.W}×${SPEC.canvas.H}`, del.width === SPEC.canvas.W && del.height === SPEC.canvas.H, `${del.width}×${del.height}`);

// 2. skin smoothing: AFTER ∈ [low, high] × BEFORE per skin window
for (const [i, win] of SPEC.skinWindows.entries()) {
  const before = energy(R, win), after = energy(D, win);
  const ratio = after / before;
  check(`skin ${i} energy ∈ [${SPEC.bands.skinLow}, ${SPEC.bands.skinHigh}]×`, ratio >= SPEC.bands.skinLow && ratio <= SPEC.bands.skinHigh, `ratio ${ratio.toFixed(2)} (${before.toFixed(1)}→${after.toFixed(1)})`);
}

// 3. texture retention
for (const t of SPEC.textureWindows) {
  const before = energy(R, t.box), after = energy(D, t.box);
  const ratio = after / before;
  check(`texture ${t.name} ≥${SPEC.bands.textureMin}×`, ratio >= SPEC.bands.textureMin, `ratio ${ratio.toFixed(2)} (${before.toFixed(1)}→${after.toFixed(1)})`);
}

// 4. tone untouched (skin mean luma)
for (const [i, win] of SPEC.skinWindows.entries()) {
  const delta = meanLuma(D, win) - meanLuma(R, win);
  check(`skin ${i} tone ≤±${SPEC.bands.toneMax}`, Math.abs(delta) <= SPEC.bands.toneMax, `Δ${delta.toFixed(1)}`);
}

// 5. mask precision — the bg window unchanged
{
  const m = maxDelta(D, SPEC.bgWindow);
  check(`bg untouched ≤${SPEC.bands.bgMax}`, m <= SPEC.bands.bgMax, `Δ${m.toFixed(1)}`);
}

// 6. reconstruction — the unmasked beard window matches the raw
{
  const m = maxDelta(D, SPEC.reconstructWindow);
  check(`reconstruction ≤${SPEC.bands.reconMax}`, m <= SPEC.bands.reconMax, `Δ${m.toFixed(1)}`);
}

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ dir, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
