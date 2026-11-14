#!/usr/bin/env node
// develop.mjs — T01 development acceptance: declared-spec verification.
// usage: node develop.mjs <developed.jpg> <original-path> <develop-spec.json>
// Directional deltas (the recipe's declared intent) + clipping bounds +
// texture survival — every clause at its real threshold.
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const del = process.argv[2], orig = process.argv[3], specPath = process.argv[4];
if (!del || !orig || !specPath) { console.error("usage: develop.mjs <developed> <original> <spec>"); process.exit(2); }
const spec = JSON.parse(readFileSync(specPath, "utf8"));

const img = await loadImage(readFileSync(del));
const oimg = await loadImage(readFileSync(orig));
const cv = createCanvas(img.width, img.height);
const x = cv.getContext("2d");
x.drawImage(img, 0, 0);
const d = x.getImageData(0, 0, img.width, img.height).data;
const ocv = createCanvas(oimg.width, oimg.height);
const ox = ocv.getContext("2d");
ox.drawImage(oimg, 0, 0);
const od = ox.getImageData(0, 0, oimg.width, oimg.height).data;

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });
const lum = (i, dd) => 0.299 * dd[i] + 0.587 * dd[i + 1] + 0.114 * dd[i + 2];

const hsvHue = (r, g, b) => {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), dd = mx - mn;
  if (dd === 0) return -1;
  let h = mx === r ? ((g - b) / dd) % 6 : mx === g ? (b - r) / dd + 2 : (r - g) / dd + 4;
  h *= 60; return h < 0 ? h + 360 : h;
};
check("dims preserved", img.width === oimg.width && img.height === oimg.height, `${img.width}×${img.height} vs ${oimg.width}×${oimg.height}`);

