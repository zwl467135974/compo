/**
 * Task acceptance portrait-001 — 人像基础精修 (the aesthetic-acceptance
 * proxy: skin-texture metric + structure-kept + exposure, through the
 * crop mapping base(x,y) ↔ deliverable(1.35x−105, 1.35y−80)). The
 * skin-smooth criterion's baseline is the NO-ADJUSTMENT composite (the
 * base placed through the same mapping) — the 1.35× upscale's own
 * smoothing is not the credit.
 * Run: npx tsx scripts/task-accept-portrait001.ts cases/task-corpus/portrait-001
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';

const dir = resolve(process.argv[2] ?? 'cases/task-corpus/portrait-001');
const out = join(dir, 'deliverable.png');
if (!existsSync(out)) {
  console.error(`no deliverable: ${out}`);
  process.exit(2);
}
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, detail: string): void => { results.push([name, ok, detail]); };

const SCALE = 1.35, OX = -105, OY = -80;
// a base-scene rect → the deliverable rect (through the crop mapping)
const map = (x0: number, y0: number, x1: number, y1: number): [number, number, number, number] =>
  [Math.round(x0 * SCALE + OX), Math.round(y0 * SCALE + OY), Math.round(x1 * SCALE + OX), Math.round(y1 * SCALE + OY)];

const base = await loadImage(readFileSync(join(dir, 'materials/portrait-base.png')));
const bc = createCanvas(base.width, base.height).getContext('2d');
bc.drawImage(base, 0, 0);
const bd = bc.getImageData(0, 0, base.width, base.height).data;

const del = await loadImage(readFileSync(out));
const W = del.width, H = del.height;
const dc = createCanvas(W, H).getContext('2d');
dc.drawImage(del, 0, 0);
const dd = dc.getImageData(0, 0, W, H).data;

// 1. dimensions
check('dimensions 480×640 (3:4)', W === 480 && H === 640, `${W}×${H}`);

// the high-frequency energy (Laplacian mean) over a rect — the horizontal
// neighbors sit at ±4 bytes (one RGBA pixel), not ±1 (the ±1 read pulled
// the alpha byte in as a luminance channel and inflated the metric ~4×,
// which manufactured the original FAIL — see defects.md S1)
const lapMean = (d: Uint8ClampedArray, W: number, x0: number, y0: number, x1: number, y1: number): number => {
  let sum = 0, n = 0;
  for (let y = Math.max(1, y0); y < Math.min(y1, H - 1); y++) for (let x = Math.max(1, x0); x < Math.min(x1, W - 1); x++) {
    const i = (y * W + x) * 4;
    const l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    const l0 = 0.2126 * d[i - 4] + 0.7152 * d[i - 3] + 0.0722 * d[i - 2];
    const l1 = 0.2126 * d[i + 4] + 0.7152 * d[i + 5] + 0.0722 * d[i + 6];
    const l2 = 0.2126 * d[i - W * 4] + 0.7152 * d[i - W * 4 + 1] + 0.0722 * d[i - W * 4 + 2];
    const l3 = 0.2126 * d[i + W * 4] + 0.7152 * d[i + W * 4 + 1] + 0.0722 * d[i + W * 4 + 2];
    sum += Math.abs(4 * l - l0 - l1 - l2 - l3);
    n++;
  }
  return n ? sum / n : 0;
};
// the dark-pixel density (structure) over a rect
const darkDensity = (d: Uint8ClampedArray, W: number, x0: number, y0: number, x1: number, y1: number): number => {
  let dark = 0, n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = (y * W + x) * 4;
    n++;
    if (d[i] < 120 && d[i + 1] < 120 && d[i + 2] < 120) dark++;
  }
  return n ? dark / n : 0;
};
// the mean luminance over a rect
const lumMean = (d: Uint8ClampedArray, W: number, x0: number, y0: number, x1: number, y1: number): number => {
  let l = 0, n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = (y * W + x) * 4;
    l += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    n++;
  }
  return n ? l / n : 0;
};

// the scene rects (base coords): cheeks, eyes, lips, face
const cheekL = [230, 360, 290, 470];
const cheekR = [320, 360, 385, 470];
const eyes = [230, 300, 380, 350];
const lips = [265, 415, 345, 460];
const face = [210, 170, 400, 500];

// 2. skin smoothed — the cheek high-freq energy drops to ≤ 0.75× the
// NO-ADJUSTMENT composite's (the base placed through the same crop
// mapping with no adjustment layers, built here). The raw base is NOT
// the comparable frame: the 1.35× upscale's own resampling already
// reaches 0.41×, so vs the raw base the criterion passes vacuously —
// this baseline isolates the denoise layer's contribution.
const bNoAdjC = createCanvas(W, H).getContext('2d');
bNoAdjC.drawImage(base, OX, OY, base.width * SCALE, base.height * SCALE);
const bNoAdj = bNoAdjC.getImageData(0, 0, W, H).data;
for (const [i, [x0, y0, x1, y1]] of [cheekL, cheekR].entries()) {
  const [dx0, dy0, dx1, dy1] = map(x0, y0, x1, y1);
  const b = lapMean(bNoAdj, W, dx0, dy0, dx1, dy1);
  const r = lapMean(dd, W, dx0, dy0, dx1, dy1);
  check(`skin smoothed cheek-${i === 0 ? 'L' : 'R'} (≤0.75× no-adj)`, r <= b * 0.75, `no-adj ${b.toFixed(1)} → ${r.toFixed(1)}`);
}

// 3. structure kept — the eye/lip dark density within ±25%
for (const [name, [x0, y0, x1, y1]] of [['eyes', eyes], ['lips', lips]] as const) {
  const [dx0, dy0, dx1, dy1] = map(x0, y0, x1, y1);
  const b = darkDensity(bd, base.width, x0, y0, x1, y1);
  const r = darkDensity(dd, W, dx0, dy0, dx1, dy1);
  check(`structure kept ${name} (±25%)`, Math.abs(r - b) <= b * 0.25 + 0.02, `base ${(100 * b).toFixed(1)}% → ${(100 * r).toFixed(1)}%`);
}

// 4. exposure lifted — the face mean luminance rises 4–25
const [fx0, fy0, fx1, fy1] = map(face[0], face[1], face[2], face[3]);
const bl = lumMean(bd, base.width, face[0], face[1], face[2], face[3]);
const rl = lumMean(dd, W, fx0, fy0, fx1, fy1);
check('exposure lifted (+4..25)', rl - bl >= 4 && rl - bl <= 25, `base ${bl.toFixed(1)} → ${rl.toFixed(1)} (Δ${(rl - bl).toFixed(1)})`);

// 5. no visible clipping — ≤ 0.01% of the face pixels over 254. The
// zero-tolerance form fails every honest lift: the eye catchlights are
// specular and legitimately saturate (this deliverable clips exactly 4
// px, all catchlight), so the threshold is calibrated to separate them
// from a real blowout (which clips by the thousands).
let clipped = 0, faceN = 0;
for (let y = Math.max(0, fy0); y < Math.min(H, fy1); y++) for (let x = Math.max(0, fx0); x < Math.min(W, fx1); x++) {
  const i = (y * W + x) * 4;
  faceN++;
  if (dd[i] > 254 || dd[i + 1] > 254 || dd[i + 2] > 254) clipped++;
}
check('no face clipping (≤0.01%)', clipped <= faceN * 0.0001, `${clipped} clipped px`);

let pass = 0;
for (const [name, ok, detail] of results) {
  if (ok) pass++;
  console.log(`${ok ? '  ok' : 'FAIL'}  ${name}  ${ok ? '' : '(' + detail + ')'}`);
}
console.log(`\nVERDICT ${pass === results.length ? 'PASS' : 'FAIL'} ${pass}/${results.length}`);
process.exit(pass === results.length ? 0 : 1);