// band stats: mid-band lift, highlight protection, spread, chroma
const N = img.width * img.height;
let midO = 0, midN = 0, midNO = 0, hiO = 0, hiN = 0, hiNO = 0;
let lumsO = [], lumsN = [];
let chromaO = 0, chromaN = 0;
let clipO0 = 0, clipO255 = 0, clipN0 = 0, clipN255 = 0;
let lowCGrow = [], highCGrow = [];
for (let i = 0; i < N * 4; i += 4) {
  const lo = lum(i, od), ln = lum(i, d);
  lumsO.push(lo); lumsN.push(ln);
  if (lo >= 96 && lo <= 160) { midO += lo; midN += ln; midNO++; }
  if (lo >= 220) { hiO += lo; hiN += ln; hiNO++; }
  const co = Math.max(od[i], od[i + 1], od[i + 2]) - Math.min(od[i], od[i + 1], od[i + 2]);
  const cn = Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]);
  chromaO += co; chromaN += cn;
  if (co <= 30 && cn > co) lowCGrow.push(cn - co);
  if (co > 60 && cn > co) highCGrow.push(cn - co);
  if (od[i] <= 1 && od[i + 1] <= 1 && od[i + 2] <= 1) clipO0++;
  if (od[i] >= 254 && od[i + 1] >= 254 && od[i + 2] >= 254) clipO255++;
  if (d[i] <= 1 && d[i + 1] <= 1 && d[i + 2] <= 1) clipN0++;
  if (d[i] >= 254 && d[i + 1] >= 254 && d[i + 2] >= 254) clipN255++;
}
const midLift = midNO ? (midN / midNO - midO / midNO) : 0;
const [midLo, midHi] = spec.expect.midLift;
check(`mid-band lift ${midLo}..${midHi} (declared per key)`, midLift >= midLo && midLift <= midHi, `+${midLift.toFixed(1)} (key ${spec.key}, meanLum ${spec.meanLum})`);
const hiMove = hiNO ? hiN / hiNO - hiO / hiNO : 0;
const hiMax = spec.expect.hiMax !== undefined ? spec.expect.hiMax : 6;
check(`highlights protected (≤ +${hiMax} per key)`, hiMove <= hiMax, `${hiMove >= 0 ? "+" : ""}${hiMove.toFixed(1)}`);
lumsO.sort((a, b) => a - b); lumsN.sort((a, b) => a - b);
const spreadO = lumsO[Math.floor(lumsO.length * 0.95)] - lumsO[Math.floor(lumsO.length * 0.05)];
const spreadN = lumsN[Math.floor(lumsN.length * 0.95)] - lumsN[Math.floor(lumsN.length * 0.05)];
const spreadMin = spec.expect.spreadMin !== undefined ? spec.expect.spreadMin : 10;
check(`contrast spread +≥${spreadMin} (declared per key)`, spreadN - spreadO >= spreadMin, `+${(spreadN - spreadO).toFixed(1)}`);
const chromaLift = chromaN / N - chromaO / N;
check(`chroma pop >= ${spec.expect.chromaMin} (declared per key)`, chromaLift >= spec.expect.chromaMin, `${chromaLift >= 0 ? "+" : ""}${chromaLift.toFixed(1)}`);
const lowMean = lowCGrow.length ? lowCGrow.reduce((s, v) => s + v, 0) / lowCGrow.length : 0;
const highMean = highCGrow.length ? highCGrow.reduce((s, v) => s + v, 0) / highCGrow.length : 0;
if (spec.expect.asymmetrySkip) {
  check("vibrance asymmetry skipped (verify-NO-HARM tier)", true, "declared");
} else {
  check("vibrance asymmetry (low-chroma rises less)", highMean > lowMean, `low +${lowMean.toFixed(1)} high +${highMean.toFixed(1)}`);
}
check("no destructive clipping ≤1%", clipN0 / N <= 0.01 && clipN255 / N <= 0.01, `blacks ${(100 * clipN0 / N).toFixed(2)}% whites ${(100 * clipN255 / N).toFixed(2)}%`);
// warmth: the R/B ratio over the WARM population (hue 15..80, chroma > 40)
// — the global R/B reads the blue population too, where temperature's warm
// push and the highlights recovery's blue pull cancel (the sky photo's
// global read was −0.0% while the warm ground visibly warmed)
let warmO = 0, warmN = 0, rbo = 0, rbn = 0;
for (let i = 0; i < N * 4; i += 4) {
  const r = od[i], g = od[i + 1], b = od[i + 2];
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  const chroma = mx - mn;
  const hh = hsvHue(r, g, b);
  const warmPx = chroma > 40 && hh >= 15 && hh <= 80;
  if (warmPx) { warmO++; rbo += r / Math.max(1, b); }
  const rn = d[i], gn = d[i + 1], bn = d[i + 2];
  const chromaN = Math.max(rn, gn, bn) - Math.min(rn, gn, bn);
  const hn = hsvHue(rn, gn, bn);
  if (chromaN > 40 && hn >= 15 && hn <= 80) rbn += rn / Math.max(1, bn);
}
if (warmO > 200) {
  const lift = rbn / warmO - rbo / warmO;
  check("warmth (warm-population R/B) +≥3%", lift >= rbo / warmO * 0.03, `+${((100 * lift) / Math.max(rbo / warmO, 1)).toFixed(1)}% over ${warmO} px`);
} else {
  check("warmth (no warm population — skipped)", true, "nothing warm to warm");
}
// texture survival: Laplacian magnitude ratio on a 200px sample grid
let eO = 0, eN = 0;
const step = Math.max(1, Math.floor(img.width / 200));
for (let yy = 1; yy < img.height - 1; yy += step) for (let xx = 1; xx < img.width - 1; xx += step) {
  const i = (yy * img.width + xx) * 4;
  const lo = lum(i, od), ln = lum(i, d);
  const lapO = Math.abs(4 * lo - lum(i - 4, od) - lum(i + 4, od) - lum(i - img.width * 4, od) - lum(i + img.width * 4, od));
  const lapN = Math.abs(4 * ln - lum(i - 4, d) - lum(i + 4, d) - lum(i - img.width * 4, d) - lum(i + img.width * 4, d));
  eO += lapO; eN += lapN;
}
const ratio = eO ? eN / eO : 1;
check("texture survives (HF ratio ≥0.9)", ratio >= 0.9, ratio.toFixed(3));

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ file: del, stem: spec.stem, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
